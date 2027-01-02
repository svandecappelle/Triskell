/** Pont entre l'interface et le dossier ouvert : ici la fenêtre, la confiance et les terminaux ; le reste va au dossier, local ou distant. */
import { dialog, shell, type BrowserWindow } from 'electron';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import * as pty from 'node-pty';
import { parseRemote, remoteUri, sshTarget } from '../shared/remote';
import type { Language, FileData, Folder, Forward, Load, MainEvents, ServerPort, Session, Settings, Task } from '../shared/types';
import type { Encoding } from '../shared/encoding';
import type { Keymap } from '../shared/keymap';
import type { CustomTheme } from '../shared/themes';
import * as files from './files';
import { LoadMeter, TERMINALS } from './load';
import { basename, homedir, join, native, realpath, WINDOWS } from './paths';
import { terminalProgram } from './shells';
import { which } from './which';
import { addFile, addFolder, folderNames, recentFolders, recentItems, type RecentState } from './recent';
import { answers, knownHosts, RemoteHost } from './remote';
import { Sessions } from './session';
import { ensureSettingsFile, loadSettings, saveGlobalTestCommands, saveUserSetting, userSettings, userSettingsPath } from './settings';
import type { createAppMenu } from './app-menu';
import type { createUpdates } from './updates';
import { createWorkspace, type Workspace } from './workspace';
import { tr } from '../shared/i18n';

interface State extends RecentState {
  trusted: string[];
}

/** Intervalle des mesures de charge, en ms. Windows met plus de temps à lister ses programmes. */
const EVERY = WINDOWS ? 5000 : 2000;

/** `onRecent` : les dossiers ou fichiers récents ont changé. */
export function createApi(window: BrowserWindow, userData: string, onRecent: () => void) {
  const emit = <K extends keyof MainEvents>(event: K, payload: MainEvents[K]) => {
    if (!window.isDestroyed()) window.webContents.send(event, payload);
  };
  const statePath = join(userData, 'state.json');
  const state: State = { trusted: [], recent: [], recentFiles: [] };
  try {
    Object.assign(state, JSON.parse(readFileSync(statePath, 'utf8')));
  } catch {
    // Premier lancement.
  }
  const saveState = () => writeFileSync(statePath, JSON.stringify(state));

  const local = createWorkspace({ emit, trash: (path) => shell.trashItem(native(path)), userSettings });
  /** Serveur du dossier ouvert. */
  let remote: RemoteHost | undefined;
  /** Serveur dont on choisit le dossier. */
  let candidate: RemoteHost | undefined;
  let connecting: AbortController | undefined;
  /** Redirections de ports voulues pour chaque serveur, à rétablir après une coupure. */
  const forwards = new Map<string, Forward[]>();
  /** Programmes lancés sur le serveur : leur fin est annoncée si la connexion tombe. */
  const remoteProcs = new Set<number>();
  let root: string | null = null;
  /** Dossiers ajoutés au principal. */
  let extras: Omit<Folder, 'name'>[] = [];
  let nextTerm = 0;
  const terms = new Map<number, pty.IPty>();
  /** Terminaux arrêtés par l'utilisateur : Windows n'a pas de signal pour le dire. */
  const killed = new Set<number>();
  const questions = new Map<number, (answer: string | null) => void>();
  let nextQuestion = 0;
  const meter = new LoadMeter('Triskell');
  const sessions = new Sessions(join(userData, 'sessions'));

  const workspace = () => {
    if (!root) throw new Error(tr`Aucun dossier ouvert`);
    return root;
  };
  /** Nom du dossier dans l'état et les sessions : un même chemin peut exister ici et sur un serveur. */
  const address = (path: string) => (remote ? remoteUri(remote.host, path) : path);
  /** Les réglages utilisateur restent sur le poste, même quand le dossier est distant. */
  const isUserSettings = (path: string) => path === userSettingsPath() && !(remote && inWorkspace(path));
  const inWorkspace = (path: string) => !!root && [root, ...extras.map((f) => f.root)].some((f) => files.isInside(f, path));
  /** Le dossier principal d'abord. */
  const allFolders = (): Folder[] => {
    const all = [{ root: workspace(), trusted: state.trusted.includes(address(workspace())) }, ...extras];
    const names = folderNames(all.map((f) => f.root));
    return all.map((f, i) => ({ ...f, name: names[i] }));
  };
  /** Chemin réel d'un dossier, ici ou sur le serveur. */
  async function realFolder(path: string, host: RemoteHost | undefined): Promise<string> {
    const real: string = host ? await host.call('folder', path) : realpath(path);
    if (!host && !statSync(real).isDirectory()) throw new Error(tr`Ce n’est pas un dossier : ${path}`);
    if (/^[A-Z]:\/$/.test(real)) throw new Error(tr`Ouvrez un dossier du disque, pas le disque entier`);
    return real;
  }
  /** Demande une fois si le dossier est approuvé ; un refus n'est pas retenu. */
  async function askTrust(real: string, host: RemoteHost | undefined): Promise<boolean> {
    const key = host ? remoteUri(host.host, real) : real;
    if (state.trusted.includes(key)) return true;
    const { response } = await dialog.showMessageBox(window, {
      type: 'question',
      message: tr`Faire confiance au dossier « ${basename(real) || real} »${host ? tr` de ${host.host}` : ''} ?`,
      detail:
        tr`Les serveurs de langage, Git, les tests et le débogueur peuvent exécuter du code contenu dans ce dossier.\n\nSans confiance, l’IDE se limite à l’édition.`,
      buttons: [tr`Faire confiance`, tr`Édition seule`],
      defaultId: 1,
      cancelId: 1,
    });
    if (response !== 0) return false;
    state.trusted.push(key);
    return true;
  }
  async function attach(folder: string, trusted: boolean): Promise<void> {
    if (remote) await remote.call('addFolder', folder, trusted);
    else local.control.addFolder(folder, trusted);
  }
  function foldersChanged(): Folder[] {
    const key = address(workspace());
    const { [key]: _old, ...others } = state.folders ?? {};
    state.folders = extras.length ? { ...others, [key]: extras.map((f) => f.root) } : others;
    saveState();
    onRecent();
    showTitle();
    return allFolders();
  }
  const showTitle = () => window.setTitle(`${allFolders().map((f) => f.name).join(' + ')}${remote ? tr` [SSH : ${remote.host}]` : ''} — Triskell`);

  async function connect(host: string): Promise<RemoteHost> {
    for (const h of [remote, candidate]) if (h?.alive && h.host === host) return h;
    sshTarget(host);
    connecting?.abort();
    const attempt = (connecting = new AbortController());
    try {
      return await RemoteHost.connect(host, {
        progress: (text) => emit('remote-progress', text),
        ask: (question) => {
          const id = ++nextQuestion;
          const { promise, resolve } = Promise.withResolvers<string | null>();
          questions.set(id, resolve);
          emit('remote-ask', { id, host, question });
          return promise;
        },
      }, attempt.signal);
    } finally {
      for (const answer of questions.values()) answer(null);
      questions.clear();
      if (connecting === attempt) connecting = undefined;
      emit('remote-progress', '');
    }
  }
  /** Garde au plus une connexion en attente. */
  function propose(host: RemoteHost): RemoteHost {
    if (candidate !== host && candidate !== remote) candidate?.close();
    candidate = host === remote ? undefined : host;
    return host;
  }
  function use(host: RemoteHost | undefined): void {
    if (remote !== host) remote?.close();
    remote = host;
    if (candidate !== host) candidate?.close();
    candidate = undefined;
    remoteProcs.clear();
    if (!host) return;
    host.onEvent = (event, payload) => {
      if (event === 'proc-exit') remoteProcs.delete(payload.id);
      emit(event as keyof MainEvents, payload);
    };
    host.onLost = (reason) => {
      if (remote !== host) return;
      emit('remote-lost', { host: host.host, reason });
      for (const id of remoteProcs) emit('proc-exit', { id, code: null });
      remoteProcs.clear();
    };
  }
  const connected = () => {
    if (!remote) throw new Error(tr`Ce dossier n’est pas sur un serveur`);
    return remote;
  };
  const closeTerms = () => {
    for (const t of terms.values()) t.kill();
    terms.clear();
  };

  async function invoke(method: string, args: unknown[]): Promise<any> {
    if (!remote) return (local.methods as Record<string, (...a: any[]) => unknown>)[method](...args);
    const result = await remote.call(method, ...args);
    if (method === 'lspStart') remoteProcs.add(result);
    if (method === 'debugStart' || method === 'debugAttach') remoteProcs.add(result.id);
    return result;
  }
  /** Même appel que le dossier soit ici ou sur un serveur. */
  const folder = Object.fromEntries(Object.keys(local.methods).map((m) => [m, (...args: unknown[]) => invoke(m, args)])) as unknown as Workspace['methods'];

  const api = {
    ...folder,

    // ---- dossier de travail ----
    async pickFolder(title = tr`Ouvrir un dossier`): Promise<string | null> {
      const r = await dialog.showOpenDialog(window, { properties: ['openDirectory', 'createDirectory'], title });
      return r.filePaths[0] ?? null;
    },
    /** `path` : dossier du poste, ou adresse ssh://hôte/chemin. */
    async openFolder(path: string): Promise<{ root: string; name: string; trusted: boolean; remote: string | null; folders: Folder[] }> {
      const distant = parseRemote(path);
      const host = distant ? propose(await connect(distant.host)) : undefined;
      const real = await realFolder(distant?.path ?? path, host);
      const key = host ? remoteUri(host.host, real) : real;
      const trusted = await askTrust(real, host);
      closeTerms();
      local.control.close();
      root = null;
      extras = [];
      use(host);
      if (host) {
        await host.call('userSettings', userSettings());
        await host.call('open', real, trusted);
      } else local.control.open(real, trusted);
      root = real;
      addFolder(state, key);
      saveState();
      onRecent();
      const name = basename(real) || real;
      // Approbations déjà données ou refusées à l'ajout : rien n'est redemandé ici.
      extras = await Promise.all((state.folders?.[key] ?? []).map(async (path) => {
        try {
          if ((await realFolder(path, host)) !== path) throw new Error(tr`Ce chemin mène désormais ailleurs`);
          const extra = { root: path, trusted: state.trusted.includes(address(path)) };
          await attach(path, extra.trusted);
          return extra;
        } catch {
          return { root: path, trusted: false, missing: true };
        }
      }));
      showTitle();
      return { root: real, name, trusted, remote: host?.host ?? null, folders: allFolders() };
    },
    /** Ajoute un dossier à côté du principal, au même endroit que lui : poste ou serveur. */
    async addFolder(path: string): Promise<Folder[]> {
      const main = workspace();
      const host = remote;
      const distant = parseRemote(path);
      if (distant?.host !== host?.host) throw new Error(host ? tr`Choisissez un dossier de ${host.host} : tous les dossiers doivent être sur le même serveur` : tr`Choisissez un dossier de ce poste : un dossier distant s’ouvre à part`);
      const real = await realFolder(distant?.path ?? path, host);
      for (const f of allFolders()) {
        if (f.root === real && f.missing) continue;
        if (files.isInside(f.root, real)) throw new Error(f.root === real ? tr`« ${f.name} » est déjà ouvert` : tr`Ce dossier est déjà visible dans « ${f.name} »`);
        if (files.isInside(real, f.root)) throw new Error(tr`Ce dossier contient « ${f.name} », déjà ouvert`);
      }
      const trusted = await askTrust(real, host);
      if (root !== main || remote !== host) throw new Error(tr`Un autre dossier a été ouvert entre-temps`);
      await attach(real, trusted);
      const known = extras.findIndex((f) => f.root === real);
      extras.splice(known < 0 ? extras.length : known, 1, { root: real, trusted });
      return foldersChanged();
    },
    async removeFolder(path: string): Promise<Folder[]> {
      workspace();
      if (remote) await remote.call('removeFolder', path);
      else local.control.removeFolder(path);
      extras = extras.filter((f) => f.root !== path);
      return foldersChanged();
    },
    /** Dossier à rouvrir au lancement ; un dossier non approuvé reposerait sa question. */
    lastFolder: (): string | null => state.recent.slice(0, 1).find((p) => (parseRemote(p) || existsSync(p)) && state.trusted.includes(p)) ?? null,
    sessionLoad: () => sessions.load(address(workspace())),
    sessionSave(path: string, session: Session): Promise<void> {
      if (path !== root) throw new Error(tr`La session ne correspond pas au dossier ouvert`);
      return sessions.save(address(path), session);
    },
    recent: () => recentFolders(state),
    /** L'éditeur montre ce fichier. Ceux des bibliothèques et les réglages, hors du dossier, ne sont pas retenus. */
    fileShown(path: string): void {
      if (!root || !inWorkspace(path) || !addFile(state, address(root), path)) return;
      saveState();
      onRecent();
    },

    // ---- serveur distant ----
    /** Hôtes à proposer : ceux des dossiers récents, puis de ~/.ssh/config. */
    remoteHosts: async (): Promise<string[]> => [...new Set([...state.recent.map((p) => parseRemote(p)?.host).filter((h) => !!h), ...(await knownHosts())])] as string[],
    remoteConnect: async (host: string): Promise<void> => void propose(await connect(host)),
    remoteFolders(host: string, path: string): Promise<{ path: string; names: string[] }> {
      const found = [remote, candidate].find((h) => h?.alive && h.host === host);
      if (!found) throw new Error(tr`Connexion à ${host} perdue`);
      return found.call('subfolders', path);
    },
    remoteCancel(): void {
      connecting?.abort();
      candidate?.close();
      candidate = undefined;
    },
    remotePorts: (): Promise<ServerPort[]> => connected().call('ports'),
    /** Redirections en place ; celles qu'une coupure a arrêtées sont d'abord rétablies. */
    async remoteForwards(): Promise<Forward[]> {
      const host = connected();
      if (host.alive) await Promise.all((forwards.get(host.host) ?? []).map((f) => host.forward(f.target, f.local)));
      return host.forwards;
    },
    /** `answers` : un service répond sur ce port. */
    async remoteForward(target: string): Promise<{ forward: Forward; answers: boolean }> {
      const host = connected();
      const forward = await host.forward(target);
      forwards.set(host.host, host.forwards);
      return { forward, answers: await answers(forward.local) };
    },
    async remoteUnforward(target: string): Promise<Forward[]> {
      const host = connected();
      await host.unforward(target);
      forwards.set(host.host, host.forwards);
      return host.forwards;
    },
    remoteAnswer(id: number, answer: string | null): void {
      questions.get(id)?.(answer);
      questions.delete(id);
    },

    // ---- réglages ----
    async settings(at?: string): Promise<Settings> {
      // Connexion perdue : les réglages du poste suffisent à l'affichage.
      if (!remote?.alive) return remote ? loadSettings(null, false) : local.methods.settings(at);
      await remote.call('userSettings', userSettings());
      return remote.call('settings', at);
    },
    chooseTheme: (id: string) => saveUserSetting('theme', id),
    setMatrixRain: (on: boolean) => saveUserSetting('matrixRain', on),
    saveGlobalTestCommands: (language: Language, value: unknown) => saveGlobalTestCommands(language, value),
    chooseKeymap: (id: Keymap) => saveUserSetting('keymap', id),
    chooseLanguage: (id: Settings['language']) => saveUserSetting('language', id),
    /** Thèmes des réglages utilisateur, sans ceux du projet. */
    userThemes: () => loadSettings(null, false).themes,
    /** Écrit un thème dans les réglages utilisateur et le choisit. */
    saveTheme(id: string, theme: CustomTheme, added: boolean): void {
      const own = loadSettings(null, false).themes;
      if (added && Object.hasOwn(own, id)) throw new Error(tr`Le thème « ${id} » existe déjà`);
      saveUserSetting('themes', { ...own, [id]: theme });
      saveUserSetting('theme', id);
    },
    deleteTheme(id: string): void {
      const { theme, themes: { [id]: _old, ...others } } = loadSettings(null, false);
      const child = Object.entries(others).find(([, t]) => t.extends === id);
      if (child) throw new Error(tr`Le thème « ${child[1].label || child[0]} » part de celui-ci : supprimez-le d’abord`);
      if (theme === id) saveUserSetting('theme', 'auto');
      saveUserSetting('themes', others);
    },
    async settingsFile(scope: 'user' | 'workspace', at?: string): Promise<string> {
      if (scope === 'workspace') return folder.projectSettingsFile(at);
      ensureSettingsFile(userSettingsPath());
      return userSettingsPath();
    },
    async readFile(path: string): Promise<FileData> {
      return isUserSettings(path) ? files.readText(path) : folder.readFile(path);
    },
    async writeFile(path: string, text: string, expected?: number, encoding?: Encoding): Promise<number> {
      return isUserSettings(path) ? files.writeText(path, text, expected, encoding) : folder.writeFile(path, text, expected, encoding);
    },
    async confirm(message: string, detail: string, buttons: string[]): Promise<number> {
      const r = await dialog.showMessageBox(window, { type: 'warning', message, detail, buttons, defaultId: 0, cancelId: buttons.length - 1 });
      return r.response;
    },

    // ---- terminal ----
    /** Sans tâche : un shell interactif, dans le dossier ouvert `at`. */
    async termCreate(cols: number, rows: number, task?: Task, at?: string): Promise<number> {
      const id = ++nextTerm;
      const size = { name: 'xterm-256color', cols, rows };
      let term: pty.IPty;
      if (remote) {
        const { script } = await remote.call('termPrepare', id, task, at);
        term = pty.spawn(native(which('ssh') ?? 'ssh'), remote.terminalArgs(script), { ...size, cwd: homedir(), env: { ...process.env, ...remote.askEnv() } as Record<string, string> });
      } else {
        const { cwd } = local.control.termPrepare(id, task, at);
        const { file, args, verbatim } = terminalProgram(local.methods.settings(task?.folder ?? at), task);
        term = pty.spawn(file, verbatim ? args.join(' ') : args, {
          ...size,
          cwd,
          // CHERE_INVOKING : Git Bash repartirait sinon du dossier personnel.
          env: { ...process.env, ...(WINDOWS ? { CHERE_INVOKING: '1' } : {}), TERM_PROGRAM: 'triskell', COLORTERM: 'truecolor', ...task?.env } as Record<string, string>,
        });
        local.control.termPid(id, term.pid);
      }
      terms.set(id, term);
      term.onData((data) => emit('term-data', { id, data }));
      term.onExit(({ exitCode, signal }) => {
        terms.delete(id);
        emit('term-exit', { id, code: exitCode, signal: signal || Number(killed.delete(id)) });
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
    termKill(id: number): void {
      if (WINDOWS && terms.has(id)) killed.add(id);
      terms.get(id)?.kill();
    },
  };

  // ---- charge ----
  // Mesurée ici et non dans l'interface, dont les minuteries ralentissent quand la fenêtre est masquée.
  let measuring: NodeJS.Timeout | undefined;
  let answering = false;
  async function serverLoad(host: RemoteHost): Promise<Load | null> {
    if (answering) return null;
    answering = true;
    const answer = (host.call('load') as Promise<Load | null>).catch(() => null).finally(() => (answering = false));
    // Une connexion lente ne retarde pas la mesure du poste.
    return Promise.race([answer, delay(1500, null)]);
  }
  async function measure(): Promise<void> {
    const at = Date.now();
    const desk = await meter.read([...local.control.programs(), ...[...terms.values()].map(({ pid }) => ({ pid, label: TERMINALS }))]);
    const host = remote;
    const server = host?.alive ? await serverLoad(host) : null;
    if (window.isDestroyed()) return;
    emit('load', { at, host: host?.host ?? null, desk, server });
    measuring = setTimeout(() => void measure(), Math.max(200, at + EVERY - Date.now()));
  }
  void measure();

  const dispose = () => {
    clearTimeout(measuring);
    meter.close();
    closeTerms();
    local.control.close();
    connecting?.abort();
    candidate?.close();
    remote?.close();
  };
  const recents = {
    items: () => recentItems(state, root && address(root)),
    clearFolders(): void {
      // Le premier est le dossier ouvert, celui que rouvre le prochain lancement.
      state.recent = state.recent.slice(0, 1);
      saveState();
      onRecent();
    },
    clearFiles(): void {
      state.recentFiles = [];
      saveState();
      onRecent();
    },
  };
  return { api, dispose, recents };
}

export type Api = ReturnType<typeof createApi>['api'] & ReturnType<typeof createUpdates>['methods'] & ReturnType<typeof createAppMenu>['methods'];
