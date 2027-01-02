/** Dossier ouvert : tout ce qui lit ses fichiers ou lance ses programmes. Tourne sur le poste, ou sur le serveur dans l'agent SSH. */
import { existsSync, readFileSync, readlinkSync, writeFileSync } from 'node:fs';
import type { ContainerAction, DbFilter, DbSort, DbSource, DbTableName, GitCarried, GitPart, GitStash, Language, LaunchConfig, LspServer, MainEvents, Settings, Task, TestItem, TestPurpose } from '../shared/types';
import { dbExport, dbOverview, dbQuery, dbRows, dbSchema, dbServers, dbShell, dbStructure } from './database';
import { containerDo, containerLogs, containers, containerShell, engine } from './docker';
import { debugPlan, type DebugRequest, expand, goAttach, perlIncludes, preflight } from './debug';
import * as files from './files';
import * as git from './git';
import { sendHttp } from './http';
import { runHurl } from './hurl';
import { type HttpAnswer, parseHttp, requestAt } from '../shared/http';
import { parseHurl } from '../shared/hurl';
import type { Encoding } from '../shared/encoding';
import type { SearchOptions, SearchResult } from '../shared/search';
import { chain, commandLine, enter, withEnv } from '../shared/shell';
import { quote } from '../shared/text';
import { type Program, TERMINALS } from './load';
import { dirname, join, realpath, resolve } from './paths';
import { terminalStyle } from './shells';
import { Processes } from './processes';
import { Analyzer, byteOffset, type Generated, type GoInterface } from '../go-lsp/analyze';
import { missingServers, resourcesDir, serverSpecs } from './servers';
import { ensureSettingsFile, loadSettings, saveTestCommands, testCommandScopes, workspaceSettingsPath } from './settings';
import { SymbolIndex } from './symbols';
import { locate, projectTasks, goDownload } from './tasks';
import { commandCoverage, testTask, TestRunner } from './testing';
import { installTool, resolveTool, toolStatus } from './tools';
import { watchTree } from './watch';
import { tr } from '../shared/i18n';

export type Emit = <K extends keyof MainEvents>(event: K, payload: MainEvents[K]) => void;
export interface WorkspaceHost {
  emit: Emit;
  trash(path: string): Promise<void>;
  /** Réglages globaux, avant ceux du projet. */
  userSettings(): Partial<Settings>;
  /** Dossier privé où déposer le script de départ d'un terminal ; seulement sur un serveur. */
  runDir?: string;
}
/** Un dossier ouvert, avec ses propres réglages, outils et tests. */
interface Project {
  root: string;
  trusted: boolean;
  runner: TestRunner;
  symbols: SymbolIndex;
  unwatch: () => void;
}
interface Term {
  cwd: string;
  pid?: number;
  /** Fichier où le terminal écrit son numéro de processus. */
  pidFile?: string;
}

export function createWorkspace(host: WorkspaceHost) {
  const { emit } = host;
  /** Le dossier principal, puis ceux qu'on lui a ajoutés. */
  let projects: Project[] = [];
  /** Gardés après la fin du terminal : on peut encore cliquer dans sa sortie. */
  const terms = new Map<number, Term>();
  /** Liste des fichiers, pour les liens des terminaux ; relue après un changement sur le disque. */
  let fileList: Promise<string[]> | undefined;
  const processes = new Processes(emit);
  /** Requêtes HTTP en cours, par numéro donné par l'interface. */
  const requests = new Map<number, AbortController>();

  /** Les dossiers ouverts, le principal d'abord. */
  const everywhere = () => {
    if (!projects.length) throw new Error(tr`Aucun dossier ouvert`);
    return projects;
  };
  /** `at` : un des dossiers ouverts ; par défaut le principal. */
  const project = (at?: string) => {
    const found = at === undefined ? everywhere()[0] : everywhere().find((p) => p.root === at);
    if (!found) throw new Error(tr`Ce dossier n’est pas ouvert`);
    return found;
  };
  /** Outils, Git, tests et exécution peuvent lancer du code du projet : dossier approuvé exigé. */
  const trusted = (at?: string) => {
    const found = project(at);
    if (!found.trusted) throw new Error(tr`Dossier non approuvé : fonction désactivée`);
    return found;
  };
  const trustedRoot = (at?: string) => trusted(at).root;
  /** Réglages d'un projet ; sans dossier ouvert, ceux de l'utilisateur. */
  const settings = (at?: string) => {
    const p = at === undefined ? projects[0] : project(at);
    return loadSettings(p?.root ?? null, p?.trusted ?? false, host.userSettings());
  };
  const everyFile = async () => (await Promise.all(everywhere().map((f) => files.allFiles(f.root)))).flat();
  const writable = (path: string) => {
    const p = resolve(path);
    // Résout les liens symboliques du plus proche dossier existant.
    let base = p;
    while (!existsSync(base)) base = dirname(base);
    const real = realpath(base);
    // Le même dossier dans les deux cas : un lien ne mène pas d'un projet à l'autre.
    if (projects.some((f) => files.isInside(f.root, real) && files.isInside(f.root, p))) return p;
    throw new Error(tr`Écriture refusée : fichier hors des dossiers ouverts`);
  };

  /** Fichier envoyé par une requête : un lien ne le fait pas sortir des dossiers ouverts. */
  const bodyFile = (from: string, name: string) => {
    if (!from) throw new Error(tr`Enregistrez d’abord le fichier de requêtes : « ${name} » se cherche à côté de lui`);
    const path = resolve(dirname(from), name);
    if (!existsSync(path)) throw new Error(tr`Fichier introuvable : ${name}`);
    const real = realpath(path);
    if (!everywhere().some((f) => files.isInside(f.root, real))) throw new Error(tr`Envoi refusé : « ${name} » est hors des dossiers ouverts`);
    return real;
  };

  const ownRoots = () => everywhere().filter((p) => p.trusted).map((p) => p.root);

  async function goHelper<T>(path: string, unsaved: Record<string, string>, use: (analyzer: Analyzer, open: Map<string, string>) => Promise<T>): Promise<T> {
    const at = everywhere().find((p) => files.isInside(p.root, path));
    if (!at) throw new Error(tr`Ce fichier est hors des dossiers ouverts`);
    const r = trustedRoot(at.root);
    const go = resolveTool('go', settings(r), r);
    if (!go) throw new Error(missingServers(r, settings(r)).go ?? tr`Go est introuvable`);
    const open = new Map(Object.entries(unsaved).filter(([f]) => f.endsWith('.go')));
    if (!open.has(path)) open.set(path, readFileSync(path, 'utf8'));
    return use(new Analyzer(go, join(resourcesDir(), 'go')), open);
  }

  /** Travail qu'arrête httpCancel. */
  async function stoppable<T>(id: number, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const controller = new AbortController();
    requests.set(id, controller);
    try {
      return await work(controller.signal);
    } finally {
      requests.delete(id);
    }
  }

  /** Appelables par l'interface. `at` est le dossier ouvert concerné. */
  const methods = {
    settings,
    projectSettingsFile(at?: string): string {
      const path = workspaceSettingsPath(project(at).root);
      ensureSettingsFile(path);
      return path;
    },

    // ---- fichiers ----
    listDir: (path: string) => files.listDir(path),
    readFile: (path: string) => files.readText(path),
    editorConfig: (path: string) => files.editorConfig(path),
    /** Un fichier Markdown choisit ses images : il n'en fait lire aucune hors des dossiers ouverts. */
    readImage(path: string): Promise<string> {
      const p = resolve(path);
      if (!everywhere().some((f) => files.isInside(f.root, p))) throw new Error(tr`Image hors des dossiers ouverts`);
      return files.readImage(p);
    },
    writeFile: (path: string, text: string, expected?: number, encoding?: Encoding) => files.writeText(writable(path), text, expected, encoding),
    createEntry: (path: string, dir: boolean) => files.create(writable(path), dir),
    renameEntry: (from: string, to: string) => files.move(writable(from), writable(to)),
    trashEntry: (path: string) => host.trash(writable(path)),
    allFiles: everyFile,
    async search(query: string, options: SearchOptions, unsaved: Record<string, string>): Promise<SearchResult> {
      const all: SearchResult = { files: [], truncated: false };
      let left = files.MAX_HITS;
      for (const f of everywhere()) {
        const found = await files.search(f.root, query, options, unsaved, f.trusted && !options.ignored ? await git.ignored(f.root) : [], left);
        all.files.push(...found.files);
        if (found.truncated) return { ...all, truncated: true };
        left -= found.files.reduce((n, { hits }) => n + hits.length, 0);
      }
      return all;
    },

    /** Simple lecture des fichiers : permise même sans confiance, comme la recherche. */
    async symbols(unsaved: Record<string, string>) {
      return (await Promise.all(everywhere().map(async (f) => f.symbols.list(unsaved, f.trusted ? await git.ignored(f.root) : [])))).flat();
    },

    // ---- serveurs de langage et débogueurs ----
    lspServers: (at?: string): LspServer[] => serverSpecs(trustedRoot(at), settings(at)).map((s) => s.server),
    /** Langages présents dans le projet : seuls leurs serveurs démarrent avec lui. */
    lspLanguages: (at?: string) => files.languages(trustedRoot(at)),
    lspMissing: (at?: string) => missingServers(trustedRoot(at), settings(at)),
    async lspStart(id: string, at?: string): Promise<number> {
      const found = serverSpecs(trustedRoot(at), settings(at)).find((s) => s.server.id === id);
      if (!found) throw new Error(tr`Serveur indisponible : ${id}`);
      return processes.start(found.spec, id);
    },
    async debugStart(req: DebugRequest, at?: string) {
      const plan = debugPlan(trustedRoot(at), settings(at), req);
      await preflight(plan);
      return { id: await processes.start(plan.spec), adapter: plan.adapter, launch: plan.launch };
    },
    /** Delve lancé par la commande de test, dans le dossier `dir`. */
    async debugAttach(port: number, dir: string, at?: string) {
      const launch = await goAttach(trustedRoot(at), settings(at), dir);
      return { id: await processes.attach(port), adapter: 'go', launch };
    },
    procSend: (id: number, msg: unknown) => processes.send(id, msg),
    procStop: (id: number) => processes.stop(id),
    toolStatus: (at?: string) => toolStatus(settings(at), at ?? projects[0]?.root ?? null),
    installTool: (id: string) => installTool(id, (t) => emit('install-log', t)),

    // ---- terminal et exécution ----
    /** Fichiers que peut désigner un chemin affiché dans ce terminal. */
    termLocate(id: number, path: string): Promise<string[]> {
      const term = terms.get(id);
      if (!everywhere().some((p) => p.trusted)) trustedRoot();
      const folders = [term?.cwd ?? project().root, ...everywhere().map((f) => f.root)];
      try {
        // Le shell a pu changer de dossier.
        const pid = term!.pid ?? Number(readFileSync(term!.pidFile!, 'utf8'));
        folders.unshift(readlinkSync(`/proc/${pid}/cwd`));
      } catch {
        // Terminal fermé, ou système sans /proc.
      }
      return locate(path, folders, () => (fileList ??= everyFile()));
    },
    async tasks(at?: string): Promise<Task[]> {
      const r = trustedRoot(at);
      return (await projectTasks(r, settings(r), await files.allFiles(r))).map((t) => ({ ...t, folder: r }));
    },
    // ---- génération de code Go, avec ou sans gopls ----
    goTest: (path: string, at: { line: number; character: number }, unsaved: Record<string, string>): Promise<Generated> => goHelper(path, unsaved, (a, open) => a.generateTest(path, byteOffset(open.get(path)!, at), open)),
    goInterfaces: (path: string, unsaved: Record<string, string>): Promise<GoInterface[]> => goHelper(path, unsaved, (a, open) => a.interfaces(path, open)),
    goImplement: (path: string, target: { at?: { line: number; character: number }; type?: string }, wanted: { name: string; path: string }, unsaved: Record<string, string>): Promise<Generated> =>
      goHelper(path, unsaved, (a, open) => a.implement(path, { type: target.type, offset: target.at && byteOffset(open.get(path)!, target.at) }, wanted, open)),
    async goDownload(at?: string): Promise<Task> {
      const r = trustedRoot(at);
      return { ...goDownload(r, settings(r), await files.allFiles(r)), folder: r };
    },
    /** Ligne de commande qui lance une configuration, à saisir dans un terminal. */
    runCommand(config: LaunchConfig, at?: string): string {
      const r = trustedRoot(at);
      const program = expand(r, config.program);
      const tool = resolveTool(config.language, settings(r), r) ?? config.language;
      const cwd = config.cwd ? expand(r, config.cwd) : config.language === 'go' ? dirname(program) : r;
      const head = {
        go: [tool, 'run', '.'],
        python: [tool, program],
        perl: [tool, ...perlIncludes(r, settings(r)).map((p) => `-I${p}`), program],
      }[config.language];
      const style = host.runDir ? 'sh' : terminalStyle(settings(r));
      // Efface d'abord une éventuelle saisie en attente : Ctrl+U, ou Ctrl+Début pour PowerShell.
      return `${style === 'sh' ? '\x15' : '\x1b[1;5H'}${chain(style, [enter(style, cwd), withEnv(style, config.env ?? {}, commandLine(style, [...head, ...(config.args ?? [])]))])}`;
    },

    // ---- tests ----
    /** Simple lecture de la configuration : permise même sans confiance. */
    pytestPatterns: (at?: string) => files.pytestPatterns(project(at).root),
    testDiscover: (at?: string) => trusted(at).runner.discover(),
    testRun: (items: TestItem[], coverage?: 'some' | 'all', at?: string) => trusted(at).runner.run(items, coverage),
    testCommandScopes: (at?: string) => testCommandScopes(trustedRoot(at), host.userSettings()),
    saveTestCommands(language: Language, value: unknown, at?: string): void {
      const r = trustedRoot(at);
      writable(workspaceSettingsPath(r));
      saveTestCommands(r, language, value, host.userSettings());
    },
    /** Oublie les commandes de test du projet : les globales reprennent. */
    inheritTestCommands(language: Language, at?: string): void {
      const r = trustedRoot(at);
      writable(workspaceSettingsPath(r));
      saveTestCommands(r, language, host.userSettings().testCommands?.[language], host.userSettings());
    },
    /** Dans tous les projets. */
    testStop: () => projects.forEach((p) => p.runner.stop()),
    async testTask(items: TestItem[], all: boolean, purpose?: TestPurpose, at?: string) {
      const r = trustedRoot(at);
      const made = await testTask(r, settings(r), items, all, !!host.runDir, purpose);
      return { ...made, task: { ...made.task, folder: r } };
    },
    testCoverage: (profiles: string[], items: TestItem[], all: boolean, at?: string) => commandCoverage(trustedRoot(at), profiles, items, all),

    // ---- bases de données ----
    dbServers: () => (trustedRoot(), dbServers(dbAccess(), ...ownRoots())),
    dbOverview: (server: string, db?: string) => (trustedRoot(), dbOverview(dbAccess(), server, db)),
    dbRows: (server: string, db: string, table: DbTableName, offset: number, sort?: DbSort, filters?: DbFilter[]) => (trustedRoot(), dbRows(dbAccess(), server, db, table, offset, sort, filters)),
    dbStructure: (server: string, db: string, table: DbTableName) => (trustedRoot(), dbStructure(dbAccess(), server, db, table)),
    dbSchema: (server: string, db: string) => (trustedRoot(), dbSchema(dbAccess(), server, db)),
    dbExport: (server: string, db: string, source: DbSource, json: boolean) => (trustedRoot(), dbExport(dbAccess(), server, db, source, json)),
    dbQuery: (server: string, db: string, sql: string) => (trustedRoot(), dbQuery(dbAccess(), server, db, sql)),
    dbShell: (server: string, db: string) => dbShell(dbAccess(), trustedRoot(), server, db),

    // ---- requêtes HTTP ----
    /** Envoie la requête écrite à cette ligne du texte. `path` : son fichier, d'où partent les « < chemin » ; vide s'il n'est pas enregistré. */
    async httpSend(id: number, path: string, text: string, line: number, at?: string): Promise<HttpAnswer> {
      trusted(at);
      const all = parseHttp(text);
      const request = requestAt(all, line);
      if (!request) throw new Error(tr`Aucune requête à cet endroit du fichier`);
      // Sans prototype : « {{constructor}} » reste une variable inconnue.
      const variables: Record<string, string> = Object.assign(Object.create(null), Object.fromEntries(Object.entries(settings(at).httpVariables).map(([k, v]) => [k, String(v)])), all.variables);
      return stoppable(id, (signal) => sendHttp(request, { ...all, variables }, (name) => bodyFile(path, name), signal));
    },
    /** Lance les `count` premiers appels d'un fichier .hurl, en s'arrêtant au premier échec. Chacun est annoncé par « hurl-step ». */
    async hurlRun(id: number, path: string, text: string, count: number, at?: string): Promise<void> {
      trusted(at);
      const { entries, error } = parseHurl(text);
      if (error) throw new Error(error);
      await stoppable(id, (signal) => runHurl(entries.slice(0, count), { variables: settings(at).httpVariables, file: (name) => bodyFile(path, name), signal, onStep: (index, step) => emit('hurl-step', { id, index, step }) }));
      emit('hurl-step', { id, index: -1 });
    },
    /** Une réponse déjà commencée est rendue telle quelle. */
    httpCancel: (id: number) => requests.get(id)?.abort(),

    // ---- conteneurs ----
    containers: () => (trustedRoot(), containers(containerEngine(), ...ownRoots())),
    containerDo: (id: string, action: ContainerAction) => (trustedRoot(), containerDo(containerEngine(), id, action)),
    containerLogs: (id: string, times: boolean, since?: string) => containerLogs(containerEngine(), trustedRoot(), id, times, since),
    containerShell: (id: string, name: string) => containerShell(containerEngine(), trustedRoot(), id, name),

    // ---- git : `at` est le dossier ouvert dont on veut le dépôt ----
    gitStatus: (at: string) => git.status(trustedRoot(at)),
    gitStats: async (at: string) => git.stats(await gitRoot(at)),
    /** Vide hors d'un dépôt. */
    gitIgnored: async (at: string, dirs: string[]): Promise<string[]> => {
      const { repo, root } = await git.status(trustedRoot(at));
      return repo ? git.ignoredIn(root, at, dirs) : [];
    },
    gitInit: (at: string) => git.init(trustedRoot(at)),
    gitStage: async (at: string, paths: string[]) => git.stage(await gitRoot(at), paths),
    gitUnstage: async (at: string, paths: string[]) => git.unstage(await gitRoot(at), paths),
    gitDiscard: async (at: string, paths: string[]) => git.discard(await gitRoot(at), paths),
    gitTrash: async (at: string, path: string) => host.trash(writable(join(await gitRoot(at), path))),
    gitCommit: async (at: string, message: string, amend: boolean) => git.commit(await gitRoot(at), message, amend),
    gitLastMessage: async (at: string) => git.lastMessage(await gitRoot(at)),
    gitUndoCommit: async (at: string) => git.undoCommit(await gitRoot(at)),
    gitLog: async (at: string, options: { limit?: number; all?: boolean; path?: string; search?: string }) => git.log(await gitRoot(at), options),
    gitCompare: async (at: string, from: string, to: string, fromBase: boolean) => git.compare(await gitRoot(at), from, to, fromBase),
    gitShow: async (at: string, hash: string) => git.show(await gitRoot(at), hash),
    gitVersionsOf: async (at: string, path: string, limit: number) => git.versionsOf(await gitRoot(at), path, limit),
    gitCherryPick: async (at: string, hash: string) => git.cherryPick(await gitRoot(at), hash),
    gitRevert: async (at: string, hash: string) => git.revert(await gitRoot(at), hash),
    gitBranches: async (at: string) => git.branches(await gitRoot(at)),
    gitCheckout: async (at: string, branch: string, remote: boolean, carry = false) => carried(await gitRoot(at), carry, tr`Avant de passer sur ${branch}`, (root) => (remote ? git.checkoutRemote : git.checkout)(root, branch)),
    gitCreateBranch: async (at: string, branch: string, from?: string) => git.createBranch(await gitRoot(at), branch, from),
    gitRenameBranch: async (at: string, from: string, to: string) => git.renameBranch(await gitRoot(at), from, to),
    gitDeleteBranch: async (at: string, branch: string, force: boolean) => git.deleteBranch(await gitRoot(at), branch, force),
    gitMerge: async (at: string, branch: string) => git.merge(await gitRoot(at), branch),
    gitRemotes: async (at: string) => git.remotes(await gitRoot(at)),
    gitAddRemote: async (at: string, url: string) => git.addRemote(await gitRoot(at), url),
    gitFetch: async (at: string) => git.fetch(await gitRoot(at)),
    gitPull: async (at: string, mode?: 'ff' | 'merge' | 'rebase', carry = false) => carried(await gitRoot(at), carry, tr`Avant la récupération`, (root) => git.pull(root, mode)),
    gitPush: async (at: string) => git.push(await gitRoot(at)),
    gitFinish: async (at: string, action: 'continue' | 'abort') => git.finish(await gitRoot(at), action),
    gitResolve: async (at: string, path: string, side: 'current' | 'incoming') => git.resolve(await gitRoot(at), path, side),
    gitVersions: async (at: string, path: string) => git.versions(await gitRoot(at), path),
    gitStashes: async (at: string) => git.stashes(await gitRoot(at)),
    gitStashPush: async (at: string, message: string) => git.stashPush(await gitRoot(at), message),
    gitStashDo: async (at: string, action: 'apply' | 'pop' | 'drop', stash: GitStash) => git.stashDo(await gitRoot(at), action, stash),
    gitStashShow: async (at: string, hash: string) => git.stashShow(await gitRoot(at), hash),
    gitContent: async (at: string, rev: string, path: string) => git.content(await gitRoot(at), rev, path),
    gitBase: async (at: string, path: string) => git.base(await gitRoot(at), path),
    gitBlame: async (at: string, path: string, text: string) => git.blame(await gitRoot(at), path, text),
    gitHunks: async (at: string, path: string, staged: boolean) => git.hunks(await gitRoot(at), path, staged),
    gitApplyHunks: async (at: string, path: string, staged: boolean, parts: GitPart[], action: 'stage' | 'unstage' | 'discard') => git.applyHunks(await gitRoot(at), path, staged, parts, action),
  };
  /** `carry` : les modifications en cours sont mises de côté le temps de l'action. */
  const carried = async (root: string, carry: boolean, message: string, action: (root: string) => Promise<unknown>): Promise<GitCarried> => {
    if (carry) return git.carry(root, message, () => action(root));
    await action(root);
    return { kept: false };
  };
  /** Le projet principal dit comment joindre conteneurs et bases, même avec plusieurs dossiers. */
  const containerEngine = () => engine(settings(trustedRoot()).containers);
  const dbAccess = () => ({ engine: containerEngine(), commands: settings(trustedRoot()).databases });
  const gitRoot = async (at: string) => {
    const s = await git.status(trustedRoot(at));
    if (!s.repo) throw new Error(tr`Ce dossier n’est pas un dépôt Git`);
    return s.root;
  };

  /** Réservé au processus principal : l'interface ne peut pas s'accorder la confiance. */
  const control = {
    /** Ouvre le dossier principal : un chemin réel, comme les autres. */
    open(folder: string, trust: boolean): void {
      control.close();
      control.addFolder(folder, trust);
    },
    /** Ajoute un dossier à côté du principal. */
    addFolder(folder: string, trust: boolean): void {
      control.removeFolder(folder);
      projects.push({
        root: folder,
        trusted: trust,
        symbols: new SymbolIndex(folder),
        runner: new TestRunner(folder, () => settings(folder), resourcesDir(), (e) => emit('test-event', e), !!host.runDir),
        unwatch: watchTree(folder, (paths) => {
          fileList = undefined;
          emit('fs-changed', paths);
        }),
      });
      fileList = undefined;
    },
    removeFolder(folder: string): void {
      for (const p of projects.filter((x) => x.root === folder)) {
        p.unwatch();
        p.runner.stop();
      }
      projects = projects.filter((p) => p.root !== folder);
      fileList = undefined;
    },
    close(): void {
      for (const p of [...projects]) control.removeFolder(p.root);
      processes.stopAll();
      for (const r of requests.values()) r.abort();
      terms.clear();
    },
    /** Vérifie qu'un terminal peut s'ouvrir. Sur un serveur, renvoie le script à lancer dans la session SSH. */
    termPrepare(id: number, task?: Task, at?: string): { cwd: string; script?: string } {
      const folder = trustedRoot(task?.folder ?? at);
      const cwd = task?.cwd ?? folder;
      if (!existsSync(cwd)) throw new Error(tr`Dossier introuvable : ${cwd}`);
      if (!host.runDir) return terms.set(id, { cwd }), { cwd };
      const pidFile = join(host.runDir, `${id}.pid`);
      const script = join(host.runDir, `${id}.sh`);
      // Une tâche reçoit l'environnement de l'agent (PATH du shell de connexion) ; un shell interactif le refait lui-même.
      const env = { ...(task ? { ...process.env, ...task.env } : {}), TERM_PROGRAM: 'triskell', COLORTERM: 'truecolor' };
      const exports = Object.entries(env)
        .filter(([k, v]) => /^[A-Za-z_]\w*$/.test(k) && v !== undefined && !/^(TERM|PWD|OLDPWD|SHLVL|_|SSH_TTY)$/.test(k))
        .map(([k, v]) => `export ${k}=${quote(v!)}`);
      const run = task ? `exec /bin/sh -c ${quote(task.command)}` : 'exec "${SHELL:-/bin/sh}" -l';
      // L'environnement peut contenir des secrets : fichier privé, effacé dès sa lecture.
      writeFileSync(script, ['rm -f "$0"', `echo $$ > ${quote(pidFile)}`, `cd ${quote(cwd)} || exit 1`, ...exports, run, ''].join('\n'), { mode: 0o600 });
      terms.set(id, { cwd, pidFile });
      return { cwd, script };
    },
    /** Programmes à nommer dans la charge. */
    programs: (): Program[] => [...processes.list(), ...[...terms.values()].flatMap((t) => {
      const pid = t.pid ?? (t.pidFile && existsSync(t.pidFile) ? Number(readFileSync(t.pidFile, 'utf8')) : 0);
      return pid ? [{ pid, label: TERMINALS }] : [];
    })],
    termPid: (id: number, pid: number) => void (terms.has(id) && (terms.get(id)!.pid = pid)),
  };
  return { methods, control };
}
export type Workspace = ReturnType<typeof createWorkspace>;
