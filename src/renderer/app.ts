import { showAbout } from './about';
import '@xterm/xterm/css/xterm.css';
import * as monaco from 'monaco-editor';
import 'virtual:seti.css';
import './style.css';
import { activeFolder, addedSettings, api, basename, languageOf, named, on, shown, shownPath, trustedFolders, workspace } from './context';
import { DebugView } from './debug';
import { EditorArea } from './editor';
import { Explorer } from './explorer';
import { Annotations } from './annotations';
import { CoverageMarks } from './coverage';
import { GitView } from './git';
import { GoGenerator } from './go-generate';
import { HttpClient } from './http';
import { Keymaps } from './keymap';
import { LanguageClients } from './lsp';
import { LoadView } from './load';
import { pour, RainBackground, unlocked, wakeUp } from './matrix';
import { Panel } from './panel';
import { Ports } from './ports';
import { RemoteAccess } from './remote';
import { SearchView } from './search';
import { SessionKeeper } from './session';
import { TestLenses } from './test-lens';
import { TestsView } from './tests';
import { type Keymap, keymapOf, KEYMAPS } from '../shared/keymap';
import { BUILTIN, SECRET_THEME } from '../shared/themes';
import { remoteUri } from '../shared/remote';
import type { Folder, RecentTarget, Task } from '../shared/types';
import { applyTheme as setTheme, currentTheme, onSystemTheme } from './theme';
import { ToolsView } from './tools';
import { Updates } from './updates';
import { Zoom } from './zoom';
import { ask, attempt, cleanError, h, icon, pick, resizable, toast } from './ui';

const editors = new EditorArea();
const lsp = new LanguageClients(editors);
const explorer = new Explorer();
const search = new SearchView(editors);
const git = new GitView(editors);
const annotations = new Annotations(editors);
const coverage = new CoverageMarks(editors);
const debug = new DebugView(editors);
const tests = new TestsView();
const testLenses = new TestLenses(editors, tests);
const goGenerator = new GoGenerator(editors);
const http = new HttpClient(editors);
const tools = new ToolsView();
const panel = new Panel();
const session = new SessionKeeper(editors);
const remote = new RemoteAccess();
const keymaps = new Keymaps(editors, (id) => runCommand(id));

// ---- disposition ----
const views = {
  explorer: { title: 'Explorateur', icon: 'files', view: explorer },
  search: { title: 'Recherche (Ctrl+Maj+F)', icon: 'search', view: search },
  git: { title: 'Git', icon: 'source-control', view: git },
  debug: { title: 'Débogage', icon: 'debug-alt', view: debug },
  tests: { title: 'Tests', icon: 'beaker', view: tests },
  tools: { title: 'Outils de langage', icon: 'tools', view: tools },
};
type ViewId = keyof typeof views;
let activeView: ViewId = 'explorer';

const activity = h('nav', { class: 'activity', ariaLabel: 'Vues' });
const sidebar = h('aside', { class: 'sidebar' }, ...Object.values(views).map((v) => v.view.element));
const ports = new Ports();
const load = new LoadView();
const updates = new Updates();
load.onToggle = () => runCommand('view.load');
sidebar.append(load.handle, load.element);
const status = {
  remote: h('button', { class: 'remote', title: 'Dossier ouvert sur un serveur, par SSH', onclick: () => runCommand('folder.openRemote') }),
  branch: h('button', { onclick: () => void git.switchBranch() }),
  problems: h('button', { title: 'Problèmes', onclick: () => panel.show('problems') }),
  ports: ports.button,
  debug: h('span', {}),
  spacer: h('span', { class: 'spacer' }),
  update: updates.button,
  load: load.button,
  zoom: h('span', { class: 'zooms' }),
  keymap: h('button', { title: 'Raccourcis de l’éditeur', onclick: () => runCommand('keymap.pick') }),
  cursor: h('span', {}),
  language: h('button', { title: 'Langage du fichier : cliquer pour en choisir un autre', onclick: () => runCommand('editor.language') }),
  servers: h('button', { title: 'Journal des serveurs de langage', onclick: () => (panel.setOutput(lsp.log || 'Journal vide.'), panel.show('output')) }),
};
const welcome = h('div', { class: 'welcome' });
const sideHandle = h('div', { class: 'handle vertical', role: 'separator' });
const panelHandle = h('div', { class: 'handle horizontal', role: 'separator' });
const center = h('div', { class: 'center' }, editors.element, panelHandle, panel.element);
const workbench = h('div', { class: 'workbench', hidden: true }, activity, sidebar, sideHandle, center);
document.getElementById('app')!.append(remote.banner, welcome, workbench, h('footer', { class: 'status' }, ...Object.values(status)));

function showView(id: ViewId): void {
  activeView = id;
  sidebar.hidden = false;
  for (const [k, v] of Object.entries(views)) v.view.element.hidden = k !== id;
  activity.replaceChildren(...(Object.entries(views) as [ViewId, (typeof views)[ViewId]][]).map(([k, v]) =>
    h('button', { class: k === id ? 'active' : '', title: v.title, ariaLabel: v.title, onclick: () => (k === activeView && !sidebar.hidden ? void (sidebar.hidden = true) : showView(k)) }, icon(v.icon))));
  if (id === 'git') void git.refresh();
  if (id === 'tools') void tools.refresh();
  if (id === 'tests') void tests.discover();
}

resizable(sideHandle, (e) => (sidebar.style.width = `${Math.max(180, Math.min(innerWidth * 0.6, e.clientX - activity.offsetWidth))}px`));
resizable(panelHandle, (e) => (panel.element.style.height = `${Math.max(80, Math.min(innerHeight * 0.8, innerHeight - 24 - e.clientY))}px`));

// ---- taille du texte par zone ----
const UI_SIZE = 13;
const scale = (name: string) => (size: number) => document.documentElement.style.setProperty(name, String(size / UI_SIZE));
const zoom = new Zoom([
  { label: 'Éditeur', key: 'zoom', element: editors.element, min: 6, max: 60, normal: () => workspace.settings.fontSize, apply: (size) => editors.setFontSize(size) },
  { label: 'Barre latérale', key: 'zoom-sidebar', element: sidebar, min: 8, max: 32, normal: () => UI_SIZE, apply: scale('--zoom-sidebar') },
  { label: 'Panneau inférieur', key: 'zoom-panel', element: panel.element, min: 8, max: 32, normal: () => UI_SIZE, apply: (size) => (scale('--zoom-panel')(size), panel.setFontSize(size)) },
]);
const ZOOM_ICONS: Record<string, string> = { zoom: 'zoom-in', 'zoom-sidebar': 'layout-sidebar-left', 'zoom-panel': 'layout-panel' };
zoom.onChange = (zoomed) => status.zoom.replaceChildren(...zoomed.map(({ area, size }) =>
  h('button', { title: `${area.label} : rétablir la taille normale`, onclick: () => zoom.change(0, area) }, icon(ZOOM_ICONS[area.key]), `${size} px`)));

// ---- thème et réglages ----
const rain = new RainBackground(center);
const matrixShown = () => document.documentElement.classList.contains('matrix');
function applyTheme(id?: string): void {
  setTheme(id);
  panel.applyTheme();
  rain.set(matrixShown() && workspace.settings.matrixRain);
}
onSystemTheme(() => applyTheme());
applyTheme();

async function loadSettings(): Promise<void> {
  const settings = await attempt(() => api.settings());
  if (!settings) return;
  // Un fichier de réglages illisible ne gêne que son projet.
  const added = await Promise.all(workspace.folders.slice(1).filter((f) => !f.missing).map(async ({ root }) => [root, await api.settings(root).catch((e) => void toast(named(root, cleanError(e)), 'error'))] as const));
  workspace.settings = settings;
  addedSettings.clear();
  for (const [root, own] of added) if (own) addedSettings.set(root, own);
  applyTheme();
  editors.applySettings();
  explorer.setRabbit(matrixShown() ? () => void pour() : undefined);
  const keymap = keymapOf(settings.keymap);
  keymaps.set(keymap);
  status.keymap.textContent = keymap === 'default' ? '' : KEYMAPS[keymap].label;
  zoom.refresh();
  debug.applySettings();
  tests.refresh();
}

// ---- liaisons ----
shown.path = () => editors.focused.active?.path;
explorer.onTerminal = (root) => void attempt(() => panel.newTerminal(undefined, root));
explorer.onOpenAside = (path) => void attempt(() => editors.openAside(path));
explorer.onOpen = (path) => void attempt(() => editors.open(path));
explorer.onNew = (folder) => editors.newFile(folder);
editors.suggestFolder = () => explorer.folder;
explorer.onRenamed = (from, to) => void attempt(() => editors.renamed(from, to));
explorer.onAddFolder = () => runCommand('folder.add');
explorer.onRemoveFolder = (root) => void attempt(() => removeFolder(root));
explorer.onCompare = (path) => void git.openChange(path, 1);
explorer.onHistory = (path) => (showView('git'), void git.showHistory(path));
search.onOpen = (path, hit) => void attempt(() => editors.open(path, { line: hit.line, column: hit.column }));
editors.onActive = (path) => {
  void explorer.reveal(path);
  updateCursor();
  showBranch();
  lsp.publishState();
  if (path) void api.fileShown(path);
};
editors.onSaved = (path) => {
  lsp.saved(path);
  void git.refresh([path]);
  if (path.endsWith('/settings.json') && /\.?triskell\/settings\.json$/.test(path)) void loadSettings().then(() => attempt(() => lsp.restart()));
};
editors.onReveal = () => runCommand('view.reveal');
editors.formatter = async (model) => {
  await editors.showing(model)?.getAction('editor.action.formatDocument')?.run();
};
lsp.onMarkers = () => panel.refreshProblems();
panel.closedProblems = () => lsp.closedProblems();
lsp.onState = (states) => {
  const icons = { ready: 'pass', starting: 'loading', busy: 'loading', stopped: 'error' };
  const words = { ready: 'prêt', starting: 'démarrage…', busy: 'en cours…', stopped: 'arrêté' };
  status.servers.replaceChildren(...states.map((s) => h('span', { class: `server ${s.state}`, title: `${s.id} : ${words[s.state]}${s.detail ? ` (${s.detail})` : ''}` }, icon(icons[s.state], icons[s.state] === 'loading' ? 'codicon-modifier-spin' : ''), s.id)));
};
panel.onOpenProblem = (path, line, column) => void attempt(() => editors.open(path, { line, column }));
panel.onOpenLink = (paths, { line, column }) => void attempt(async () => {
  const path = paths.length > 1 ? await pick('Plusieurs fichiers portent ce nom', paths.map((p) => ({ label: basename(p), detail: shownPath(p), value: p }))) : paths[0];
  if (path) await editors.open(path, { line, column });
});
panel.onBeforeTask = () => editors.saveAll(true);
/** Dernier téléchargement des modules Go ; à la fin, les serveurs relisent le projet. */
let goDownload = '';
panel.onTaskEnd = (task) => task.command === goDownload && lsp.filesChanged([`${task.folder}/go.mod`]);
async function downloadGo(at = activeFolder().root): Promise<void> {
  const task = await api.goDownload(at);
  goDownload = task.command;
  await panel.runTask(task);
}
lsp.onGoModulesMissing = (root) => toast(named(root, 'Des dépendances Go de ce projet ne sont pas téléchargées : erreurs et complétion sont incomplètes.'), 'error', { label: 'Télécharger', run: () => void attempt(() => downloadGo(root)) });
panel.onEvaluate = (e) => void debug.evaluate(e);
panel.onProblems = (errors, warnings) => status.problems.replaceChildren(icon('error'), String(errors), icon('warning'), String(warnings));
debug.onOutput = (text, category) => panel.log(text, category);
debug.onState = (state) => {
  document.body.classList.toggle('debugging', !!state);
  status.debug.textContent = state ? 'Débogage en cours' : '';
  if (state === 'starting') {
    showView('debug');
    panel.show('console');
  }
};
annotations.onOpenChange = (path, line) => void git.openChange(path, line);
annotations.onHistory = (path) => (showView('git'), void git.showHistory(path));
annotations.onCommit = (commit, path, line) => (showView('git'), void git.showCommit(commit, path, line));
git.onStatus = (changed) => {
  annotations.update(git.repositories, changed);
  explorer.setGit(git.repositories.map((r) => r.status));
  showBranch();
};
/** Branche du fichier affiché. */
function showBranch(): void {
  const { name, status: s } = git.shown ?? {};
  status.branch.replaceChildren(...(s?.repo ? [icon('git-branch'), `${name ? `${name} : ` : ''}${s.branch}${s.files.length ? '*' : ''}${s.ahead ? ` ↑${s.ahead}` : ''}${s.behind ? ` ↓${s.behind}` : ''}`] : []));
}
tests.onOutput = (text) => (panel.setOutput(text), panel.show('output'));
tests.onCommand = (task) => panel.runTests(task);
tests.onSettings = loadSettings;
tests.onStopCommand = () => panel.stopTests();
panel.onRerunTests = tests.rerun;
debug.onCommand = (task, watch) => panel.runTests(task, watch);
debug.onStopCommand = () => panel.stopTests();
tests.onBeforeRun = () => editors.saveAll(true);
tests.onCoverage = (report) => coverage.set(report);
tests.onOpenFile = (path, line) => void attempt(() => editors.open(path, { line }));
tests.onDebug = (item) => {
  tests.again = () => tests.onDebug(item);
  void debug.debugTest(item);
};
tests.onOpen = (item) => void attempt(async () => {
  if (item.language !== 'go') return openTest(item.target, item.name.split('::').pop()!.replace(/\[.*/, ''), 'def ');
  const files = (await api.listDir(item.target)).filter((e) => e.name.endsWith('_test.go'));
  for (const f of files) if (!item.name || (await api.readFile(f.path)).text.includes(`func ${item.name}(`)) return openTest(f.path, item.name, 'func ');
});
async function openTest(path: string, name: string, keyword: string): Promise<void> {
  const text = (await api.readFile(path)).text.split('\n');
  const line = name ? text.findIndex((l) => l.includes(`${keyword}${name}(`)) + 1 : 1;
  await editors.open(path, { line: line || 1 });
}
remote.onReconnect = () => runCommand('folder.reconnect');
panel.docker.onPort = (target) => ports.reach(target);
editors.onOpenUrl = panel.onOpenUrl = (url) => void attempt(() => ports.openLink(url));
remote.onLost = () => lsp.abandon();
tools.onInstalling = () => (panel.setOutput(''), panel.show('output'));
tools.onInstalled = () => void attempt(() => lsp.restart());
on('install-log', (text) => panel.setOutput(text, true));
on('fs-changed', (paths) => {
  // Réglages modifiés hors de l'IDE, par exemple par « git pull ».
  if (workspace.folders.some((f) => paths.includes(`${f.root}/.triskell/settings.json`))) void loadSettings();
  void explorer.changed(paths);
  void editors.externalChange(paths);
  void git.refresh(paths);
  lsp.filesChanged(paths);
});

function updateCursor(): void {
  const shown = !!editors.focused.active?.doc;
  const p = shown && editors.editor.getPosition();
  status.cursor.textContent = p ? `Ligne ${p.lineNumber}, colonne ${p.column}` : '';
  const language = shown && editors.editor.getModel()?.getLanguageId();
  status.language.textContent = language ? languageName(language) : '';
}
monaco.editor.onDidChangeModelLanguage(updateCursor);
function languageName(id: string): string {
  return id === 'plaintext' ? 'Texte brut' : (monaco.languages.getLanguages().find((l) => l.id === id && l.aliases?.length)?.aliases![0] ?? id);
}
/** Langage du fichier affiché : ceux que Triskell sait lancer d'abord, puis les autres. */
async function pickLanguage(): Promise<void> {
  const { language } = editors;
  if (!language) return toast('Ouvrez d’abord un fichier');
  const first = ['go', 'python', 'perl', 'plaintext'];
  // Les variantes d'un même langage, au nom composé, n'aideraient personne.
  const others = [...new Set(monaco.languages.getLanguages().map((l) => l.id))].filter((id) => !first.includes(id) && !id.includes('.'));
  const items = [...first, ...others.sort((a, b) => languageName(a).localeCompare(languageName(b)))].map((value) => ({ value, label: languageName(value), search: value }));
  const id = await pick('Langage du fichier', [{ value: 'auto', label: 'Détection automatique', detail: languageName(language.detected), search: 'auto' }, ...items], { selected: language.chosen ?? 'auto' });
  if (id) editors.setLanguage(id === 'auto' ? undefined : id);
}
editors.onCursor = updateCursor;

// ---- dossier ----
async function openFolder(path?: string | null): Promise<void> {
  const target = path ?? (await attempt(() => api.pickFolder()));
  if (!target) return;
  // Le texte non enregistré est gardé avec la session ; on ne demande que si c'est impossible.
  if (!(await session.save()) && editors.dirtyCount) {
    const choice = await api.confirm(`${editors.dirtyCount} fichier(s) non enregistré(s)`, 'Changer de dossier fermera tous les onglets.', ['Tout enregistrer', 'Annuler']);
    if (choice !== 0) return;
    await editors.saveAll();
    if (editors.dirtyCount) return;
  }
  await attempt(async () => {
    await debug.stop();
    const opened = await api.openFolder(target);
    session.pause();
    lsp.stop();
    editors.closeAll();
    panel.closeTerminals();
    panel.database.reset();
    panel.docker.reset();
    lastTask = '';
    tests.reset();
    git.reset();
    search.reset();
    annotations.update([]);
    status.branch.replaceChildren();
    Object.assign(workspace, opened);
    remote.opened();
    status.remote.replaceChildren(...(opened.remote ? [icon('remote'), `SSH : ${opened.remote}`] : []));
    void ports.refresh();
    await loadSettings();
    welcome.hidden = true;
    workbench.hidden = false;
    showView('explorer');
    await explorer.reset();
    await session.restore();
    void git.foldersChanged();
    await lsp.restart();
  });
}

/** Ajoute un dossier à côté de celui qui est ouvert, sans rien fermer. */
async function addFolder(): Promise<void> {
  const path = await (workspace.remote ? remote.chooseOn(workspace.remote) : api.pickFolder('Ajouter un dossier à l’espace de travail'));
  if (!path) return;
  const before = new Set(workspace.folders.map((f) => f.root));
  await useFolders(await api.addFolder(path));
  const added = workspace.folders.find((f) => !before.has(f.root));
  showView('explorer');
  if (added) await explorer.expand(added.root);
}
async function removeFolder(root: string): Promise<void> {
  if (await editors.closeFolder(root)) await useFolders(await api.removeFolder(root));
}
async function useFolders(folders: Folder[]): Promise<void> {
  workspace.folders = folders;
  await loadSettings();
  tests.foldersChanged();
  editors.foldersChanged();
  lsp.foldersChanged();
  void git.foldersChanged().then(() => annotations.update(git.repositories));
  await explorer.refresh();
}

/** Un fichier récent s'ouvre dans son dossier, qui peut être un autre que celui affiché. */
async function openRecent({ folder, file }: RecentTarget): Promise<void> {
  const current = () => (workspace.remote ? remoteUri(workspace.remote, workspace.root) : workspace.root);
  if (current() !== folder) await openFolder(folder);
  if (file && current() === folder) await attempt(() => editors.open(file));
}

async function renderWelcome(): Promise<void> {
  const recent = (await attempt(() => api.recent())) ?? [];
  welcome.replaceChildren(
    h('div', {},
      h('h1', {}, 'Triskell'),
      h('p', {}, 'Go, Python et Perl dans un même atelier.'),
      h('div', { class: 'actions' },
        h('button', { class: 'primary', onclick: () => void openFolder() }, 'Ouvrir un dossier'),
        h('button', { onclick: () => runCommand('folder.openRemote') }, 'Ouvrir un dossier distant (SSH)')),
      recent.length > 0 && h('h2', {}, 'Récents'),
      ...recent.map((r) => h('button', { class: 'recent', onclick: () => void openFolder(r) }, h('span', {}, basename(r)), h('small', {}, r)))),
  );
}

// ---- commandes ----
/** L'AppImage seule n'est pas déjà dans le menu des applications. */
let isAppImage = false;
void attempt(async () => (isAppImage = await api.appMenuSupported()));
const commands: Record<string, { label: string; keys?: string; hidden?: () => boolean; run: () => unknown }> = {
  'folder.open': { label: 'Ouvrir un dossier…', keys: 'ctrl+o', run: () => openFolder() },
  'folder.openRemote': { label: 'Ouvrir un dossier distant (SSH)…', keys: 'ctrl+shift+r', run: async () => {
    const folder = await remote.choose();
    if (folder) await openFolder(folder);
  } },
  'folder.add': { label: 'Ajouter un dossier à l’espace de travail…', run: addFolder },
  'go.download': { label: 'Go : télécharger les dépendances', run: () => downloadGo() },
  'folder.reconnect': { label: 'Rétablir la connexion SSH', run: () => workspace.remote && openFolder(remoteUri(workspace.remote, workspace.root)) },
  'folder.ports': { label: 'Rediriger un port du serveur (SSH)…', run: () => ports.show() },
  'file.new': { label: 'Nouveau fichier', keys: 'ctrl+n', run: () => editors.newFile() },
  'file.save': { label: 'Enregistrer', keys: 'ctrl+s', run: () => editors.save() },
  'file.saveAll': { label: 'Tout enregistrer', keys: 'ctrl+shift+s', run: () => editors.saveAll() },
  'file.close': { label: 'Fermer l’onglet', keys: 'ctrl+w', run: () => editors.requestClose() },
  'go.file': { label: 'Aller au fichier…', keys: 'ctrl+p', run: goToFile },
  'go.command': { label: 'Toutes les commandes…', keys: 'ctrl+shift+p', run: palette },
  'go.projectSymbol': { label: 'Aller au symbole du projet…', keys: 'ctrl+t', run: goToSymbol },
  'go.symbol': { label: 'Aller au symbole du fichier…', keys: 'ctrl+shift+o', run: () => editors.action('editor.action.quickOutline') },
  'view.search': { label: 'Rechercher dans le projet', keys: 'ctrl+shift+f', run: () => openSearch(false) },
  'view.replace': { label: 'Remplacer dans le projet', keys: 'ctrl+shift+h', run: () => openSearch(true) },
  'view.reveal': { label: 'Afficher le fichier actif dans l’explorateur', run: revealFile },
  'view.git': { label: 'Afficher Git', run: () => showView('git') },
  'git.history': { label: 'Historique Git du fichier actif', run: () => {
    if (!editors.path) return;
    showView('git');
    return git.showHistory(editors.path);
  } },
  'git.versions': { label: 'Git : comparer le fichier avec sa version précédente', run: () => annotations.compareVersions() },
  'git.search': { label: 'Git : chercher dans l’historique', run: () => (showView('git'), git.search()) },
  'git.compare': { label: 'Git : comparer deux branches ou commits…', run: () => (showView('git'), git.compare()) },
  'git.nextChange': { label: 'Git : modification ou conflit suivant', keys: 'alt+f5', run: () => editors.goToConflict(1) || annotations.goToChange(1) },
  'git.previousChange': { label: 'Git : modification ou conflit précédent', keys: 'shift+alt+f5', run: () => editors.goToConflict(-1) || annotations.goToChange(-1) },
  'git.lineCommit': { label: 'Git : voir le commit de la ligne', run: () => annotations.openCommit() },
  'git.blameColumn': { label: 'Git : afficher ou masquer l’auteur de chaque ligne (blame)', run: () => annotations.toggleColumn() },
  'git.blameInline': { label: 'Git : afficher ou masquer l’auteur de la ligne courante', run: () => annotations.toggleInline() },
  'git.branch': { label: 'Changer de branche Git…', run: () => git.switchBranch() },
  'git.fetch': { label: 'Git : vérifier les nouveautés distantes', run: () => git.fetch() },
  'git.pull': { label: 'Git : récupérer (pull)', run: () => git.pull() },
  'git.push': { label: 'Git : envoyer (push)', run: () => git.push() },
  'git.stash': { label: 'Git : remiser les modifications', run: () => git.stash() },
  'editor.split': { label: 'Partager l’éditeur en deux', keys: 'ctrl+\\', run: () => editors.split() },
  'editor.left': { label: 'Aller à l’éditeur de gauche', keys: 'ctrl+1', run: () => editors.focusSide(0) },
  'editor.right': { label: 'Aller à l’éditeur de droite', keys: 'ctrl+2', run: () => editors.focusSide(1) },
  'editor.moveAside': { label: 'Déplacer l’onglet de l’autre côté', run: () => editors.focused.active && editors.moveAside(editors.focused.active, editors.focused) },
  'editor.single': { label: 'Refermer l’autre côté de l’éditeur', run: () => editors.closeSide(editors.groups.find((g) => g !== editors.focused)) },
  'editor.nextTab': { label: 'Onglet suivant', run: () => editors.stepTab(1) },
  'editor.previousTab': { label: 'Onglet précédent', run: () => editors.stepTab(-1) },
  'markdown.preview': { label: 'Markdown : afficher ou fermer l’aperçu', keys: 'ctrl+shift+m', run: () => editors.togglePreview() },
  'view.panel': { label: 'Panneau inférieur', keys: 'ctrl+j', run: () => panel.toggle() },
  'zoom.in': { label: 'Agrandir le texte de la zone active', keys: 'ctrl+=', run: () => zoom.change(1) },
  'zoom.out': { label: 'Réduire le texte de la zone active', keys: 'ctrl+-', run: () => zoom.change(-1) },
  'zoom.reset': { label: 'Rétablir la taille du texte de la zone active', keys: 'ctrl+0', run: () => zoom.change(0) },
  'editor.format': { label: 'Mettre en forme', keys: 'ctrl+shift+i', run: () => editors.action('editor.action.formatDocument') },
  'editor.imports': { label: 'Organiser les imports', keys: 'shift+alt+o', run: () => editors.action('editor.action.organizeImports') },
  'editor.rename': { label: 'Renommer le symbole', run: () => editors.action('editor.action.rename') },
  'editor.definition': { label: 'Aller à la définition', run: () => editors.action('editor.action.revealDefinition') },
  'editor.references': { label: 'Trouver les références', run: () => editors.action('editor.action.goToReferences') },
  'generate.test': { label: 'Go : générer un test de la fonction', run: () => goGenerator.test() },
  'generate.implement': { label: 'Go : implémenter une interface…', run: () => goGenerator.implement() },
  'run.file': { label: 'Exécuter le fichier', keys: 'ctrl+f5', run: runFile },
  'http.send': { label: 'HTTP : envoyer la requête sous le curseur, ou les appels .hurl jusqu’à elle (Ctrl+Entrée)', run: () => http.sendAtCursor() },
  'task.run': { label: 'Lancer une tâche du projet (make, linter, script)…', keys: 'ctrl+shift+b', run: runTask },
  'debug.start': { label: 'Déboguer / continuer', keys: 'f5', run: () => debug.startOrContinue() },
  'debug.stop': { label: 'Arrêter le débogage', keys: 'shift+f5', run: () => debug.stop() },
  'debug.toggle': { label: 'Ajouter ou retirer un point d’arrêt', keys: 'f9', run: () => editors.toggleBreakpoint() },
  'debug.next': { label: 'Pas à pas principal', keys: 'f10', run: () => debug.step('next') },
  'debug.stepIn': { label: 'Entrer dans la fonction', keys: 'f11', run: () => debug.step('stepIn') },
  'debug.stepOut': { label: 'Sortir de la fonction', keys: 'shift+f11', run: () => debug.step('stepOut') },
  'view.database': { label: 'Base de données (SQL)', run: () => panel.show('database') },
  'view.docker': { label: 'Conteneurs Docker', run: () => panel.show('docker') },
  'view.load': { label: 'Charge de Triskell (processeur et mémoire)', run: toggleLoad },
  'view.journal': { label: 'Journal des erreurs', run: () => panel.show('journal') },
  'test.configure': { label: 'Configurer les commandes de test…', run: () => tests.configure() },
  'test.all': { label: 'Lancer tous les tests', run: () => (showView('tests'), tests.runAll()) },
  'test.failed': { label: 'Relancer les tests en échec', keys: 'ctrl+shift+f10', run: () => (showView('tests'), tests.runFailed()) },
  'test.cursor': { label: 'Lancer le test sous le curseur', keys: 'ctrl+f10', run: () => testLenses.runAtCursor() },
  'test.coverage': { label: 'Lancer tous les tests avec la couverture', run: () => (showView('tests'), tests.runAll(true)) },
  'test.hideCoverage': { label: 'Masquer la couverture', run: () => tests.showCoverage() },
  'terminal.new': { label: 'Nouveau terminal', keys: 'ctrl+shift+t', run: () => panel.newTerminal() },
  'lsp.restart': { label: 'Redémarrer les serveurs de langage', run: () => lsp.restart() },
  'settings.user': { label: 'Réglages globaux (tous les projets)', keys: 'ctrl+,', run: async () => editors.open(await api.settingsFile('user')) },
  'settings.workspace': { label: 'Réglages du projet', run: async () => editors.open(await api.settingsFile('workspace', activeFolder().root)) },
  'editor.language': { label: 'Choisir le langage du fichier…', run: pickLanguage },
  'theme.pick': { label: 'Choisir un thème de couleurs…', run: pickTheme },
  'keymap.pick': { label: 'Raccourcis clavier : par défaut, Neovim ou Emacs…', run: pickKeymap },
  'theme.create': { label: 'Personnaliser le thème de couleurs…', run: createTheme },
  matrix: { label: '', hidden: () => true, run: () => wakeUp(() => chooseTheme(SECRET_THEME)) },
  'matrix.rain': { label: 'Pluie de code derrière l’éditeur : activer ou couper', hidden: () => !matrixShown(), run: toggleRain },
  'update.check': { label: 'Rechercher une mise à jour de Triskell…', run: () => updates.check() },
  'about.show': { label: 'À propos de Triskell', run: showAbout },
  'appMenu.add': { label: 'Ajouter Triskell au menu des applications', hidden: () => !isAppImage, run: async () => {
    await api.appMenuAdd();
    toast('Triskell est dans le menu des applications. Relancez-le de là pour voir son icône dans le dock.');
  } },
  'appMenu.remove': { label: 'Retirer Triskell du menu des applications', hidden: () => !isAppImage, run: async () => {
    toast((await api.appMenuRemove()) ? 'Triskell n’est plus dans le menu des applications.' : 'Triskell n’était pas dans le menu des applications.');
  } },
  'tools.show': { label: 'Outils de langage', run: () => showView('tools') },
};
// « + » demande Maj sur la rangée du haut, pas sur le pavé numérique ; en AZERTY, les chiffres se tapent avec Maj et « \ » avec AltGr.
const ALIASES = { 'ctrl++': 'zoom.in', 'ctrl+shift++': 'zoom.in', 'ctrl+à': 'zoom.reset', 'ctrl+shift+0': 'zoom.reset', 'ctrl+*': 'editor.split', 'ctrl+&': 'editor.left', 'ctrl+é': 'editor.right' };
const NEEDS_NO_FOLDER = new Set(['folder.open', 'folder.openRemote', 'view.panel', 'theme.pick', 'keymap.pick', 'update.check', 'about.show', 'appMenu.add', 'appMenu.remove']);

function runCommand(id: string): void {
  if (!workspace.root && !NEEDS_NO_FOLDER.has(id)) return;
  void attempt(async () => void (await commands[id]?.run()));
}

async function revealFile(): Promise<void> {
  const { path } = editors;
  if (!path) return toast('Aucun fichier enregistré à montrer dans l’explorateur.');
  // La barre latérale d'abord : une ligne masquée ne se fait pas défiler.
  showView('explorer');
  if (!(await explorer.show(path))) toast(`${basename(path)} n’est pas dans les dossiers ouverts.`);
}

function openSearch(replace: boolean): void {
  const e = editors.editor;
  const selection = e.getSelection();
  showView('search');
  search.focus(selection && selection.startLineNumber === selection.endLineNumber ? e.getModel()?.getValueInRange(selection) : undefined, replace);
}

async function pickTheme(): Promise<void> {
  const own = workspace.settings.themes;
  const id = await pick('Thème de couleurs (flèches pour l’aperçu)', [
    { value: 'auto', label: 'Automatique', detail: 'clair ou sombre, comme le système' },
    ...Object.entries(own).map(([value, t]) => ({ value, label: t.label || value, detail: 'personnalisé' })),
    ...Object.entries(BUILTIN).filter(([k]) => !Object.hasOwn(own, k) && (k !== SECRET_THEME || unlocked() || workspace.settings.theme === k)).map(([value, t]) => ({ value, label: t.label, detail: t.base === 'light' ? 'clair' : 'sombre' })),
  ], { selected: workspace.settings.theme, onActive: applyTheme });
  if (id) await chooseTheme(id);
  else await loadSettings();
}

async function chooseTheme(id: string): Promise<void> {
  await attempt(() => api.chooseTheme(id));
  await loadSettings();
  if (workspace.settings.theme !== id) toast('Les réglages de ce projet imposent un autre thème.');
}

/** La charge est en bas de la barre latérale, sous la vue choisie. */
function toggleLoad(): void {
  const shown = load.visible && !sidebar.hidden;
  if (!shown && sidebar.hidden) showView(activeView);
  load.show(!shown);
}

async function toggleRain(): Promise<void> {
  const on = !workspace.settings.matrixRain;
  await api.setMatrixRain(on);
  await loadSettings();
  if (workspace.settings.matrixRain !== on) toast('Les réglages de ce projet imposent ce choix.');
}

async function pickKeymap(): Promise<void> {
  const id = await pick('Raccourcis de l’éditeur', Object.entries(KEYMAPS).map(([value, k]) => ({ value, ...k })), { selected: keymapOf(workspace.settings.keymap) });
  if (!id) return;
  await api.chooseKeymap(id as Keymap);
  await loadSettings();
  if (editors.focused.active?.doc) editors.editor.focus();
  if (workspace.settings.keymap !== id) toast('Les réglages de ce projet imposent d’autres raccourcis.');
}

/** Copie toutes les couleurs du thème affiché dans les réglages, prêtes à être modifiées. */
async function createTheme(): Promise<void> {
  const label = (await ask('Nom du nouveau thème'))?.trim();
  if (!label) return;
  const id = label.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'theme';
  if (Object.hasOwn(BUILTIN, id) || id === 'auto') return toast(`« ${label} » est le nom d’un thème intégré`, 'error');
  const { colors, syntax } = currentTheme().theme;
  await api.createTheme(id, { label, colors, syntax });
  await loadSettings();
  await editors.open(await api.settingsFile('user'));
  toast('Modifiez les couleurs puis enregistrez : le thème s’applique aussitôt.');
}

async function goToFile(): Promise<void> {
  const files = api.allFiles().then((all) => all.map((f) => ({ label: basename(f), detail: shownPath(f), value: f })));
  const path = await pick('Nom du fichier', files);
  if (path) await editors.open(path);
}

async function goToSymbol(): Promise<void> {
  const active = editors.path;
  let found: { path: string; line: number; column: number }[] = [];
  const items = api.symbols(editors.unsaved()).then((files) => {
    // Sans saisie, la liste commence par le fichier affiché.
    files.sort((a, b) => Number(b.path === active) - Number(a.path === active));
    const all = files.flatMap(({ path, symbols }) => symbols.map((s) => ({ ...s, path })));
    found = all;
    return all.map((s, i) => ({
      label: s.name,
      detail: `${s.container ? `${s.container} · ` : ''}${shownPath(s.path)}:${s.line}`,
      // « Calc.add » comme « Calc::add » trouvent une fonction Perl.
      search: s.container ? `${s.container}.${s.name}${languageOf(s.path) === 'perl' ? ` ${s.container}::${s.name}` : ''}` : s.name,
      icon: `symbol-${s.kind === 'struct' ? 'structure' : s.kind}`,
      value: String(i),
    }));
  });
  const choice = await pick('Nom d’une fonction, d’un type, d’une constante…', items);
  if (choice === null) return;
  const { path, line, column } = found[Number(choice)];
  await editors.open(path, { line, column });
}

async function palette(): Promise<void> {
  const id = await pick('Commande', Object.entries(commands).filter(([, c]) => !c.hidden?.()).map(([value, c]) => ({ value, label: c.label, detail: c.keys?.replace('shift', 'maj') })), { secret: 'matrix' });
  if (id) runCommand(id);
}

let lastTask = '';
const TASK_ICONS = { settings: 'settings-gear', make: 'tools', npm: 'package', script: 'terminal-bash', check: 'checklist', test: 'beaker' };
const CONFIGURE = 'configurer';
const CONFIGURE_ALL = 'configurer partout';
async function runTask(): Promise<void> {
  let tasks: Task[] = [];
  const key = (t: Task) => `${t.source} ${t.name} ${t.folder}`;
  const read = async () => {
    const folders = trustedFolders();
    if (folders.length < 2) return api.tasks(folders[0]?.root);
    // Celles du projet affiché d'abord ; des réglages illisibles n'empêchent pas de lancer les autres.
    const active = activeFolder().root;
    folders.sort((a, b) => Number(b.root === active) - Number(a.root === active));
    return (await Promise.all(folders.map(({ root }) => api.tasks(root).catch((e): Task[] => (toast(named(root, cleanError(e)), 'error'), []))))).flat();
  };
  const items = read().then((list) => {
    // La dernière lancée en tête : Entrée suffit pour la relancer.
    tasks = list.sort((a, b) => Number(key(b) === lastTask) - Number(key(a) === lastTask));
    return [
      ...tasks.map((t, i) => ({ label: t.name, detail: [workspace.folders.length > 1 && t.folder && named(t.folder, '').replace(/ : $/, ''), t.description || (t.command === t.name ? '' : t.command)].filter(Boolean).join(' · '), icon: TASK_ICONS[t.source], value: String(i) })),
      { label: 'Ajouter ou modifier des tâches…', detail: 'réglages du projet, « tasks »', icon: 'edit', value: CONFIGURE },
      { label: 'Ajouter ou modifier des tâches pour tous les projets…', detail: 'réglages globaux, « tasks »', icon: 'edit', value: CONFIGURE_ALL },
    ];
  });
  const choice = await pick('Tâche à lancer', items);
  if (choice === null) return;
  if (choice === CONFIGURE) return runCommand('settings.workspace');
  if (choice === CONFIGURE_ALL) return runCommand('settings.user');
  const task = tasks[Number(choice)];
  lastTask = key(task);
  await panel.runTask(task);
}

async function runFile(): Promise<void> {
  const current = debug.currentConfig();
  if (!current) return;
  await editors.saveAll(true);
  await panel.runInTerminal(await api.runCommand(current.config, current.at));
}

const shortcuts = new Map([...Object.entries(commands).filter(([, c]) => c.keys).map(([id, c]) => [c.keys!, id] as const), ...Object.entries(ALIASES)]);
addEventListener('keydown', (e) => {
  if (keymaps.takes(e)) return;
  const key = `${e.ctrlKey ? 'ctrl+' : ''}${e.shiftKey ? 'shift+' : ''}${e.altKey ? 'alt+' : ''}${e.key.toLowerCase()}`;
  const id = shortcuts.get(key);
  if (!id || document.querySelector('.overlay')) return;
  // Dans le terminal, Ctrl+lettre appartient au shell (Ctrl+W, Ctrl+P…).
  if ((e.target as HTMLElement).closest?.('.term') && /^ctrl\+[a-z]$/.test(key) && key !== 'ctrl+j') return;
  e.preventDefault();
  e.stopPropagation();
  runCommand(id);
}, true);
on('menu', runCommand);
on('open-recent', (target) => void openRecent(target));
on('closing', () => void session.save().then((saved) => api.readyToClose(saved)));

// ---- démarrage ----
showView('explorer');
void (async () => {
  await loadSettings();
  await renderWelcome();
  const initial = (await api.initialFolder()) ?? (await api.lastFolder());
  if (initial) await openFolder(initial);
})();

// Accès de contrôle pour les tests de bout en bout.
Object.assign(window, { __triskell: { load, workspace, editors, lsp, debug, languageOf, runCommand, monaco } });
