import { wantedLocale } from './locale';
import { app, BrowserWindow, ipcMain, Menu, type MenuItemConstructorOptions, net, protocol, shell, dialog } from 'electron';
import { statSync } from 'node:fs';
import { parseRemote } from '../shared/remote';
import { createApi } from './api';
import { createAppMenu, runningAppImage } from './app-menu';
import { loadShellEnv } from './env';
import { join, normalize, pathToFileURL, resolve, slash, WINDOWS } from './paths';
import type { RecentItem } from './recent';
import { createUpdates, relaunch } from './updates';
import { locale, tr } from '../shared/i18n';

protocol.registerSchemesAsPrivileged([{ scheme: 'triskell', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
if (process.env.TRISKELL_USER_DATA) app.setPath('userData', process.env.TRISKELL_USER_DATA);

const ORIGIN = 'triskell://app';
let dirty = 0;

type Recents = ReturnType<typeof createApi>['recents'];

function menu(window: BrowserWindow, recents?: Recents, appImage = false): Menu {
  const item = (label: string, id: string, accelerator?: string): MenuItemConstructorOptions => ({
    label,
    accelerator,
    // Les raccourcis sont traités par l'interface ; le menu ne fait que les afficher.
    registerAccelerator: false,
    click: () => window.webContents.send('menu', id),
  });
  const sep: MenuItemConstructorOptions = { type: 'separator' };
  const recent = (label: string, items: RecentItem[] = [], clear?: () => void): MenuItemConstructorOptions => ({
    label,
    enabled: items.length > 0,
    submenu: [
      ...items.map((i) => ({ label: i.label, click: () => window.webContents.send('open-recent', i.target) })),
      sep,
      { label: tr`Effacer cette liste`, click: clear },
    ],
  });
  const { folders, files } = recents?.items() ?? {};
  return Menu.buildFromTemplate([
    {
      label: tr`Fichier`,
      submenu: [
        item(tr`Ouvrir un dossier…`, 'folder.open', 'Ctrl+O'),
        item(tr`Ouvrir un dossier distant (SSH)…`, 'folder.openRemote', 'Ctrl+Shift+R'),
        item(tr`Ajouter un dossier à l’espace de travail…`, 'folder.add'),
        item(tr`Ports du serveur (SSH)…`, 'folder.ports'),
        item(tr`Nouveau fichier`, 'file.new', 'Ctrl+N'),
        sep,
        recent(tr`Dossiers récents`, folders, recents?.clearFolders),
        recent(tr`Fichiers récents`, files, recents?.clearFiles),
        sep,
        item(tr`Enregistrer`, 'file.save', 'Ctrl+S'),
        item(tr`Tout enregistrer`, 'file.saveAll', 'Ctrl+Shift+S'),
        item(tr`Fermer l’onglet`, 'file.close', 'Ctrl+W'),
        sep,
        item(tr`Réglages globaux (tous les projets)`, 'settings.user', 'Ctrl+,'),
        item(tr`Réglages du projet`, 'settings.workspace'),
        item(tr`Outils de langage`, 'tools.show'),
        sep,
        { label: tr`Quitter`, role: 'quit' },
      ],
    },
    {
      label: tr`Édition`,
      submenu: [
        { label: tr`Couper`, role: 'cut' },
        { label: tr`Copier`, role: 'copy' },
        { label: tr`Coller`, role: 'paste' },
        sep,
        item(tr`Mettre en forme`, 'editor.format', 'Ctrl+Shift+I'),
        item(tr`Mettre en forme la sélection`, 'editor.formatSelection'),
        item(tr`Organiser les imports`, 'editor.imports', 'Shift+Alt+O'),
        item(tr`Renommer le symbole`, 'editor.rename', 'F2'),
        sep,
        item(tr`Langage du fichier…`, 'editor.language'),
        item(tr`Encodage du fichier…`, 'editor.encoding'),
      ],
    },
    {
      label: tr`Navigation`,
      submenu: [
        item(tr`Aller au fichier…`, 'go.file', 'Ctrl+P'),
        item(tr`Aller au symbole du projet…`, 'go.projectSymbol', 'Ctrl+T'),
        item(tr`Toutes les commandes…`, 'go.command', 'Ctrl+Shift+P'),
        item(tr`Base de données (SQL)`, 'view.database'),
        item(tr`Conteneurs Docker`, 'view.docker'),
        item(tr`Journal des erreurs`, 'view.journal'),
        item(tr`Rechercher dans le projet`, 'view.search', 'Ctrl+Shift+F'),
        item(tr`Remplacer dans le projet`, 'view.replace', 'Ctrl+Shift+H'),
        item(tr`Aller à la définition`, 'editor.definition', 'F12'),
        item(tr`Aller à l’implémentation`, 'editor.implementation', 'Ctrl+F12'),
        item(tr`Aller à la définition du type`, 'editor.typeDefinition'),
        item(tr`Trouver les références`, 'editor.references', 'Shift+F12'),
        item(tr`Hiérarchie des appels`, 'editor.calls', 'Shift+Alt+H'),
        sep,
        item(tr`Repères : plan, marque-pages, TODO`, 'view.landmarks'),
        item(tr`Ajouter ou retirer un marque-page`, 'bookmark.toggle', 'Ctrl+F9'),
        item(tr`Marque-page suivant`, 'bookmark.next', 'Ctrl+F11'),
        item(tr`Marque-page précédent`, 'bookmark.previous', 'Ctrl+Shift+F11'),
        sep,
        item(tr`Fichier modifié suivant (Git)`, 'git.nextFile', 'Ctrl+F7'),
        item(tr`Fichier modifié précédent (Git)`, 'git.previousFile', 'Ctrl+Shift+F7'),
      ],
    },
    {
      label: tr`Exécution`,
      submenu: [
        item(tr`Exécuter le fichier`, 'run.file', 'Ctrl+F5'),
        item(tr`Lancer une tâche…`, 'task.run', 'Ctrl+Shift+B'),
        item(tr`Envoyer la requête HTTP sous le curseur`, 'http.send'),
        item(tr`Déboguer`, 'debug.start', 'F5'),
        item(tr`Arrêter le débogage`, 'debug.stop', 'Shift+F5'),
        item(tr`Point d’arrêt`, 'debug.toggle', 'F9'),
        sep,
        item(tr`Lancer le test sous le curseur`, 'test.cursor', 'Ctrl+F10'),
        item(tr`Go : générer un test de la fonction`, 'generate.test'),
        item(tr`Go : implémenter une interface…`, 'generate.implement'),
        item(tr`Lancer tous les tests`, 'test.all'),
        item(tr`Configurer les commandes de test…`, 'test.configure'),
        item(tr`Relancer les tests en échec`, 'test.failed', 'Ctrl+Shift+F10'),
        item(tr`Lancer tous les tests avec la couverture`, 'test.coverage'),
        item(tr`Nouveau terminal`, 'terminal.new', 'Ctrl+Shift+T'),
      ],
    },
    {
      label: tr`Affichage`,
      submenu: [
        item(tr`Partager l’éditeur en deux`, 'editor.split', 'Ctrl+\\'),
        item(tr`Déplacer l’onglet de l’autre côté`, 'editor.moveAside'),
        item(tr`Aperçu Markdown`, 'markdown.preview', 'Ctrl+Shift+M'),
        item(tr`Panneau inférieur`, 'view.panel', 'Ctrl+J'),
        item(tr`Indications dans le code (paramètres et types)`, 'editor.hints'),
        item(tr`Charge de Triskell (processeur et mémoire)`, 'view.load'),
        sep,
        item(tr`Choisir un thème…`, 'theme.pick'),
        item(tr`Personnaliser le thème…`, 'theme.create'),
        item(tr`Raccourcis clavier : par défaut, Neovim, Emacs…`, 'keymap.pick'),
        item(tr`Langue de l’interface…`, 'language.pick'),
        sep,
        item(tr`Agrandir le texte (zone active)`, 'zoom.in', 'Ctrl+='),
        item(tr`Réduire le texte (zone active)`, 'zoom.out', 'Ctrl+-'),
        item(tr`Rétablir la taille du texte`, 'zoom.reset', 'Ctrl+0'),
        sep,
        // Sans raccourci : ceux du zoom servent à la zone active.
        { label: tr`Agrandir l’interface`, click: () => (window.webContents.zoomLevel += 0.5) },
        { label: tr`Réduire l’interface`, click: () => (window.webContents.zoomLevel -= 0.5) },
        { label: tr`Interface à la taille normale`, click: () => (window.webContents.zoomLevel = 0) },
        sep,
        { label: tr`Plein écran`, role: 'togglefullscreen' },
        { label: tr`Outils de développement`, role: 'toggleDevTools' },
      ],
    },
    {
      label: tr`Aide`,
      submenu: [
        item(tr`Rechercher une mise à jour…`, 'update.check'),
        ...(appImage ? [item(tr`Ajouter Triskell au menu des applications`, 'appMenu.add'), item(tr`Retirer Triskell du menu des applications`, 'appMenu.remove')] : []),
        sep,
        item(tr`À propos de Triskell`, 'about.show'),
      ],
    },
  ]);
}

async function start(): Promise<void> {
  const envReady = loadShellEnv();
  await app.whenReady();
  const base = join(__dirname, 'renderer');
  protocol.handle('triskell', (req) => {
    const path = normalize(join(base, decodeURIComponent(new URL(req.url).pathname)));
    if (!path.startsWith(`${base}/`)) return new Response(tr`Interdit`, { status: 403 });
    return net.fetch(pathToFileURL(path).toString());
  });
  const window = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 800,
    minHeight: 500,
    title: 'Triskell',
    // Sous Windows, la fenêtre prend l'icône du programme, qui a toutes les tailles.
    icon: WINDOWS && app.isPackaged ? undefined : join(__dirname, 'icon.png'),
    backgroundColor: '#1b1d23',
    webPreferences: { preload: join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false, additionalArguments: [`--triskell-lang=${locale()}`] },
  });
  Menu.setApplicationMenu(menu(window));
  await envReady;

  /** Nouvelle version ou autre langue : ce qui reste à faire une fois la fenêtre fermée, et la réponse à celui qui l'a demandé. */
  let restarting: { after: () => void; answer: (done: boolean) => void } | undefined;
  const restart = (after: () => void) => new Promise<boolean>((answer) => {
    restarting = { after, answer };
    window.close();
  });
  const updates = createUpdates(app.getPath('userData'), (state) => {
    if (!window.isDestroyed()) window.webContents.send('update', state);
  }, restart);
  const language = {
    /** Les réglages globaux demandent une autre langue que celle affichée. */
    languageChanged: () => (wantedLocale() ?? locale()) !== locale(),
    restart: async () => void (await restart(() => relaunch(runningAppImage()))),
  };
  const appMenu = createAppMenu(runningAppImage(), join(__dirname, 'icon.png'));
  // Entrée d'un autre outil, ou dossier illisible : rien à suivre, et la commande le dira.
  void appMenu.refresh().catch(() => {});
  const showMenu = () => Menu.setApplicationMenu(menu(window, recents, appMenu.supported));
  const { api: own, dispose, recents } = createApi(window, app.getPath('userData'), showMenu);
  const api = { ...own, ...updates.methods, ...appMenu.methods, ...language };
  showMenu();
  ipcMain.handle('call', async (event, method: string, args: unknown[]) => {
    if (!event.senderFrame?.url.startsWith(`${ORIGIN}/`)) throw new Error(tr`Origine refusée`);
    if (method === 'setDirty') return void (dirty = Number(args[0]));
    if (method === 'readyToClose') return finishClosing(args[0] === true);
    if (method === 'initialFolder') return initialFolder();
    if (!Object.hasOwn(api, method)) throw new Error(tr`Méthode inconnue : ${method}`);
    return (api as Record<string, (...a: any[]) => unknown>)[method](...args);
  });

  window.webContents.on('will-navigate', (e) => e.preventDefault());
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  // Avant de fermer, l'interface enregistre la session : le texte non enregistré sera retrouvé.
  let waiting: NodeJS.Timeout | undefined;
  let closing = false;
  window.on('close', (e) => {
    if (closing || window.webContents.isCrashed()) return;
    e.preventDefault();
    if (waiting) return;
    waiting = setTimeout(() => finishClosing(false), 5000);
    window.webContents.send('closing', null);
  });
  function finishClosing(saved: boolean): void {
    if (!waiting) return;
    clearTimeout(waiting);
    waiting = undefined;
    if (saved || !dirty || confirmLoss()) {
      closing = true;
      window.close();
    } else {
      restarting?.answer(false);
      restarting = undefined;
    }
  }
  const confirmLoss = (): boolean => {
    const choice = dialog.showMessageBoxSync(window, {
      type: 'warning',
      message: tr`${dirty} fichier(s) non enregistré(s)`,
      detail: tr`La session n’a pas pu être sauvegardée : quitter maintenant fera perdre ces modifications.`,
      buttons: [tr`Annuler`, tr`Quitter sans enregistrer`],
      defaultId: 0,
      cancelId: 0,
    });
    return choice === 1;
  };
  window.on('closed', () => {
    updates.dispose();
    dispose();
    restarting?.after();
  });
  await window.loadURL(`${ORIGIN}/index.html`);
}

function initialFolder(): string | null {
  // En développement, le premier chemin est celui de l'application elle-même.
  const arg = process.argv.slice(1).find((a) => !a.startsWith('-') && resolve(a) !== slash(app.getAppPath()));
  if (!arg) return null;
  if (parseRemote(arg)) return arg;
  try {
    return statSync(arg).isDirectory() ? arg : null;
  } catch {
    return null;
  }
}

app.on('window-all-closed', () => app.quit());
void start();
