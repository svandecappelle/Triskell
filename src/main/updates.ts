/**
 * Mise à jour de Triskell. electron-updater cherche et télécharge (somme SHA-512 vérifiée) ; rien ne démarre sans accord.
 * Sous Linux, l'installation est faite ici : la sienne efface l'AppImage avant de poser la nouvelle, et perd les options de lancement.
 */
import { app, shell } from 'electron';
import { AppImageUpdater, type AppUpdater, CancellationToken, DebUpdater, NsisUpdater, type ProgressInfo, type UpdateInfo } from 'electron-updater';
import { accessSync, constants, existsSync, readFileSync, writeFileSync } from 'node:fs';
import type { UpdateState } from '../shared/types';
import { runningAppImage } from './app-menu';
import { exec } from './exec';
import { dirname, join, slash, WINDOWS } from './paths';
import { githubRepo, releasePage, replaceAppImage } from './release';
import { spawn } from './spawn';
import { userSettings } from './settings';
import { which } from './which';
import { tr } from '../shared/i18n';

const FIRST = 10_000;
const EVERY = 6 * 3600_000;

type Kind = 'appimage' | 'deb' | 'nsis' | 'link';

const canWrite = (path: string) => {
  try {
    accessSync(path, constants.W_OK);
    return true;
  } catch {
    return false;
  }
};

/** Relance Triskell, une fois sa fenêtre fermée. */
export function relaunch(appImage: string | null): void {
  if (!appImage) return app.relaunch();
  // relaunch() partirait de l'ancienne image, démontée dès la fin de l'application : la nouvelle ne démarrerait pas.
  spawn(appImage, process.argv.slice(1), { detached: true, stdio: 'ignore' }).on('error', () => {}).unref();
}

/** `restart` : ferme la fenêtre en enregistrant la session, puis appelle la fonction ; répond faux si l'utilisateur y renonce. */
export function createUpdates(userData: string, emit: (state: UpdateState) => void, restart: (after: () => void) => Promise<boolean>) {
  // Essais seulement : un paquet n'écoute que l'adresse inscrite à sa construction.
  const testConfig = app.isPackaged ? undefined : process.env.TRISKELL_UPDATE_CONFIG;
  const resources = slash(process.resourcesPath);
  const configPath = testConfig ?? join(resources, 'app-update.yml');
  const appImage = runningAppImage();
  const isDeb = !WINDOWS && !appImage && existsSync(join(resources, 'package-type')) && readFileSync(join(resources, 'package-type'), 'utf8').trim() === 'deb';

  let updater: AppUpdater | undefined;
  let kind: Kind = 'link';
  let reason = '';
  if (!app.isPackaged && !testConfig) reason = tr`Triskell est lancé depuis ses sources : mettez-les à jour avec Git, puis relancez « npm start ».`;
  else if (!existsSync(configPath)) reason = tr`Ce paquet a été construit sans adresse de mise à jour.`;
  else if (WINDOWS) {
    updater = new NsisUpdater();
    // Le .zip n'a pas de programme de désinstallation : l'installateur créerait une seconde copie.
    if (existsSync(join(dirname(slash(process.execPath)), `Uninstall ${app.getName()}.exe`))) kind = 'nsis';
  } else if (appImage) {
    updater = new AppImageUpdater();
    if (canWrite(dirname(appImage))) kind = 'appimage';
  } else if (isDeb) {
    updater = new DebUpdater();
    if (which('pkexec') && which('apt-get')) kind = 'deb';
  } else reason = tr`Triskell n’a pas été installé par un paquet : téléchargez la nouvelle version à la main.`;

  const memoryPath = join(userData, 'updates.json');
  let skipped = '';
  try {
    skipped = JSON.parse(readFileSync(memoryPath, 'utf8')).skipped ?? '';
  } catch {
    // Aucune version ignorée.
  }

  let state: UpdateState = { current: app.getVersion(), status: 'none', automatic: kind !== 'link', needsPassword: kind === 'deb', closesToInstall: kind === 'nsis', percent: 0 };
  const set = (change: Partial<UpdateState>) => {
    state = { ...state, ...change };
    emit(state);
  };
  let file = '';
  /** Déjà en place sur le disque : il ne reste qu'à redémarrer. */
  let installed = false;
  let download: CancellationToken | undefined;
  let checking: Promise<UpdateInfo | null> | undefined;

  if (updater) {
    updater.autoDownload = false;
    updater.autoInstallOnAppQuit = false;
    updater.logger = null;
    if (testConfig) {
      updater.forceDevUpdateConfig = true;
      updater.updateConfigPath = testConfig;
    }
    updater.on('download-progress', (p: ProgressInfo) => state.status === 'downloading' && Math.floor(p.percent) !== state.percent && set({ percent: Math.floor(p.percent) }));
    // Sans écouteur, Node arrêterait l'application ; l'erreur revient aussi par la promesse.
    updater.on('error', () => {});
  }

  function describe(info: UpdateInfo): NonNullable<UpdateState['next']> {
    const notes = Array.isArray(info.releaseNotes) ? info.releaseNotes.map((n) => n.note).join('\n') : info.releaseNotes;
    return { version: info.version, notes: notes ?? '', date: info.releaseDate };
  }

  const github = existsSync(configPath) ? githubRepo(readFileSync(configPath, 'utf8')) : null;
  /** Le dépôt des versions est privé : GitHub ne répond qu'avec le compte de l'utilisateur. */
  let isPrivate = false;
  /** Jeton de l'outil « gh », gardé en mémoire et demandé à chaque recherche : Triskell n'en enregistre aucun. */
  async function ghToken(): Promise<string> {
    const gh = which('gh');
    if (!gh) throw new Error(tr`les versions sont introuvables. Si leur dépôt est privé, installez « gh », l’outil de GitHub, puis lancez « gh auth login »`);
    const { code, stdout } = await exec(gh, ['auth', 'token', '--hostname', github!.host && !github!.protocol ? github!.host : 'github.com'], { signal: AbortSignal.timeout(10_000) });
    if (code !== 0 || !stdout.trim()) throw new Error(tr`les versions sont introuvables. Si leur dépôt est privé, lancez « gh auth login » dans un terminal`);
    return stdout.trim();
  }
  async function search(): Promise<UpdateInfo | null> {
    const latest = async () => {
      const found = await updater!.checkForUpdates();
      return found?.isUpdateAvailable ? found.updateInfo : null;
    };
    if (!isPrivate) {
      try {
        return await latest();
      } catch (e) {
        // GitHub ne distingue pas un dépôt privé d'un dépôt absent.
        if (!github || (e as { statusCode?: number }).statusCode !== 404) throw e;
      }
    }
    updater!.setFeedURL({ provider: 'github', ...github!, token: await ghToken() });
    // Le téléchargement partiel suit lui-même les redirections : le jeton n'a pas à y passer.
    updater!.disableDifferentialDownload = true;
    isPrivate = true;
    try {
      return await latest();
    } catch (e) {
      if (/\b401\b/.test(String(e))) throw new Error(tr`la connexion à GitHub a expiré, relancez « gh auth login »`);
      if (/\b40[34]\b/.test(String(e))) throw new Error(tr`votre compte GitHub n’a pas accès à ${github!.owner}/${github!.repo}, ou aucune version n’y est publiée`);
      throw e;
    }
  }

  /** `asked` : demandé par l'utilisateur ; une version ignorée lui est alors montrée. */
  function check(asked: boolean): Promise<UpdateState> {
    if (reason) return Promise.reject(new Error(reason));
    // Un téléchargement ou une version prête ne sont pas remis en cause.
    if (state.status === 'downloading' || state.status === 'ready' || state.status === 'installing') return Promise.resolve(state);
    checking ??= search().catch((e: Error) => {
      throw new Error(tr`Recherche de mise à jour impossible : ${e.message.split('\n')[0]}`);
    }).finally(() => (checking = undefined));
    return checking.then((info) => {
      if (state.status !== 'none' && state.status !== 'available') return state;
      if (info && (asked || info.version !== skipped)) set({ status: 'available', next: describe(info) });
      else if (state.status !== 'none') set({ status: 'none', next: undefined });
      return state;
    });
  }

  let timer: NodeJS.Timeout | undefined;
  async function regularly(): Promise<void> {
    try {
      // Réglage global seulement : un projet n'a pas à en décider. Illisible, on s'abstient.
      if (userSettings().updates !== false) await check(false);
    } catch {
      // Hors ligne, ou serveur absent : la prochaine fois.
    }
    timer = setTimeout(() => void regularly(), EVERY);
  }
  if (!reason) timer = setTimeout(() => void regularly(), testConfig ? 0 : FIRST);

  const methods = {
    updateState: (): UpdateState => state,
    updateCheck: () => check(true),
    updateSkip(): void {
      skipped = state.next?.version ?? '';
      writeFileSync(memoryPath, JSON.stringify({ skipped }));
      set({ status: 'none', next: undefined });
    },
    /** Ouvre la page de téléchargement, quand Triskell ne peut pas se remplacer lui-même. */
    async updatePage(): Promise<void> {
      const page = releasePage(readFileSync(configPath, 'utf8'), state.next?.version ?? '');
      if (!page) throw new Error(tr`L’adresse de téléchargement est inconnue`);
      await shell.openExternal(page);
    },
    async updateDownload(): Promise<void> {
      if (state.status !== 'available' || kind === 'link') return;
      const token = (download = new CancellationToken());
      set({ status: 'downloading', percent: 0 });
      try {
        [file] = await updater!.downloadUpdate(token);
        set({ status: 'ready' });
      } catch (e) {
        set({ status: 'available' });
        if (!token.cancelled) throw new Error(tr`Téléchargement interrompu : ${/checksum mismatch/.test(String(e)) ? tr`le fichier reçu est abîmé, rien n’a été installé` : (e as Error).message.split('\n')[0]}`);
      }
    },
    updateCancel: (): void => download?.cancel(),
    async updateInstall(): Promise<void> {
      if (state.status !== 'ready') return;
      set({ status: 'installing' });
      try {
        if (!installed && kind === 'appimage') await replaceAppImage(appImage!, file);
        if (!installed && kind === 'deb') {
          const { code, stderr } = await exec(which('pkexec')!, [which('apt-get')!, 'install', '-y', file], { env: { LC_ALL: 'C.UTF-8' } });
          // 126 : fenêtre du mot de passe fermée ; 127 : refusé.
          if (code === 126 || code === 127) throw new Error(tr`Installation annulée : le mot de passe administrateur est nécessaire`);
          if (code !== 0) throw new Error(tr`Installation impossible : ${stderr.trim().split('\n').at(-1) || tr`apt-get a échoué (${code})`}`);
        }
        installed = kind !== 'nsis';
        const done = await restart(() => {
          // Sans « silencieux » : l'installateur se montre pendant la copie, et rouvre Triskell (build/installer.nsh).
          if (kind === 'nsis') return (updater as NsisUpdater).quitAndInstall(false);
          relaunch(appImage);
        });
        if (!done) set({ status: 'ready' });
      } catch (e) {
        set({ status: 'ready' });
        throw e;
      }
    },
  };
  return { methods, dispose: () => (clearTimeout(timer), download?.cancel()) };
}
