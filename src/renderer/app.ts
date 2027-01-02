import { showAbout } from './about';
import '@xterm/xterm/css/xterm.css';
import * as monaco from 'monaco-editor';
import 'virtual:seti.css';
import './style.css';
import type { Encoding } from '../shared/encoding';
import { activeFolder, addedSettings, api, basename, languageOf, named, on, pytestPatterns, shown, shownPath, trustedFolders, workspace } from './context';
import { DebugView } from './debug';
import { EditorArea } from './editor';
import { Explorer } from './explorer';
import { Annotations } from './annotations';
import { CoverageMarks } from './coverage';
import { GitView } from './git';
import { GoGenerator } from './go-generate';
import { HttpClient } from './http';
import { Keymaps } from './keymap';
import { LandmarksView } from './landmarks';
import { BEYOND, LanguageClients } from './lsp';
import { LoadView } from './load';
import { pour, RainBackground, unlocked, wakeUp } from './matrix';
import { CallsView } from './calls';
import { Panel } from './panel';
import { Ports } from './ports';
import { RemoteAccess } from './remote';
import { SearchView } from './search';
import { SqlFiles } from './sql-files';
import { SessionKeeper } from './session';
import { TestLenses } from './test-lens';
import { TestsView } from './tests';
import { PYTEST_CONFIGS, PYTEST_FILES } from '../shared/pytest';
import { type Keymap, keymapOf, KEYMAPS } from '../shared/keymap';
import { BUILTIN, SECRET_THEME } from '../shared/themes';
import { remoteUri } from '../shared/remote';
import type { Folder, RecentTarget, Settings, Task } from '../shared/types';
import { applyTheme as setTheme, onSystemTheme } from './theme';
import { ThemeEditor } from './theme-editor';
import { ToolsView } from './tools';
import { Updates } from './updates';
import { Zoom } from './zoom';
import { attempt, cleanError, h, icon, pick, resizable, toast } from './ui';
import { locale, tr } from '../shared/i18n';

document.documentElement.lang = locale();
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
const sqlFiles = new SqlFiles(editors);
const tools = new ToolsView();
const landmarks = new LandmarksView(editors, lsp);
const panel = new Panel(new CallsView(lsp, (uri) => editors.ensureModel(uri)));
const session = new SessionKeeper(editors);
const remote = new RemoteAccess();
const themeEditor = new ThemeEditor();
const keymaps = new Keymaps(editors, (id) => runCommand(id));

// ---- disposition ----
const views = {
  explorer: { title: tr`Explorateur`, icon: 'files', view: explorer },
  search: { title: tr`Recherche (Ctrl+Maj+F)`, icon: 'search', view: search },
  git: { title: 'Git', icon: 'source-control', view: git },
  debug: { title: tr`Débogage`, icon: 'debug-alt', view: debug },
  tests: { title: 'Tests', icon: 'beaker', view: tests },
  landmarks: { title: tr`Repères : plan, marque-pages, TODO`, icon: 'list-tree', view: landmarks },
  tools: { title: tr`Outils de langage`, icon: 'tools', view: tools },
};
type ViewId = keyof typeof views;
let activeView: ViewId = 'explorer';

const activity = h('nav', { class: 'activity', ariaLabel: tr`Vues` });
const sidebar = h('aside', { class: 'sidebar' }, ...Object.values(views).map((v) => v.view.element));
const ports = new Ports();
const load = new LoadView();
const updates = new Updates();
load.onToggle = () => runCommand('view.load');
sidebar.append(load.handle, load.element);
const status = {
  remote: h('button', { class: 'remote', title: tr`Dossier ouvert sur un serveur, par SSH`, onclick: () => runCommand('folder.openRemote') }),
  branch: h('button', { onclick: () => void git.switchBranch() }),
  problems: h('button', { title: tr`Problèmes`, onclick: () => panel.show('problems') }),
  ports: ports.button,
  debug: h('span', {}),
  spacer: h('span', { class: 'spacer' }),
  update: updates.button,
  load: load.button,
  zoom: h('span', { class: 'zooms' }),
  keymap: h('button', { title: tr`Raccourcis de l’éditeur`, onclick: () => runCommand('keymap.pick') }),
  cursor: h('span', {}),
  encoding: h('button', { title: tr`Encodage du fichier : cliquer pour l’enregistrer dans un autre`, onclick: () => runCommand('editor.encoding') }),
  language: h('button', { title: tr`Langage du fichier : cliquer pour en choisir un autre`, onclick: () => runCommand('editor.language') }),
  servers: h('button', { title: tr`Journal des serveurs de langage`, onclick: () => (panel.setOutput(lsp.log || tr`Journal vide.`), panel.show('output')) }),
};
const welcome = h('div', { class: 'welcome' });
const sideHandle = h('div', { class: 'handle vertical', role: 'separator' });
const panelHandle = h('div', { class: 'handle horizontal', role: 'separator' });
const center = h('div', { class: 'center' }, editors.element, panelHandle, panel.element);
const workbench = h('div', { class: 'workbench', hidden: true }, activity, sidebar, sideHandle, center, themeEditor.element);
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
  if (id === 'landmarks') landmarks.refresh();
}

resizable(sideHandle, (e) => (sidebar.style.width = `${Math.max(180, Math.min(innerWidth * 0.6, e.clientX - activity.offsetWidth))}px`));
resizable(panelHandle, (e) => (panel.element.style.height = `${Math.max(80, Math.min(innerHeight * 0.8, innerHeight - 24 - e.clientY))}px`));

// ---- taille du texte par zone ----
const UI_SIZE = 13;
const scale = (name: string) => (size: number) => document.documentElement.style.setProperty(name, String(size / UI_SIZE));
const zoom = new Zoom([
  { label: tr`Éditeur`, key: 'zoom', element: editors.element, min: 6, max: 60, normal: () => workspace.settings.fontSize, apply: (size) => editors.setFontSize(size) },
  { label: tr`Barre latérale`, key: 'zoom-sidebar', element: sidebar, min: 8, max: 32, normal: () => UI_SIZE, apply: scale('--zoom-sidebar') },
  { label: tr`Panneau inférieur`, key: 'zoom-panel', element: panel.element, min: 8, max: 32, normal: () => UI_SIZE, apply: (size) => (scale('--zoom-panel')(size), panel.setFontSize(size)) },
]);
const ZOOM_ICONS: Record<string, string> = { zoom: 'zoom-in', 'zoom-sidebar': 'layout-sidebar-left', 'zoom-panel': 'layout-panel' };
zoom.onChange = (zoomed) => status.zoom.replaceChildren(...zoomed.map(({ area, size }) =>
  h('button', { title: tr`${area.label} : rétablir la taille normale`, onclick: () => zoom.change(0, area) }, icon(ZOOM_ICONS[area.key]), `${size} px`)));

// ---- thème et réglages ----
const rain = new RainBackground(center);
const matrixShown = () => document.documentElement.classList.contains('matrix');
function applyTheme(id?: string): void {
  setTheme(id);
  panel.applyTheme();
  rain.set(matrixShown() && workspace.settings.matrixRain);
}
onSystemTheme(() => applyTheme());
themeEditor.onPreview = () => applyTheme();
themeEditor.onClosed = () => editors.editor.focus();
themeEditor.onSaved = async (id) => {
  await loadSettings();
  if (workspace.settings.theme !== id) toast(tr`Les réglages de ce projet imposent un autre thème.`);
};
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
  await Promise.all([loadPytest(), followLanguage()]);
}

/** Quels fichiers Python sont des tests : la configuration de pytest de chaque projet le dit. */
async function loadPytest(): Promise<void> {
  await Promise.all(workspace.folders.filter((f) => !f.missing).map(async ({ root }) => pytestPatterns.set(root, await api.pytestPatterns(root).catch(() => PYTEST_FILES))));
  tests.refresh();
}

/** Les textes sont choisis au démarrage : une autre langue demande de redémarrer. */
let languageOffered = false;
async function followLanguage(): Promise<void> {
  const changed = !!(await attempt(() => api.languageChanged()));
  if (changed && !languageOffered) toast(tr`La langue changera au prochain démarrage de Triskell.`, 'info', { label: tr`Redémarrer`, run: () => void attempt(() => api.restart()) });
  languageOffered = changed;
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
  landmarks.focusChanged();
  updateCursor();
  showBranch();
  lsp.publishState();
  debug.languageChanged();
  if (path) void api.fileShown(path);
};
editors.onSaved = (path) => {
  lsp.saved(path);
  void git.refresh([path]);
  landmarks.changed();
  if (path.endsWith('/settings.json') && /\.?triskell\/settings\.json$/.test(path)) void loadSettings().then(() => attempt(() => lsp.restart()));
};
editors.onCalls = () => runCommand('editor.calls');
editors.onReveal = () => runCommand('view.reveal');
editors.formatter = async (model) => {
  await editors.showing(model)?.getAction('editor.action.formatDocument')?.run();
};
lsp.onMarkers = () => panel.refreshProblems();
panel.closedProblems = () => lsp.closedProblems();
let serversReady = '';
lsp.onState = (states) => {
  const now = states.filter((s) => s.state === 'ready').map((s) => s.id).join(' ');
  if (now !== serversReady) landmarks.serversChanged();
  serversReady = now;
  const icons = { ready: 'pass', starting: 'loading', busy: 'loading', stopped: 'error' };
  const words = { ready: tr`prêt`, starting: tr`démarrage…`, busy: tr`en cours…`, stopped: tr`arrêté` };
  status.servers.replaceChildren(...states.map((s) => h('button', { class: `server ${s.state}`, title: `${tr`${s.id} : ${words[s.state]}${s.detail ? ` (${s.detail})` : ''}`}\n${tr`Cliquer pour le redémarrer`}`, onclick: () => void attempt(() => pickServer(s.id)) }, icon(icons[s.state], icons[s.state] === 'loading' ? 'codicon-modifier-spin' : ''), s.id)));
};
/** Redémarre un serveur du projet affiché, ou en lance un qui attendait un fichier de son langage. */
async function pickServer(selected?: string): Promise<void> {
  const { root, trusted } = activeFolder() ?? {};
  if (!root || !trusted) return toast(tr`Ce dossier n’est pas approuvé`);
  const all = lsp.available(root).then((servers) => [
    ...servers.map((s) => ({ label: s.running ? tr`Redémarrer ${s.id}` : tr`Démarrer ${s.id}`, detail: languageName(s.language), value: s.id, icon: s.running ? 'debug-restart' : 'play' })),
    { label: tr`Tout redémarrer`, value: '', icon: 'refresh' },
  ]);
  const id = await pick(tr`Serveur de langage à redémarrer ou à démarrer`, all, { selected });
  if (id === null) return;
  await (id ? lsp.relaunch(root, id) : lsp.restart());
}
sqlFiles.onRun = (sql) => {
  panel.show('database');
  void attempt(() => panel.database.runText(sql));
};
panel.database.onOpenText = (text, language) => editors.newFile(undefined, text, language === 'csv' ? undefined : language);
panel.calls.onOpen = (path, line, column) => void attempt(() => editors.open(path, { line, column }));
panel.onOpenProblem = (path, line, column) => void attempt(() => editors.open(path, { line, column }));
panel.onOpenLink = (paths, { line, column }) => void attempt(async () => {
  const path = paths.length > 1 ? await pick(tr`Plusieurs fichiers portent ce nom`, paths.map((p) => ({ label: basename(p), detail: shownPath(p), value: p }))) : paths[0];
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
lsp.onGoModulesMissing = (root) => toast(named(root, tr`Des dépendances Go de ce projet ne sont pas téléchargées : erreurs et complétion sont incomplètes.`), 'error', { label: tr`Télécharger`, run: () => void attempt(() => downloadGo(root)) });
panel.onEvaluate = (e) => void debug.evaluate(e);
panel.onProblems = (errors, warnings) => status.problems.replaceChildren(icon('error'), String(errors), icon('warning'), String(warnings));
debug.onOutput = (text, category) => panel.log(text, category);
debug.onState = (state) => {
  document.body.classList.toggle('debugging', !!state);
  status.debug.textContent = state ? tr`Débogage en cours` : '';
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
  status.branch.replaceChildren(...(s?.repo ? [icon('git-branch'), `${name ? tr`${name} : ` : ''}${s.branch}${s.files.length ? '*' : ''}${s.ahead ? ` ↑${s.ahead}` : ''}${s.behind ? ` ↓${s.behind}` : ''}`] : []));
}
tests.onOutput = (text) => (panel.setOutput(text), panel.show('output'));
tests.onCommand = (task) => panel.runTests(task);
tests.onSettings = loadSettings;
tests.onStopCommand = () => panel.stopTests();
panel.onRerunTests = tests.rerun;
debug.onCommand = (task, watch) => panel.runTests(task, watch);
debug.onStopCommand = () => panel.stopTests();
tests.onBeforeRun = () => (panel.database.mark(), editors.saveAll(true));
tests.onCoverage = (report) => coverage.set(report);
tests.onOpenFile = (path, line) => void attempt(() => editors.open(path, { line }));
tests.onDebug = (item) => {
  tests.again = () => tests.onDebug(item);
  panel.database.mark();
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
  if (workspace.folders.some((f) => PYTEST_CONFIGS.some((name) => paths.includes(`${f.root}/${name}`)))) void loadPytest();
  void explorer.changed(paths);
  void editors.externalChange(paths);
  void git.refresh(paths);
  lsp.filesChanged(paths);
  landmarks.changed();
});

const ENCODING_NAMES: Record<Encoding, string> = { 'windows-1252': 'Windows-1252' };
function updateCursor(): void {
  const shown = !!editors.focused.active?.doc;
  const p = shown && editors.editor.getPosition();
  status.cursor.textContent = p ? tr`Ligne ${p.lineNumber}, colonne ${p.column}` : '';
  const language = shown && editors.editor.getModel()?.getLanguageId();
  status.language.textContent = language ? languageName(language) : '';
  // UTF-8 va de soi : seul un autre encodage mérite sa place.
  status.encoding.textContent = editors.encoding?.value ? ENCODING_NAMES[editors.encoding.value] : '';
}
monaco.editor.onDidChangeModelLanguage(updateCursor);
function languageName(id: string): string {
  return id === 'plaintext' ? tr`Texte brut` : (monaco.languages.getLanguages().find((l) => l.id === id && l.aliases?.length)?.aliases![0] ?? id);
}
/** Langage du fichier affiché : ceux que Triskell sait lancer d'abord, puis les autres. */
async function pickLanguage(): Promise<void> {
  const { language } = editors;
  if (!language) return toast(tr`Ouvrez d’abord un fichier`);
  const first = ['go', 'python', 'perl', 'plaintext'];
  // Les variantes d'un même langage, au nom composé, n'aideraient personne.
  const others = [...new Set(monaco.languages.getLanguages().map((l) => l.id))].filter((id) => !first.includes(id) && !id.includes('.'));
  const items = [...first, ...others.sort((a, b) => languageName(a).localeCompare(languageName(b)))].map((value) => ({ value, label: languageName(value), search: value }));
  const id = await pick(tr`Langage du fichier`, [{ value: 'auto', label: tr`Détection automatique`, detail: languageName(language.detected), search: 'auto' }, ...items], { selected: language.chosen ?? 'auto' });
  if (id) editors.setLanguage(id === 'auto' ? undefined : id);
}
editors.onCursor = updateCursor;
async function pickEncoding(): Promise<void> {
  const { encoding } = editors;
  if (!encoding) return toast(tr`Ouvrez d’abord un fichier`);
  const items = [
    { value: 'utf-8', label: 'UTF-8', detail: tr`tous les caractères` },
    { value: 'windows-1252', label: ENCODING_NAMES['windows-1252'], detail: tr`anciens fichiers d’Europe de l’Ouest, Latin-1 compris` },
  ];
  const id = await pick(tr`Enregistrer le fichier en`, items, { selected: encoding.value ?? 'utf-8' });
  if (id) await editors.setEncoding(id === 'utf-8' ? undefined : (id as Encoding));
}

// ---- dossier ----
async function openFolder(path?: string | null): Promise<void> {
  const target = path ?? (await attempt(() => api.pickFolder()));
  if (!target) return;
  // Le texte non enregistré est gardé avec la session ; on ne demande que si c'est impossible.
  if (!(await session.save()) && editors.dirtyCount) {
    const choice = await api.confirm(tr`${editors.dirtyCount} fichier(s) non enregistré(s)`, tr`Changer de dossier fermera tous les onglets.`, [tr`Tout enregistrer`, tr`Annuler`]);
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
    panel.calls.reset();
    lastTask = '';
    tests.reset();
    git.reset();
    search.reset();
    landmarks.reset();
    annotations.update([]);
    status.branch.replaceChildren();
    Object.assign(workspace, opened);
    remote.opened();
    status.remote.replaceChildren(...(opened.remote ? [icon('remote'), tr`SSH : ${opened.remote}`] : []));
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
  const path = await (workspace.remote ? remote.chooseOn(workspace.remote) : api.pickFolder(tr`Ajouter un dossier à l’espace de travail`));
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
  const added = folders.some((f) => !workspace.folders.some((old) => old.root === f.root));
  workspace.folders = folders;
  // Un dossier ajouté attend ses réglages. Un dossier retiré, lui, quitte toutes les vues aussitôt :
  // un fichier modifié pendant la lecture des réglages ferait relire à Git un dossier qui n'est plus ouvert.
  if (added) await loadSettings();
  tests.foldersChanged();
  editors.foldersChanged();
  lsp.foldersChanged();
  void git.foldersChanged().then(() => annotations.update(git.repositories));
  if (!added) await loadSettings();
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
      h('p', {}, tr`Go, Python et Perl dans un même atelier.`),
      h('div', { class: 'actions' },
        h('button', { class: 'primary', onclick: () => void openFolder() }, tr`Ouvrir un dossier`),
        h('button', { onclick: () => runCommand('folder.openRemote') }, tr`Ouvrir un dossier distant (SSH)`)),
      recent.length > 0 && h('h2', {}, tr`Récents`),
      ...recent.map((r) => h('button', { class: 'recent', onclick: () => void openFolder(r) }, h('span', {}, basename(r)), h('small', {}, r)))),
  );
}

// ---- commandes ----
/** Implémentation ou type : tous les langages ne le proposent pas, et Monaco ne dirait rien. */
function goBeyond(action: string): void {
  const model = editors.editor.getModel();
  if (!model) return;
  if (BEYOND.has(model.getLanguageId())) editors.action(action);
  else toast(tr`Indisponible pour ce langage`, 'error');
}
function toggleHints(): void {
  editors.toggleHints();
  const model = editors.editor.getModel();
  const missing = editors.hints && model && lsp.noHints(model);
  if (missing) toast(missing);
}
async function showCalls(): Promise<void> {
  const { editor } = editors;
  const model = editor.getModel();
  const position = editor.getPosition();
  if (!model || !position) return;
  if (!BEYOND.has(model.getLanguageId())) return toast(tr`Indisponible pour ce langage`, 'error');
  if (await panel.calls.show(model, position)) panel.show('calls');
}
/** L'AppImage seule n'est pas déjà dans le menu des applications. */
let isAppImage = false;
void attempt(async () => (isAppImage = await api.appMenuSupported()));
const commands: Record<string, { label: string; keys?: string; hidden?: () => boolean; run: () => unknown }> = {
  'folder.open': { label: tr`Ouvrir un dossier…`, keys: 'ctrl+o', run: () => openFolder() },
  'folder.openRemote': { label: tr`Ouvrir un dossier distant (SSH)…`, keys: 'ctrl+shift+r', run: async () => {
    const folder = await remote.choose();
    if (folder) await openFolder(folder);
  } },
  'folder.add': { label: tr`Ajouter un dossier à l’espace de travail…`, run: addFolder },
  'go.download': { label: tr`Go : télécharger les dépendances`, run: () => downloadGo() },
  'folder.reconnect': { label: tr`Rétablir la connexion SSH`, run: () => workspace.remote && openFolder(remoteUri(workspace.remote, workspace.root)) },
  'folder.ports': { label: tr`Rediriger un port du serveur (SSH)…`, run: () => ports.show() },
  'file.new': { label: tr`Nouveau fichier`, keys: 'ctrl+n', run: () => editors.newFile() },
  'file.save': { label: tr`Enregistrer`, keys: 'ctrl+s', run: () => editors.save() },
  'file.saveAll': { label: tr`Tout enregistrer`, keys: 'ctrl+shift+s', run: () => editors.saveAll() },
  'file.close': { label: tr`Fermer l’onglet`, keys: 'ctrl+w', run: () => editors.requestClose() },
  'go.file': { label: tr`Aller au fichier…`, keys: 'ctrl+p', run: goToFile },
  'go.command': { label: tr`Toutes les commandes…`, keys: 'ctrl+shift+p', run: palette },
  'go.projectSymbol': { label: tr`Aller au symbole du projet…`, keys: 'ctrl+t', run: goToSymbol },
  'go.symbol': { label: tr`Aller au symbole du fichier…`, keys: 'ctrl+shift+o', run: () => editors.action('editor.action.quickOutline') },
  'view.search': { label: tr`Rechercher dans le projet`, keys: 'ctrl+shift+f', run: () => openSearch(false) },
  'view.replace': { label: tr`Remplacer dans le projet`, keys: 'ctrl+shift+h', run: () => openSearch(true) },
  'view.reveal': { label: tr`Afficher le fichier actif dans l’explorateur`, run: revealFile },
  'view.git': { label: tr`Afficher Git`, run: () => showView('git') },
  'git.history': { label: tr`Historique Git du fichier actif`, run: () => {
    if (!editors.path) return;
    showView('git');
    return git.showHistory(editors.path);
  } },
  'git.versions': { label: tr`Git : comparer le fichier avec sa version précédente`, run: () => annotations.compareVersions() },
  'git.search': { label: tr`Git : chercher dans l’historique`, run: () => (showView('git'), git.search()) },
  'git.compare': { label: tr`Git : comparer deux branches ou commits…`, run: () => (showView('git'), git.compare()) },
  'git.nextChange': { label: tr`Git : modification ou conflit suivant`, keys: 'alt+f5', run: () => editors.goToConflict(1) || git.stepHunk(1) || annotations.goToChange(1) },
  'git.previousChange': { label: tr`Git : modification ou conflit précédent`, keys: 'shift+alt+f5', run: () => editors.goToConflict(-1) || git.stepHunk(-1) || annotations.goToChange(-1) },
  'git.nextFile': { label: tr`Git : fichier modifié suivant`, keys: 'ctrl+f7', run: () => git.stepFile(1) },
  'git.previousFile': { label: tr`Git : fichier modifié précédent`, keys: 'ctrl+shift+f7', run: () => git.stepFile(-1) },
  'git.stageHere': { label: tr`Git : indexer ou désindexer le bloc ou les lignes choisies`, keys: 'ctrl+f8', run: () => git.applyHere() },
  'git.lineCommit': { label: tr`Git : voir le commit de la ligne`, run: () => annotations.openCommit() },
  'git.blameColumn': { label: tr`Git : afficher ou masquer l’auteur de chaque ligne (blame)`, run: () => annotations.toggleColumn() },
  'git.blameInline': { label: tr`Git : afficher ou masquer l’auteur de la ligne courante`, run: () => annotations.toggleInline() },
  'view.landmarks': { label: tr`Afficher les repères : plan du fichier, marque-pages, TODO`, run: () => showView('landmarks') },
  'view.crumbs': { label: tr`Chemin dans le code, au-dessus de l’éditeur : afficher ou masquer`, run: () => landmarks.toggleCrumbs() },
  'bookmark.toggle': { label: tr`Ajouter ou retirer un marque-page`, keys: 'ctrl+f9', run: () => landmarks.toggleBookmark() },
  'bookmark.next': { label: tr`Marque-page suivant`, keys: 'ctrl+f11', run: () => landmarks.goToBookmark(1) },
  'bookmark.previous': { label: tr`Marque-page précédent`, keys: 'ctrl+shift+f11', run: () => landmarks.goToBookmark(-1) },
  'editor.hints': { label: tr`Indications dans le code (paramètres et types) : afficher ou masquer`, run: toggleHints },
  'git.branch': { label: tr`Changer de branche Git…`, run: () => git.switchBranch() },
  'git.fetch': { label: tr`Git : vérifier les nouveautés distantes`, run: () => git.fetch() },
  'git.pull': { label: tr`Git : récupérer (pull)`, run: () => git.pull() },
  'git.push': { label: tr`Git : envoyer (push)`, run: () => git.push() },
  'git.stash': { label: tr`Git : remiser les modifications`, run: () => git.stash() },
  'editor.split': { label: tr`Partager l’éditeur en deux`, keys: 'ctrl+\\', run: () => editors.split() },
  'editor.left': { label: tr`Aller à l’éditeur de gauche`, keys: 'ctrl+1', run: () => editors.focusSide(0) },
  'editor.right': { label: tr`Aller à l’éditeur de droite`, keys: 'ctrl+2', run: () => editors.focusSide(1) },
  'editor.moveAside': { label: tr`Déplacer l’onglet de l’autre côté`, run: () => editors.focused.active && editors.moveAside(editors.focused.active, editors.focused) },
  'editor.single': { label: tr`Refermer l’autre côté de l’éditeur`, run: () => editors.closeSide(editors.groups.find((g) => g !== editors.focused)) },
  'editor.nextTab': { label: tr`Onglet suivant`, run: () => editors.stepTab(1) },
  'editor.previousTab': { label: tr`Onglet précédent`, run: () => editors.stepTab(-1) },
  'markdown.preview': { label: tr`Markdown : afficher ou fermer l’aperçu`, keys: 'ctrl+shift+m', run: () => editors.togglePreview() },
  'view.panel': { label: tr`Panneau inférieur`, keys: 'ctrl+j', run: () => panel.toggle() },
  'zoom.in': { label: tr`Agrandir le texte de la zone active`, keys: 'ctrl+=', run: () => zoom.change(1) },
  'zoom.out': { label: tr`Réduire le texte de la zone active`, keys: 'ctrl+-', run: () => zoom.change(-1) },
  'zoom.reset': { label: tr`Rétablir la taille du texte de la zone active`, keys: 'ctrl+0', run: () => zoom.change(0) },
  'editor.format': { label: tr`Mettre en forme`, keys: 'ctrl+shift+i', run: () => editors.action('editor.action.formatDocument') },
  'editor.formatSelection': { label: tr`Mettre en forme la sélection (Ctrl+K Ctrl+F)`, run: () => editors.action('editor.action.formatSelection') },
  'editor.imports': { label: tr`Organiser les imports`, keys: 'shift+alt+o', run: () => editors.action('editor.action.organizeImports') },
  'editor.rename': { label: tr`Renommer le symbole`, run: () => editors.action('editor.action.rename') },
  'editor.definition': { label: tr`Aller à la définition`, run: () => editors.action('editor.action.revealDefinition') },
  'editor.implementation': { label: tr`Aller à l’implémentation`, run: () => goBeyond('editor.action.goToImplementation') },
  'editor.typeDefinition': { label: tr`Aller à la définition du type`, run: () => goBeyond('editor.action.goToTypeDefinition') },
  'editor.references': { label: tr`Trouver les références`, run: () => editors.action('editor.action.goToReferences') },
  'editor.calls': { label: tr`Hiérarchie des appels`, keys: 'shift+alt+h', run: showCalls },
  'generate.test': { label: tr`Go : générer un test de la fonction`, run: () => goGenerator.test() },
  'generate.implement': { label: tr`Go : implémenter une interface…`, run: () => goGenerator.implement() },
  'run.file': { label: tr`Exécuter le fichier`, keys: 'ctrl+f5', run: runFile },
  'http.send': { label: tr`HTTP : envoyer la requête sous le curseur, ou les appels .hurl jusqu’à elle (Ctrl+Entrée)`, run: () => http.sendAtCursor() },
  'sql.run': { label: tr`SQL : lancer la requête sous le curseur (Ctrl+Entrée)`, run: () => sqlFiles.runAtCursor() },
  'task.run': { label: tr`Lancer une tâche du projet (make, linter, script)…`, keys: 'ctrl+shift+b', run: runTask },
  'debug.start': { label: tr`Déboguer / continuer`, keys: 'f5', run: () => debug.startOrContinue() },
  'debug.stop': { label: tr`Arrêter le débogage`, keys: 'shift+f5', run: () => debug.stop() },
  'debug.toggle': { label: tr`Ajouter ou retirer un point d’arrêt`, keys: 'f9', run: () => editors.toggleBreakpoint() },
  'debug.next': { label: tr`Pas à pas principal`, keys: 'f10', run: () => debug.step('next') },
  'debug.stepIn': { label: tr`Entrer dans la fonction`, keys: 'f11', run: () => debug.step('stepIn') },
  'debug.stepOut': { label: tr`Sortir de la fonction`, keys: 'shift+f11', run: () => debug.step('stepOut') },
  'view.database': { label: tr`Base de données (SQL)`, run: () => panel.show('database') },
  'view.docker': { label: tr`Conteneurs Docker`, run: () => panel.show('docker') },
  'view.load': { label: tr`Charge de Triskell (processeur et mémoire)`, run: toggleLoad },
  'view.journal': { label: tr`Journal des erreurs`, run: () => panel.show('journal') },
  'test.configure': { label: tr`Configurer les commandes de test…`, run: () => tests.configure() },
  'test.all': { label: tr`Lancer tous les tests`, run: () => (showView('tests'), tests.runAll()) },
  'test.failed': { label: tr`Relancer les tests en échec`, keys: 'ctrl+shift+f10', run: () => (showView('tests'), tests.runFailed()) },
  'test.cursor': { label: tr`Lancer le test sous le curseur`, keys: 'ctrl+f10', run: () => testLenses.runAtCursor() },
  'test.coverage': { label: tr`Lancer tous les tests avec la couverture`, run: () => (showView('tests'), tests.runAll(true)) },
  'test.hideCoverage': { label: tr`Masquer la couverture`, run: () => tests.showCoverage() },
  'terminal.new': { label: tr`Nouveau terminal`, keys: 'ctrl+shift+t', run: () => panel.newTerminal() },
  'lsp.pick': { label: tr`Redémarrer ou démarrer un serveur de langage…`, run: () => pickServer() },
  'lsp.restart': { label: tr`Redémarrer les serveurs de langage`, run: () => lsp.restart() },
  'settings.user': { label: tr`Réglages globaux (tous les projets)`, keys: 'ctrl+,', run: async () => editors.open(await api.settingsFile('user')) },
  'settings.workspace': { label: tr`Réglages du projet`, run: async () => editors.open(await api.settingsFile('workspace', activeFolder().root)) },
  'editor.language': { label: tr`Choisir le langage du fichier…`, run: pickLanguage },
  'editor.encoding': { label: tr`Choisir l’encodage du fichier…`, run: pickEncoding },
  'theme.pick': { label: tr`Choisir un thème de couleurs…`, run: pickTheme },
  'keymap.pick': { label: tr`Raccourcis clavier : par défaut, Neovim ou Emacs…`, run: pickKeymap },
  'language.pick': { label: tr`Langue de l’interface (language)…`, run: pickInterfaceLanguage },
  'theme.create': { label: tr`Personnaliser le thème de couleurs…`, run: () => themeEditor.open() },
  matrix: { label: '', hidden: () => true, run: () => wakeUp(() => chooseTheme(SECRET_THEME)) },
  'matrix.rain': { label: tr`Pluie de code derrière l’éditeur : activer ou couper`, hidden: () => !matrixShown(), run: toggleRain },
  'update.check': { label: tr`Rechercher une mise à jour de Triskell…`, run: () => updates.check() },
  'about.show': { label: tr`À propos de Triskell`, run: showAbout },
  'appMenu.add': { label: tr`Ajouter Triskell au menu des applications`, hidden: () => !isAppImage, run: async () => {
    await api.appMenuAdd();
    toast(tr`Triskell est dans le menu des applications. Relancez-le de là pour voir son icône dans le dock.`);
  } },
  'appMenu.remove': { label: tr`Retirer Triskell du menu des applications`, hidden: () => !isAppImage, run: async () => {
    toast((await api.appMenuRemove()) ? tr`Triskell n’est plus dans le menu des applications.` : tr`Triskell n’était pas dans le menu des applications.`);
  } },
  'tools.show': { label: tr`Outils de langage`, run: () => showView('tools') },
};
// « + » demande Maj sur la rangée du haut, pas sur le pavé numérique ; en AZERTY, les chiffres se tapent avec Maj et « \ » avec AltGr.
const ALIASES = { 'ctrl++': 'zoom.in', 'ctrl+shift++': 'zoom.in', 'ctrl+à': 'zoom.reset', 'ctrl+shift+0': 'zoom.reset', 'ctrl+*': 'editor.split', 'ctrl+&': 'editor.left', 'ctrl+é': 'editor.right' };
const NEEDS_NO_FOLDER = new Set(['folder.open', 'folder.openRemote', 'view.panel', 'theme.pick', 'keymap.pick', 'language.pick', 'update.check', 'about.show', 'appMenu.add', 'appMenu.remove']);

function runCommand(id: string): void {
  if (!workspace.root && !NEEDS_NO_FOLDER.has(id)) return;
  void attempt(async () => void (await commands[id]?.run()));
}

async function revealFile(): Promise<void> {
  const { path } = editors;
  if (!path) return toast(tr`Aucun fichier enregistré à montrer dans l’explorateur.`);
  // La barre latérale d'abord : une ligne masquée ne se fait pas défiler.
  showView('explorer');
  if (!(await explorer.show(path))) toast(tr`${basename(path)} n’est pas dans les dossiers ouverts.`);
}

function openSearch(replace: boolean): void {
  const e = editors.editor;
  const selection = e.getSelection();
  showView('search');
  search.focus(selection && selection.startLineNumber === selection.endLineNumber ? e.getModel()?.getValueInRange(selection) : undefined, replace);
}

async function pickTheme(): Promise<void> {
  if (themeEditor.editing) return toast(tr`Enregistrez ou fermez d’abord le thème en cours de modification.`);
  const own = workspace.settings.themes;
  const id = await pick(tr`Thème de couleurs (flèches pour l’aperçu)`, [
    { value: 'auto', label: tr`Automatique`, detail: tr`clair ou sombre, comme le système` },
    ...Object.entries(own).map(([value, t]) => ({ value, label: t.label || value, detail: tr`personnalisé` })),
    ...Object.entries(BUILTIN).filter(([k]) => !Object.hasOwn(own, k) && (k !== SECRET_THEME || unlocked() || workspace.settings.theme === k)).map(([value, t]) => ({ value, label: t.label, detail: t.base === 'light' ? 'clair' : 'sombre' })),
  ], { selected: workspace.settings.theme, onActive: applyTheme });
  if (id) await chooseTheme(id);
  else await loadSettings();
}

async function chooseTheme(id: string): Promise<void> {
  await attempt(() => api.chooseTheme(id));
  await loadSettings();
  if (workspace.settings.theme !== id) toast(tr`Les réglages de ce projet imposent un autre thème.`);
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
  if (workspace.settings.matrixRain !== on) toast(tr`Les réglages de ce projet imposent ce choix.`);
}

async function pickKeymap(): Promise<void> {
  const id = await pick(tr`Raccourcis de l’éditeur`, Object.entries(KEYMAPS).map(([value, k]) => ({ value, ...k })), { selected: keymapOf(workspace.settings.keymap) });
  if (!id) return;
  // Avant de relire les réglages : ensuite, la frappe peut déjà aller à la palette ou à la ligne de commande de Vim.
  if (editors.focused.active?.doc) editors.editor.focus();
  await api.chooseKeymap(id as Keymap);
  await loadSettings();
  if (workspace.settings.keymap !== id) toast(tr`Les réglages de ce projet imposent d’autres raccourcis.`);
}

async function pickInterfaceLanguage(): Promise<void> {
  // Le nom de chaque langue reste lisible par qui ne lit pas l'autre.
  const items = [{ value: 'auto', label: tr`Automatique`, detail: tr`celle du système` }, { value: 'fr', label: 'Français' }, { value: 'en', label: 'English' }];
  const id = await pick(tr`Langue de l’interface`, items, { selected: workspace.settings.language });
  if (!id) return;
  languageOffered = false;
  await api.chooseLanguage(id as Settings['language']);
  await loadSettings();
}

async function goToFile(): Promise<void> {
  const files = api.allFiles().then((all) => all.map((f) => ({ label: basename(f), detail: shownPath(f), value: f })));
  const path = await pick(tr`Nom du fichier`, files);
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
  const choice = await pick(tr`Nom d’une fonction, d’un type, d’une constante…`, items);
  if (choice === null) return;
  const { path, line, column } = found[Number(choice)];
  await editors.open(path, { line, column });
}

async function palette(): Promise<void> {
  const id = await pick(tr`Commande`, Object.entries(commands).filter(([, c]) => !c.hidden?.()).map(([value, c]) => ({ value, label: c.label, detail: c.keys?.replace('shift', tr`maj`) })), { secret: 'matrix' });
  if (id) runCommand(id);
}

let lastTask = '';
const TASK_ICONS = { settings: 'settings-gear', make: 'tools', npm: 'package', script: 'terminal-bash', check: 'checklist', test: 'beaker' };
const CONFIGURE = 'configurer';
const CONFIGURE_ALL = tr`configurer partout`;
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
      ...tasks.map((t, i) => ({ label: t.name, detail: [workspace.folders.length > 1 && t.folder && named(t.folder, '').replace(/ ?: $/, ''), t.description || (t.command === t.name ? '' : t.command)].filter(Boolean).join(' · '), icon: TASK_ICONS[t.source], value: String(i) })),
      { label: tr`Ajouter ou modifier des tâches…`, detail: tr`réglages du projet, « tasks »`, icon: 'edit', value: CONFIGURE },
      { label: tr`Ajouter ou modifier des tâches pour tous les projets…`, detail: tr`réglages globaux, « tasks »`, icon: 'edit', value: CONFIGURE_ALL },
    ];
  });
  const choice = await pick(tr`Tâche à lancer`, items);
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
