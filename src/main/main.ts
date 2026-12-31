import { app, BrowserWindow, ipcMain, Menu, type MenuItemConstructorOptions, net, protocol, shell, dialog } from 'electron';
import { statSync } from 'node:fs';
import { parseRemote } from '../shared/remote';
import { createApi } from './api';
import { createAppMenu, runningAppImage } from './app-menu';
import { loadShellEnv } from './env';
import { join, normalize, pathToFileURL, resolve, slash, WINDOWS } from './paths';
import type { RecentItem } from './recent';
import { createUpdates } from './updates';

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
      { label: 'Effacer cette liste', click: clear },
    ],
  });
  const { folders, files } = recents?.items() ?? {};
  return Menu.buildFromTemplate([
    {
      label: 'Fichier',
      submenu: [
        item('Ouvrir un dossier…', 'folder.open', 'Ctrl+O'),
        item('Ouvrir un dossier distant (SSH)…', 'folder.openRemote', 'Ctrl+Shift+R'),
        item('Ajouter un dossier à l’espace de travail…', 'folder.add'),
        item('Ports du serveur (SSH)…', 'folder.ports'),
        item('Nouveau fichier', 'file.new', 'Ctrl+N'),
        sep,
        recent('Dossiers récents', folders, recents?.clearFolders),
        recent('Fichiers récents', files, recents?.clearFiles),
        sep,
        item('Enregistrer', 'file.save', 'Ctrl+S'),
        item('Tout enregistrer', 'file.saveAll', 'Ctrl+Shift+S'),
        item('Fermer l’onglet', 'file.close', 'Ctrl+W'),
        sep,
        item('Réglages globaux (tous les projets)', 'settings.user', 'Ctrl+,'),
        item('Réglages du projet', 'settings.workspace'),
        item('Outils de langage', 'tools.show'),
        sep,
        { label: 'Quitter', role: 'quit' },
      ],
    },
    {
      label: 'Édition',
      submenu: [
        { label: 'Couper', role: 'cut' },
        { label: 'Copier', role: 'copy' },
        { label: 'Coller', role: 'paste' },
        sep,
        item('Mettre en forme', 'editor.format', 'Ctrl+Shift+I'),
        item('Organiser les imports', 'editor.imports', 'Shift+Alt+O'),
        item('Renommer le symbole', 'editor.rename', 'F2'),
        sep,
        item('Langage du fichier…', 'editor.language'),
      ],
    },
    {
      label: 'Navigation',
      submenu: [
        item('Aller au fichier…', 'go.file', 'Ctrl+P'),
        item('Aller au symbole du projet…', 'go.projectSymbol', 'Ctrl+T'),
        item('Toutes les commandes…', 'go.command', 'Ctrl+Shift+P'),
        item('Base de données (SQL)', 'view.database'),
        item('Conteneurs Docker', 'view.docker'),
        item('Journal des erreurs', 'view.journal'),
        item('Rechercher dans le projet', 'view.search', 'Ctrl+Shift+F'),
        item('Remplacer dans le projet', 'view.replace', 'Ctrl+Shift+H'),
        item('Aller à la définition', 'editor.definition', 'F12'),
        item('Trouver les références', 'editor.references', 'Shift+F12'),
      ],
    },
    {
      label: 'Exécution',
      submenu: [
        item('Exécuter le fichier', 'run.file', 'Ctrl+F5'),
        item('Lancer une tâche…', 'task.run', 'Ctrl+Shift+B'),
        item('Envoyer la requête HTTP sous le curseur', 'http.send'),
        item('Déboguer', 'debug.start', 'F5'),
        item('Arrêter le débogage', 'debug.stop', 'Shift+F5'),
        item('Point d’arrêt', 'debug.toggle', 'F9'),
        sep,
        item('Lancer le test sous le curseur', 'test.cursor', 'Ctrl+F10'),
        item('Go : générer un test de la fonction', 'generate.test'),
        item('Go : implémenter une interface…', 'generate.implement'),
        item('Lancer tous les tests', 'test.all'),
        item('Configurer les commandes de test…', 'test.configure'),
        item('Relancer les tests en échec', 'test.failed', 'Ctrl+Shift+F10'),
        item('Lancer tous les tests avec la couverture', 'test.coverage'),
        item('Nouveau terminal', 'terminal.new', 'Ctrl+Shift+T'),
      ],
    },
    {
      label: 'Affichage',
      submenu: [
        item('Partager l’éditeur en deux', 'editor.split', 'Ctrl+\\'),
        item('Déplacer l’onglet de l’autre côté', 'editor.moveAside'),
        item('Aperçu Markdown', 'markdown.preview', 'Ctrl+Shift+M'),
        item('Panneau inférieur', 'view.panel', 'Ctrl+J'),
        item('Charge de Triskell (processeur et mémoire)', 'view.load'),
        sep,
        item('Choisir un thème…', 'theme.pick'),
        item('Personnaliser le thème…', 'theme.create'),
        item('Raccourcis clavier : par défaut, Neovim, Emacs…', 'keymap.pick'),
        sep,
        item('Agrandir le texte (zone active)', 'zoom.in', 'Ctrl+='),
        item('Réduire le texte (zone active)', 'zoom.out', 'Ctrl+-'),
        item('Rétablir la taille du texte', 'zoom.reset', 'Ctrl+0'),
        sep,
        // Sans raccourci : ceux du zoom servent à la zone active.
        { label: 'Agrandir l’interface', click: () => (window.webContents.zoomLevel += 0.5) },
        { label: 'Réduire l’interface', click: () => (window.webContents.zoomLevel -= 0.5) },
        { label: 'Interface à la taille normale', click: () => (window.webContents.zoomLevel = 0) },
        sep,
        { label: 'Plein écran', role: 'togglefullscreen' },
        { label: 'Outils de développement', role: 'toggleDevTools' },
      ],
    },
    {
      label: 'Aide',
      submenu: [
        item('Rechercher une mise à jour…', 'update.check'),
        ...(appImage ? [item('Ajouter Triskell au menu des applications', 'appMenu.add'), item('Retirer Triskell du menu des applications', 'appMenu.remove')] : []),
        sep,
        item('À propos de Triskell', 'about.show'),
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
    if (!path.startsWith(`${base}/`)) return new Response('Interdit', { status: 403 });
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
    webPreferences: { preload: join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false },
  });
  Menu.setApplicationMenu(menu(window));
  await envReady;

  /** Mise à jour prête : ce qui reste à faire une fois la fenêtre fermée, et la réponse à celui qui l'a demandé. */
  let restarting: { after: () => void; answer: (done: boolean) => void } | undefined;
  const updates = createUpdates(app.getPath('userData'), (state) => {
    if (!window.isDestroyed()) window.webContents.send('update', state);
  }, (after) => new Promise((answer) => {
    restarting = { after, answer };
    window.close();
  }));
  const appMenu = createAppMenu(runningAppImage(), join(__dirname, 'icon.png'));
  // Entrée d'un autre outil, ou dossier illisible : rien à suivre, et la commande le dira.
  void appMenu.refresh().catch(() => {});
  const showMenu = () => Menu.setApplicationMenu(menu(window, recents, appMenu.supported));
  const { api: own, dispose, recents } = createApi(window, app.getPath('userData'), showMenu);
  const api = { ...own, ...updates.methods, ...appMenu.methods };
  showMenu();
  ipcMain.handle('call', async (event, method: string, args: unknown[]) => {
    if (!event.senderFrame?.url.startsWith(`${ORIGIN}/`)) throw new Error('Origine refusée');
    if (method === 'setDirty') return void (dirty = Number(args[0]));
    if (method === 'readyToClose') return finishClosing(args[0] === true);
    if (method === 'initialFolder') return initialFolder();
    if (!Object.hasOwn(api, method)) throw new Error(`Méthode inconnue : ${method}`);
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
      message: `${dirty} fichier(s) non enregistré(s)`,
      detail: 'La session n’a pas pu être sauvegardée : quitter maintenant fera perdre ces modifications.',
      buttons: ['Annuler', 'Quitter sans enregistrer'],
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
