import { dialog, shell, type BrowserWindow } from 'electron';
import { existsSync, readFileSync, readlinkSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import * as pty from 'node-pty';
import type { GitStash, LaunchConfig, LspServer, MainEvents, Session, Task, TestItem } from '../shared/types';
import { debugPlan, type DebugRequest, expand, perlIncludes, preflight } from './debug';
import * as files from './files';
import * as git from './git';
import type { SearchOptions, SearchResult } from '../shared/search';
import { quote } from '../shared/text';
import type { CustomTheme } from '../shared/themes';
import { Processes } from './processes';
import { resourcesDir, serverSpecs } from './servers';
import { Sessions } from './session';
import { ensureSettingsFile, loadSettings, saveUserSetting, userSettingsPath, workspaceSettingsPath } from './settings';
import { SymbolIndex } from './symbols';
import { locate, projectTasks } from './tasks';
import { TestRunner } from './testing';
import { installTool, resolveTool, toolStatus } from './tools';

interface State {
  trusted: string[];
  recent: string[];
}

export function createApi(window: BrowserWindow, userData: string) {
  const emit = <K extends keyof MainEvents>(event: K, payload: MainEvents[K]) => {
    if (!window.isDestroyed()) window.webContents.send(event, payload);
  };
  const statePath = join(userData, 'state.json');
  const state: State = { trusted: [], recent: [] };
  try {
    Object.assign(state, JSON.parse(readFileSync(statePath, 'utf8')));
  } catch {
    // Premier lancement.
  }
  const saveState = () => writeFileSync(statePath, JSON.stringify(state));

  let root: string | null = null;
  let trusted = false;
  let unwatch = () => {};
  let runner: TestRunner | undefined;
  let symbols: SymbolIndex | undefined;
  let nextTerm = 0;
  const terms = new Map<number, pty.IPty>();
  /** Dossier de départ de chaque terminal, gardé après sa fin : on peut encore cliquer dans sa sortie. */
  const termFolders = new Map<number, string>();
  /** Liste des fichiers, pour les liens des terminaux ; relue après un changement sur le disque. */
  let fileList: Promise<string[]> | undefined;
  const processes = new Processes(emit);
  const sessions = new Sessions(join(userData, 'sessions'));

  const settings = () => loadSettings(root, trusted);
  const workspace = () => {
    if (!root) throw new Error('Aucun dossier ouvert');
    return root;
  };
  /** Outils, Git, tests et exécution peuvent lancer du code du projet : dossier approuvé exigé. */
  const trustedRoot = () => {
    const r = workspace();
    if (!trusted) throw new Error('Dossier non approuvé : fonction désactivée');
    return r;
  };
  const writable = (path: string) => {
    const p = resolve(path);
    // Résout les liens symboliques du plus proche dossier existant.
    let base = p;
    while (!existsSync(base)) base = dirname(base);
    const real = realpathSync(base);
    if ((root && files.isInside(root, real) && files.isInside(root, p)) || p === userSettingsPath()) return p;
    throw new Error('Écriture refusée : fichier hors du dossier ouvert');
  };
  const closeWorkspace = () => {
    unwatch();
    runner?.stop();
    processes.stopAll();
    for (const t of terms.values()) t.kill();
    terms.clear();
    termFolders.clear();
    fileList = undefined;
  };

  const api = {
    // ---- dossier de travail ----
    async pickFolder(): Promise<string | null> {
      const r = await dialog.showOpenDialog(window, { properties: ['openDirectory', 'createDirectory'], title: 'Ouvrir un dossier' });
      return r.filePaths[0] ?? null;
    },
    async openFolder(path: string): Promise<{ root: string; name: string; trusted: boolean }> {
      const real = realpathSync(path);
      const known = state.trusted.includes(real);
      if (!known) {
        const { response } = await dialog.showMessageBox(window, {
          type: 'question',
          message: `Faire confiance au dossier « ${basename(real)} » ?`,
          detail:
            'Les serveurs de langage, Git, les tests et le débogueur peuvent exécuter du code contenu dans ce dossier.\n\nSans confiance, l’IDE se limite à l’édition.',
          buttons: ['Faire confiance', 'Édition seule'],
          defaultId: 1,
          cancelId: 1,
        });
        if (response === 0) state.trusted.push(real);
      }
      closeWorkspace();
      root = real;
      trusted = state.trusted.includes(real);
      state.recent = [real, ...state.recent.filter((p) => p !== real)].slice(0, 10);
      saveState();
      unwatch = files.watchTree(real, (paths) => {
        fileList = undefined;
        emit('fs-changed', paths);
      });
      symbols = new SymbolIndex(real);
      runner = new TestRunner(real, settings, resourcesDir(), (e) => emit('test-event', e));
      window.setTitle(`${basename(real)} — Triskell`);
      return { root: real, name: basename(real), trusted };
    },
    /** Dossier à rouvrir au lancement ; un dossier non approuvé reposerait sa question. */
    lastFolder: (): string | null => state.recent.slice(0, 1).find((p) => existsSync(p) && state.trusted.includes(p)) ?? null,
    sessionLoad: () => sessions.load(workspace()),
    sessionSave(folder: string, session: Session): Promise<void> {
      if (folder !== root) throw new Error('La session ne correspond pas au dossier ouvert');
      return sessions.save(folder, session);
    },
    recent: () => state.recent.filter((p) => existsSync(p)),
    settings,
    chooseTheme: (id: string) => saveUserSetting('theme', id),
    /** Ajoute un thème aux réglages utilisateur et le choisit. */
    createTheme(id: string, theme: CustomTheme): void {
      const own = loadSettings(null, false).themes;
      if (Object.hasOwn(own, id)) throw new Error(`Le thème « ${id} » existe déjà`);
      saveUserSetting('themes', { ...own, [id]: theme });
      saveUserSetting('theme', id);
    },
    settingsFile(scope: 'user' | 'workspace'): string {
      const path = scope === 'user' ? userSettingsPath() : workspaceSettingsPath(workspace());
      ensureSettingsFile(path);
      return path;
    },
    async confirm(message: string, detail: string, buttons: string[]): Promise<number> {
      const r = await dialog.showMessageBox(window, { type: 'warning', message, detail, buttons, defaultId: 0, cancelId: buttons.length - 1 });
      return r.response;
    },

    // ---- fichiers ----
    listDir: (path: string) => files.listDir(path),
    readFile: (path: string) => files.readText(path),
    writeFile: (path: string, text: string, expected?: number) => files.writeText(writable(path), text, expected),
    createEntry: (path: string, dir: boolean) => files.create(writable(path), dir),
    renameEntry: (from: string, to: string) => files.move(writable(from), writable(to)),
    trashEntry: (path: string) => shell.trashItem(writable(path)),
    allFiles: () => files.allFiles(workspace()),
    async search(query: string, options: SearchOptions, unsaved: Record<string, string>): Promise<SearchResult> {
      const r = workspace();
      return files.search(r, query, options, unsaved, trusted && !options.ignored ? await git.ignored(r) : []);
    },

    /** Simple lecture des fichiers : permise même sans confiance, comme la recherche. */
    async symbols(unsaved: Record<string, string>) {
      const r = workspace();
      return symbols!.list(unsaved, trusted ? await git.ignored(r) : []);
    },

    // ---- serveurs de langage et débogueurs ----
    lspServers: (): LspServer[] => serverSpecs(trustedRoot(), settings()).map((s) => s.server),
    async lspStart(id: string): Promise<number> {
      const found = serverSpecs(trustedRoot(), settings()).find((s) => s.server.id === id);
      if (!found) throw new Error(`Serveur indisponible : ${id}`);
      return processes.start(found.spec);
    },
    async debugStart(req: DebugRequest) {
      const plan = debugPlan(trustedRoot(), settings(), req);
      await preflight(plan);
      return { id: await processes.start(plan.spec), adapter: plan.adapter, launch: plan.launch };
    },
    procSend: (id: number, msg: unknown) => processes.send(id, msg),
    procStop: (id: number) => processes.stop(id),
    toolStatus: () => toolStatus(settings(), root),
    installTool: (id: string) => installTool(id, (t) => emit('install-log', t)),

    // ---- terminal et exécution ----
    /** Sans tâche : un shell interactif. */
    termCreate(cols: number, rows: number, task?: Task): number {
      const r = trustedRoot();
      const cwd = task?.cwd ?? r;
      if (!existsSync(cwd)) throw new Error(`Dossier introuvable : ${cwd}`);
      const id = ++nextTerm;
      const term = pty.spawn(task ? '/bin/sh' : process.env.SHELL || '/bin/bash', task ? ['-c', task.command] : [], {
        name: 'xterm-256color',
        cols,
        rows,
        cwd,
        env: { ...process.env, TERM_PROGRAM: 'triskell', COLORTERM: 'truecolor', ...task?.env } as Record<string, string>,
      });
      terms.set(id, term);
      termFolders.set(id, cwd);
      term.onData((data) => emit('term-data', { id, data }));
      term.onExit(({ exitCode, signal }) => {
        terms.delete(id);
        emit('term-exit', { id, code: exitCode, signal: signal ?? 0 });
      });
      return id;
    },
    termWrite: (id: number, data: string) => terms.get(id)?.write(data),
    termResize(id: number, cols: number, rows: number): void {
      try {
        terms.get(id)?.resize(cols, rows);
      } catch {
        // Le programme vient de finir : son terminal est déjà fermé, « term-exit » va suivre.
      }
    },
    termKill: (id: number) => terms.get(id)?.kill(),
    /** Fichiers que peut désigner un chemin affiché dans ce terminal. */
    termLocate(id: number, path: string): Promise<string[]> {
      const r = trustedRoot();
      const folders = [termFolders.get(id) ?? r, r];
      try {
        // Le shell a pu changer de dossier.
        folders.unshift(readlinkSync(`/proc/${terms.get(id)!.pid}/cwd`));
      } catch {
        // Terminal fermé, ou système sans /proc.
      }
      return locate(path, folders, () => (fileList ??= files.allFiles(r)));
    },
    async tasks(): Promise<Task[]> {
      const r = trustedRoot();
      return projectTasks(r, settings(), await files.allFiles(r));
    },
    /** Ligne de commande qui lance une configuration, à saisir dans un terminal. */
    runCommand(config: LaunchConfig): string {
      const r = trustedRoot();
      const program = expand(r, config.program);
      const tool = resolveTool(config.language, settings(), r) ?? config.language;
      const cwd = config.cwd ? expand(r, config.cwd) : config.language === 'go' ? dirname(program) : r;
      const env = Object.entries(config.env ?? {}).map(([k, v]) => `${k}=${quote(v)}`);
      const head = {
        go: [tool, 'run', '.'],
        python: [tool, program],
        perl: [tool, ...perlIncludes(r, settings()).map((p) => `-I${p}`), program],
      }[config.language];
      return `cd ${quote(cwd)} && ${[...env, ...[...head, ...(config.args ?? [])].map(quote)].join(' ')}`;
    },

    // ---- tests ----
    testDiscover: () => (trustedRoot(), runner!.discover()),
    testRun: (items: TestItem[], coverage?: 'some' | 'all') => (trustedRoot(), runner!.run(items, coverage)),
    testStop: () => runner?.stop(),

    // ---- git ----
    gitStatus: () => git.status(trustedRoot()),
    gitInit: () => git.init(trustedRoot()),
    gitStage: async (paths: string[]) => git.stage(await gitRoot(), paths),
    gitUnstage: async (paths: string[]) => git.unstage(await gitRoot(), paths),
    gitDiscard: async (paths: string[]) => git.discard(await gitRoot(), paths),
    gitTrash: async (path: string) => shell.trashItem(writable(join(await gitRoot(), path))),
    gitCommit: async (message: string, amend: boolean) => git.commit(await gitRoot(), message, amend),
    gitLastMessage: async () => git.lastMessage(await gitRoot()),
    gitUndoCommit: async () => git.undoCommit(await gitRoot()),
    gitLog: async (options: { limit?: number; all?: boolean; path?: string }) => git.log(await gitRoot(), options),
    gitShow: async (hash: string) => git.show(await gitRoot(), hash),
    gitCherryPick: async (hash: string) => git.cherryPick(await gitRoot(), hash),
    gitRevert: async (hash: string) => git.revert(await gitRoot(), hash),
    gitBranches: async () => git.branches(await gitRoot()),
    gitCheckout: async (branch: string, remote: boolean) => (remote ? git.checkoutRemote : git.checkout)(await gitRoot(), branch),
    gitCreateBranch: async (branch: string, from?: string) => git.createBranch(await gitRoot(), branch, from),
    gitRenameBranch: async (from: string, to: string) => git.renameBranch(await gitRoot(), from, to),
    gitDeleteBranch: async (branch: string, force: boolean) => git.deleteBranch(await gitRoot(), branch, force),
    gitMerge: async (branch: string) => git.merge(await gitRoot(), branch),
    gitRemotes: async () => git.remotes(await gitRoot()),
    gitAddRemote: async (url: string) => git.addRemote(await gitRoot(), url),
    gitFetch: async () => git.fetch(await gitRoot()),
    gitPull: async (mode?: 'ff' | 'merge' | 'rebase') => git.pull(await gitRoot(), mode),
    gitPush: async () => git.push(await gitRoot()),
    gitFinish: async (action: 'continue' | 'abort') => git.finish(await gitRoot(), action),
    gitResolve: async (path: string, side: 'current' | 'incoming') => git.resolve(await gitRoot(), path, side),
    gitStashes: async () => git.stashes(await gitRoot()),
    gitStashPush: async (message: string) => git.stashPush(await gitRoot(), message),
    gitStashDo: async (action: 'apply' | 'pop' | 'drop', stash: GitStash) => git.stashDo(await gitRoot(), action, stash),
    gitStashShow: async (hash: string) => git.stashShow(await gitRoot(), hash),
    gitContent: async (rev: string, path: string) => git.content(await gitRoot(), rev, path),
    gitBase: async (path: string) => git.base(await gitRoot(), path),
    gitBlame: async (path: string, text: string) => git.blame(await gitRoot(), path, text),
    gitHunks: async (path: string, staged: boolean) => git.hunks(await gitRoot(), path, staged),
    gitApplyHunk: async (path: string, staged: boolean, id: string, action: 'stage' | 'unstage' | 'discard') => git.applyHunk(await gitRoot(), path, staged, id, action),
  };
  const gitRoot = async () => {
    const s = await git.status(trustedRoot());
    if (!s.repo) throw new Error('Ce dossier n’est pas un dépôt Git');
    return s.root;
  };
  return { api, dispose: closeWorkspace };
}

export type Api = ReturnType<typeof createApi>['api'];
