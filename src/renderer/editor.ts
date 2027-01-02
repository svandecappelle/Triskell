import * as monaco from 'monaco-editor';
import { KEYMAPS } from '../shared/keymap';
import { type BreakpointRule, type Breakpoints, type ChosenExceptions, HIT_CONDITION } from '../shared/dap';
import { BUILTIN, COLOR_KEYS, SECRET_THEME, SYNTAX_KEYS } from '../shared/themes';
import { parseConflicts } from '../shared/conflicts';
import type { FileStyle } from '../shared/editorconfig';
import { type Encoding, isAscii, missing } from '../shared/encoding';
import type { LineChoice } from '../shared/hunk-lines';
import type { Edit } from '../shared/search';
import type { FileData, Session } from '../shared/types';
import { Bookmarks } from './bookmarks';
import { api, basename, chosenLanguages, folderOf, isAbsolute, isUntitled, languageOf, onWindows, pathOf, settingsOf, titleOf, untitled, withSlashes, workspace } from './context';
import { type Doc, editedIn, Group, isMarkdown, isReadOnly, previewKey, responseKey, type Tab } from './editor-group';
import type { HttpRun } from './http';
import { disposeMerge, type Merge } from './merge';
import { ask, attempt, cleanError, h, pick, resizable, toast } from './ui';
import { LOCALES, tr } from '../shared/i18n';

(self as any).MonacoEnvironment = { getWorker: (_: string, label: string) => new Worker(label === 'json' ? 'json.worker.js' : 'editor.worker.js') };

for (const [id, extensions] of Object.entries({ perl: ['.t', '.psgi', '.pod'], go: ['.go'], ini: ['.toml', '.cfg'] })) {
  monaco.languages.register({ id, extensions });
}
monaco.languages.register({ id: 'go-mod', filenames: ['go.mod', 'go.sum', 'go.work'] });
// Coloration seule pour ces langages : leurs modules d'analyse ne sont pas embarqués.
for (const d of [monaco.typescript.typescriptDefaults, monaco.typescript.javascriptDefaults, monaco.css.cssDefaults, monaco.css.scssDefaults, monaco.css.lessDefaults,
  monaco.html.htmlDefaults, monaco.html.handlebarDefaults, monaco.html.razorDefaults]) d.setModeConfiguration({});

/** `remote` : les commandes d'un projet peuvent changer sur un serveur SSH, pas un modèle. */
const testCommands = (remote: boolean) => ({
  type: 'object' as const, additionalProperties: false,
  properties: Object.fromEntries(['go', 'python', 'perl'].map((l) => {
    const properties = { command: { type: 'string' }, all: { type: 'string', description: tr`Pour lancer tous les tests en une fois, sans paramètre` } };
    if (l === 'go') {
      const pair = { type: 'object', required: ['command'], additionalProperties: false, properties: { ...properties } };
      Object.assign(properties, {
        debug: { type: 'string', description: tr`Lance Delve en serveur sur {Port} (dlv test --headless)` },
        coverage: { anyOf: [{ type: 'string' }, pair], description: tr`Écrit un profil de couverture Go dans {Profile}` },
      });
    }
    const own = { type: 'object', required: ['command'], additionalProperties: false, properties };
    const elsewhere = { anyOf: [{ type: 'string' }, { type: 'boolean' }, own], description: tr`Sur un serveur SSH : true, la même commande ; false, le lanceur intégré ; ou une autre commande` };
    return [l, { anyOf: [{ type: 'string' }, remote ? { ...own, properties: { ...properties, remote: elsewhere } } : own] }];
  })),
});

/** Décrit settings.json : complétion des clés et sélecteur de couleur pour les thèmes. */
const colors = (keys: readonly string[]) => ({ type: 'object', additionalProperties: false, properties: Object.fromEntries(keys.map((k) => [k, { type: 'string', format: 'color-hex' }])) });
const THEMES = Object.keys(BUILTIN).filter((id) => id !== SECRET_THEME);
monaco.json.jsonDefaults.setDiagnosticsOptions({
  validate: true,
  allowComments: true, // tsconfig.json et consorts
  schemas: [{
    uri: 'triskell://schemas/settings.json',
    fileMatch: ['**/triskell/settings.json', '**/.triskell/settings.json'],
    schema: {
      type: 'object',
      properties: {
        fontSize: { type: 'number' }, tabSize: { type: 'number' }, formatOnSave: { type: 'boolean' },
        updates: { type: 'boolean', description: tr`Chercher les nouvelles versions de Triskell (réglages globaux seulement)` },
        keymap: { enum: Object.keys(KEYMAPS), description: tr`Raccourcis de l’éditeur : par défaut, Neovim ou Emacs` },
        language: { enum: ['auto', ...LOCALES], description: tr`Langue de l’interface, au prochain démarrage (réglages globaux seulement). « auto » : celle du système` },
        theme: { type: 'string', description: tr`« auto », un thème intégré ou une clé de « themes »`, examples: ['auto', ...THEMES] },
        themes: { type: 'object', additionalProperties: { type: 'object', additionalProperties: false, properties: { label: { type: 'string' }, extends: { type: 'string', examples: THEMES }, colors: colors(COLOR_KEYS), syntax: colors(SYNTAX_KEYS) } } },
        shell: { type: 'string', description: tr`Shell des terminaux du poste : « bash », « pwsh » ou un chemin. Vide : celui du compte, ou PowerShell sous Windows.` },
        containers: { anyOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }], examples: ['podman', 'docker', 'sudo -n docker'], description: tr`Programme des conteneurs, avec ses options. Vide : Docker, ou Podman s’il est seul installé.` },
        databases: { type: 'object', additionalProperties: { anyOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }], examples: ['psql -h localhost -U moi'] }, description: tr`Bases de l’onglet SQL, par nom : la commande psql qui s’y connecte, sans la base ni le mot de passe (~/.pgpass)` },
        httpVariables: { type: 'object', additionalProperties: { type: ['string', 'number', 'boolean'] }, description: tr`Variables des fichiers .http et .hurl, par nom ; celles du fichier passent avant` },
        tools: { type: 'object' }, lsp: { type: 'object' }, perlInclude: { type: 'array', items: { type: 'string' } }, launch: { type: 'array' }, tasks: { type: 'array' },
        testCommands: { ...testCommands(true), description: tr`Commande qui remplace le lanceur de tests. Paramètres : {File}, {Dir}, {TestName}, {FunctionName}, et selon le cas {Port} ou {Profile}` },
        testTemplates: { type: 'object', additionalProperties: testCommands(false), description: tr`Modèles proposés par l’assistant des commandes de test, par nom` },
      },
    },
  }],
});

export interface Position {
  line: number;
  column?: number;
}

/** Remplace seulement les lignes qui changent : le curseur et le défilement restent en place. */
function replaceText(model: monaco.editor.ITextModel, text: string): void {
  const old = model.getLinesContent();
  const next = text.split(/\r\n|\r|\n/);
  let start = 0;
  while (start < old.length && start < next.length && old[start] === next[start]) start++;
  let same = 0;
  while (same < Math.min(old.length, next.length) - start && old[old.length - 1 - same] === next[next.length - 1 - same]) same++;
  if (start === old.length && start === next.length) return; // seules les fins de ligne diffèrent
  // Une ligne commune de plus quand un des deux côtés n'en a aucune : ses retours à la ligne se remplacent avec elle.
  if (start === old.length - same || start === next.length - same) start ? start-- : same--;
  const end = old.length - same;
  model.pushEditOperations([], [{ range: new monaco.Range(start + 1, 1, end, model.getLineMaxColumn(end)), text: next.slice(start, next.length - same).join('\n') }], () => null);
}

/** Documents ouverts, répartis sur un ou deux côtés. */
export class EditorArea {
  readonly element = h('main', { class: 'editor-area' });
  readonly breakpoints: Breakpoints = new Map();
  readonly exceptions: ChosenExceptions = new Map();
  readonly bookmarks = new Bookmarks();
  /** Les boutons au-dessus du code sont à redemander. */
  readonly lenses = new monaco.Emitter<any>();
  stoppedAt?: { path: string; line: number };
  dragged?: { tab: Tab; from: Group };
  onActive: (path: string | null) => void = () => {};
  onCursor: () => void = () => {};
  onDiffCursor: () => void = () => {};
  /** Une comparaison vient à l'écran, par son onglet ou par la fermeture d'un autre. */
  onDiffShown: (key: string) => void = () => {};
  onBreakpoints: (path: string) => void = () => {};
  onSaved: (path: string) => void = () => {};
  /** Adresse web cliquée dans un aperçu. */
  onOpenUrl: (url: string) => void = () => {};
  /** Dossier proposé pour un nouveau fichier : relatif au projet, terminé par « / », ou vide. */
  suggestFolder: () => string = () => '';
  /** Fichier à montrer dans l'explorateur, demandé au clic droit. */
  onReveal: () => void = () => {};
  onCalls: () => void = () => {};
  /** Génération de Go demandée au clic droit. */
  onGenerate: (what: 'test' | 'implement') => void = () => {};
  /** Onglets, curseur, défilement, texte ou points d'arrêt : la session a changé. */
  onSession: () => void = () => {};
  formatter: (model: monaco.editor.ITextModel) => Promise<void> = async () => {};

  /** Côtés visibles, de gauche à droite. */
  groups: Group[] = [];
  /** Dernier côté utilisé : il reçoit les fichiers ouverts et les commandes. */
  private current: Group;
  /** Second côté refermé, gardé pour le prochain partage. */
  private spare?: Group;
  private readonly handle = h('div', { class: 'handle vertical', role: 'separator' });
  private ratio = 0.5;
  private readonly watchers: ((group: Group) => void)[] = [];
  private readonly docs = new Map<string, Doc>();
  private readonly opening = new Map<string, Promise<Doc>>();
  private fontOptions: monaco.editor.IEditorOptions = {};

  constructor() {
    this.current = new Group(this);
    this.groups = [this.current];
    this.element.append(this.current.element);
    this.current.element.classList.add('focused');
    resizable(this.handle, (e) => {
      const box = this.element.getBoundingClientRect();
      this.ratio = Math.max(0.15, Math.min(0.85, (e.clientX - box.left) / box.width));
      this.layout();
      this.onSession();
    });
    monaco.editor.registerEditorOpener({
      openCodeEditor: async (source, resource, target) => {
        if (resource.scheme !== 'file') return false;
        const from = this.groups.find((g) => g.editor === source);
        if (from) this.focus(from);
        const at = target && ('startLineNumber' in target ? { line: target.startLineNumber, column: target.startColumn } : { line: target.lineNumber, column: target.column });
        await attempt(() => this.open(pathOf(resource), at));
        return true;
      },
    });
    this.current.show(undefined);
  }

  // ---- côtés ----
  get focused(): Group {
    return this.current;
  }
  get editor(): monaco.editor.IStandaloneCodeEditor {
    return this.current.editor;
  }
  get path(): string | null {
    return this.current.path;
  }
  get isSplit(): boolean {
    return this.groups.length > 1;
  }
  /** Appelle `watch` pour chaque côté, présent ou à venir. */
  eachGroup(watch: (group: Group) => void): void {
    this.watchers.push(watch);
    [...this.groups, ...(this.spare ? [this.spare] : [])].forEach(watch);
  }

  focus(group: Group): void {
    if (group === this.current || !this.groups.includes(group)) return;
    this.current = group;
    for (const g of this.groups) g.element.classList.toggle('focused', g === group);
    this.onActive(this.path);
    this.onSession();
  }

  /** Va au côté gauche (0) ou droit (1). */
  focusSide(side: number): void {
    const group = this.groups[side];
    if (!group) return;
    this.focus(group);
    (group.active?.diff ? group.diffEditor : group.active?.preview ? group.preview.element : group.active?.response ? group.response : group.editor).focus();
  }

  private layout(): void {
    this.element.classList.toggle('split', this.isSplit);
    this.groups.forEach((g, i) => (g.element.style.flexGrow = String(!this.isSplit ? 1 : i ? 1 - this.ratio : this.ratio)));
  }

  /** L'autre côté, ouvert à droite au besoin. */
  private other(): Group {
    const found = this.groups.find((g) => g !== this.current);
    if (found) return found;
    let group = this.spare;
    this.spare = undefined;
    if (!group) {
      group = new Group(this);
      group.setFont(this.fontOptions);
      for (const watch of this.watchers) watch(group);
    }
    this.groups.push(group);
    this.element.append(this.handle, group.element);
    group.show(undefined);
    this.layout();
    return group;
  }

  /** Referme un côté sans onglet. */
  private settle(): void {
    const gone = this.isSplit ? this.groups.find((g) => !g.tabs.length) : undefined;
    if (!gone) return;
    const hadFocus = gone.element.contains(document.activeElement);
    this.groups = this.groups.filter((g) => g !== gone);
    this.handle.remove();
    gone.element.remove();
    gone.element.classList.remove('focused');
    this.spare = gone;
    this.layout();
    if (this.current === gone) this.focus(this.groups[0]);
    if (hadFocus) this.focusSide(0);
  }

  /** Montre le fichier affiché des deux côtés, au même endroit. */
  split(): void {
    const from = this.current;
    const tab = from.active;
    if (!tab) return;
    if (!tab.doc) {
      if (this.isSplit || from.tabs.length > 1) return this.moveAside(tab, from);
      return toast(tr`Ouvrez un autre fichier pour placer ${tab.preview ? tr`cet aperçu` : tab.response ? tr`cette réponse` : tr`cette comparaison`} à côté`);
    }
    from.saveView();
    const to = this.other();
    const copy = to.add({ key: tab.key, path: tab.path, doc: tab.doc, view: tab.view });
    to.show(copy);
    this.focusSide(this.groups.indexOf(to));
  }

  showTab(tab: Tab, group = this.current): void {
    group.show(tab);
    this.focusSide(this.groups.indexOf(group));
  }

  /** Onglet voisin du même côté, en boucle. */
  stepTab(step: number): void {
    const { tabs, active } = this.current;
    if (active && tabs.length > 1) this.showTab(tabs[(tabs.indexOf(active) + step + tabs.length) % tabs.length]);
  }

  /** Referme un côté ; ses onglets rejoignent l'autre, qui garde le sien affiché. */
  closeSide(gone = this.current): void {
    const to = this.groups.find((g) => g !== gone);
    const shown = to?.active;
    if (!to || !shown) return;
    for (const tab of [...gone.tabs]) {
      if (to.tabs.some((t) => t.key === tab.key)) this.close(tab, gone);
      else this.move(tab, gone, to);
    }
    this.showTab(shown, to);
  }

  async openAside(path: string): Promise<void> {
    const doc = await this.document(path);
    const to = this.other();
    to.show(to.add({ key: path, path, doc }));
    this.focusSide(this.groups.indexOf(to));
  }

  moveAside(tab: Tab, from: Group): void {
    this.focus(from);
    this.move(tab, from, this.other());
  }

  move(tab: Tab, from: Group, to: Group, at = to.tabs.length): void {
    const old = from.tabs.indexOf(tab);
    if (old < 0) return;
    from.remove(tab, from !== to);
    to.show(to.add(tab, from === to && old < at ? at - 1 : at));
    this.settle();
    this.focusSide(this.groups.indexOf(to));
    this.onSession();
  }

  // ---- aperçu Markdown ----
  /** Montre l'aperçu du fichier affiché de l'autre côté, ou le ferme ; depuis l'aperçu, revient au texte. */
  async togglePreview(): Promise<void> {
    const group = this.current;
    const tab = group.active;
    if (tab?.preview) {
      const holder = this.groups.find((g) => g.tabs.some((t) => t.doc === tab.preview));
      if (holder) this.showTab(holder.tabs.find((t) => t.doc === tab.preview)!, holder);
      else await this.open(tab.path);
      return this.close(tab, group);
    }
    if (!tab?.doc || !isMarkdown(tab.doc)) return toast(tr`Ouvrez d’abord un fichier Markdown`);
    const shown = this.groups.find((g) => g.active?.preview === tab.doc);
    if (shown) this.close(shown.active!, shown);
    else this.showPreview(tab.doc);
  }

  /** Le côté utilisé ne change pas : on continue à écrire. */
  private showPreview(doc: Doc, side?: Group, anchor?: string): void {
    const key = previewKey(doc.path);
    const group = this.groups.find((g) => g.tabs.some((t) => t.key === key)) ?? side ?? this.other();
    const tab = group.add({ key, path: doc.path, preview: doc });
    if (anchor !== undefined && group.active === tab) group.preview.reveal(anchor);
    else {
      if (anchor !== undefined) tab.at = anchor;
      group.show(tab);
    }
    if (group === this.current) this.focusSide(this.groups.indexOf(group));
  }

  /** Lien d'un aperçu : un autre fichier Markdown s'y affiche aussi, le reste s'ouvre à côté. */
  async followLink(from: Group, path: string, anchor?: string): Promise<void> {
    if (!folderOf(path)) return toast(tr`Ce lien mène hors du projet : il n’est pas suivi`);
    const doc = await this.document(path);
    if (isMarkdown(doc)) return this.showPreview(doc, from, anchor);
    const beside = this.groups.find((g) => g !== from);
    if (beside) this.focus(beside);
    await this.open(path);
  }

  // ---- requêtes HTTP ----
  /** Montre une réponse de l'autre côté ; la suivante du même fichier prend sa place. Le côté utilisé ne change pas. */
  showResponse(path: string, response: HttpRun): void {
    const key = responseKey(path);
    const group = this.groups.find((g) => g.tabs.some((t) => t.key === key)) ?? this.other();
    const tab = group.add({ key, path, response });
    const old = tab.response;
    tab.response = response;
    group.show(tab);
    if (old !== response) old?.dispose();
    if (group === this.current) this.focusSide(this.groups.indexOf(group));
  }

  /** Montre une ligne du fichier d'où vient une réponse, là où il est déjà ouvert de préférence. */
  revealSource(path: string, line: number): void {
    const group = this.groups.find((g) => g.tabs.some((t) => t.doc && t.path === path));
    if (group) this.showTab(group.tabs.find((t) => t.doc && t.path === path)!, group);
    else if (isUntitled(path)) return;
    void attempt(() => this.open(path, { line }));
  }

  /** Chemin du fichier ouvert dont voici le texte. */
  pathOfModel(model: monaco.editor.ITextModel): string | undefined {
    return [...this.docs.values()].find((d) => d.model === model)?.path;
  }

  // ---- documents ----
  get dirtyCount(): number {
    return [...this.docs.values()].filter((d) => this.isDirty(d)).length;
  }
  isDirty(doc: Doc): boolean {
    return isUntitled(doc.path) ? doc.model.getValueLength() > 0 : doc.model.getAlternativeVersionId() !== doc.saved;
  }
  /** Éditeur qui affiche ce modèle, s'il y en a un. */
  showing(model: monaco.editor.ITextModel): monaco.editor.IStandaloneCodeEditor | undefined {
    const groups = [this.current, ...this.groups];
    return groups.find((g) => g.editor.getModel() === model)?.editor ?? groups.find((g) => g.active?.diff?.modified === model)?.diffEditorAt('modified');
  }

  /** Noms des paramètres et types déduits, écrits dans le code. */
  hints = localStorage.getItem('inlay-hints') === 'on';
  toggleHints(): void {
    this.hints = !this.hints;
    localStorage.setItem('inlay-hints', this.hints ? 'on' : 'off');
    for (const g of [...this.groups, ...(this.spare ? [this.spare] : [])]) g.editor.updateOptions({ inlayHints: { enabled: this.hints ? 'on' : 'off' } });
  }

  setFontSize(fontSize: number): void {
    this.fontOptions = { fontSize, fontFamily: "'JetBrains Mono', 'Fira Code', 'DejaVu Sans Mono', monospace" };
    for (const g of [...this.groups, ...(this.spare ? [this.spare] : [])]) g.setFont(this.fontOptions);
  }

  applySettings(): void {
    for (const d of this.docs.values()) d.model.updateOptions({ tabSize: d.style.tabSize ?? settingsOf(d.path).tabSize });
  }

  /** Modèle partagé avec les serveurs de langage ; chargé depuis le disque au besoin. */
  async ensureModel(uri: monaco.Uri): Promise<monaco.editor.ITextModel> {
    const existing = monaco.editor.getModel(uri);
    if (existing) return existing;
    const { text } = await api.readFile(pathOf(uri));
    return monaco.editor.getModel(uri) ?? this.createModel(uri, text);
  }

  private createModel(uri: monaco.Uri, text: string, path = pathOf(uri)): monaco.editor.ITextModel {
    const chosen = chosenLanguages.get(path);
    const model = monaco.editor.createModel(text, chosen, uri);
    if (!chosen && model.getLanguageId() === 'plaintext' && /^#!.*\b(python|perl)/.test(text)) {
      monaco.editor.setModelLanguage(model, /^#!.*perl/.test(text) ? 'perl' : 'python');
    }
    this.indent(model, path);
    return model;
  }

  /** D'après le texte et les réglages, sauf ce que `style` impose. */
  private indent(model: monaco.editor.ITextModel, path: string, style: FileStyle = {}): void {
    const go = languageOf(path) === 'go';
    const { tabSize } = settingsOf(path);
    model.updateOptions({ tabSize, insertSpaces: !go });
    if (!go) model.detectIndentation(true, tabSize);
    // gofmt n'écrit que des tabulations : pour Go, seule leur largeur se choisit.
    const tabs = go || style.tabs;
    model.updateOptions({ insertSpaces: tabs === undefined ? undefined : !tabs, tabSize: style.tabSize, indentSize: go ? 'tabSize' : (style.indentSize ?? (tabs ? 'tabSize' : undefined)) });
  }

  /** Hors des dossiers ouverts, un fichier n'est que lu. */
  private styleOf = async (path: string): Promise<FileStyle> => (folderOf(path) ? api.editorConfig(path).catch(() => ({})) : {});

  /** Un « .editorconfig » a changé : les fichiers ouverts le suivent. */
  private async restyle(): Promise<void> {
    await Promise.all([...this.docs.values()].filter((d) => !isUntitled(d.path)).map(async (doc) => {
      const style = await this.styleOf(doc.path);
      if (doc.model.isDisposed() || JSON.stringify(style) === JSON.stringify(doc.style)) return;
      doc.style = style;
      this.indent(doc.model, doc.path, style);
    }));
  }

  // ---- langage ----
  /** Langage que Triskell donnerait de lui-même, d'après le nom et la première ligne. */
  private detected(path: string, text: string): string {
    // Un modèle d'essai : Monaco ne dit pas autrement ce qu'il déduit d'un nom.
    const model = monaco.editor.createModel(text, undefined, monaco.Uri.from({ scheme: 'langage', path: `/${titleOf(path)}` }));
    const id = model.getLanguageId();
    model.dispose();
    return id !== 'plaintext' ? id : /^#!.*perl/.test(text) ? 'perl' : /^#!.*python/.test(text) ? 'python' : id;
  }

  /** Langage du fichier affiché : `chosen` s'il a été choisi, et celui qui serait deviné. */
  get language(): { chosen?: string; detected: string } | undefined {
    const doc = this.current.active?.doc;
    return doc && { chosen: chosenLanguages.get(doc.path), detected: this.detected(doc.path, doc.model.getLineContent(1)) };
  }

  /** Impose un langage au fichier affiché ; sans `id`, revient à la détection. */
  setLanguage(id?: string): void {
    const doc = this.current.active?.doc;
    if (!doc) return;
    if (id) chosenLanguages.set(doc.path, id);
    else chosenLanguages.delete(doc.path);
    this.applyLanguage(doc, id ?? this.detected(doc.path, doc.model.getLineContent(1)));
    this.onSession();
  }

  private applyLanguage(doc: Doc, id: string): void {
    monaco.editor.setModelLanguage(doc.model, id);
    this.indent(doc.model, doc.path, doc.style);
    for (const g of this.groups) {
      const tab = g.tabs.find((t) => t.doc === doc);
      for (const side of tab?.merge?.sides ?? []) monaco.editor.setModelLanguage(side.model, id);
    }
  }

  /** Un choix suit le fichier renommé ou enregistré sous un nom, sauf si ce nom désigne un autre langage. */
  private moveLanguage(from: string, to: string): void {
    const chosen = chosenLanguages.get(from);
    if (!chosen) return;
    chosenLanguages.delete(from);
    const extension = (path: string) => /.\.[^.]+$/.exec(basename(path))?.[0].slice(1);
    if (extension(from) === extension(to) || this.detected(to, '') === 'plaintext') chosenLanguages.set(to, chosen);
  }

  /** Ouvre un fichier du côté utilisé en dernier. */
  async open(path: string, at?: Position): Promise<void> {
    const doc = await this.document(path);
    const group = this.current;
    group.show(group.add({ key: path, path, doc }));
    if (at) {
      const position = { lineNumber: at.line, column: at.column ?? 1 };
      group.editor.setPosition(position);
      group.editor.revealPositionInCenterIfOutsideViewport(position);
    }
    group.editor.focus();
  }

  /** Onglet vide où écrire aussitôt ; le nom n'est demandé qu'à l'enregistrement. */
  newFile(folder = this.suggestFolder(), text = '', language?: string): void {
    let n = 1;
    while (this.docs.has(untitled(n))) n++;
    if (language) chosenLanguages.set(untitled(n), language);
    const doc = this.createUntitled(untitled(n), '', folder);
    // Après coup : ce texte n'est enregistré nulle part.
    if (text) doc.model.setValue(text);
    const group = this.current;
    group.show(group.add({ key: doc.path, path: doc.path, doc }));
    group.editor.focus();
  }

  private createUntitled(path: string, text: string, folder?: string): Doc {
    const model = this.createModel(monaco.Uri.from({ scheme: 'untitled', path: titleOf(path) }), text, path);
    const doc: Doc = { path, model, saved: model.getAlternativeVersionId(), mtime: 0, readOnly: false, folder, style: {} };
    model.onDidChangeContent(() => this.changed());
    this.docs.set(path, doc);
    return doc;
  }

  /** Ajoute un onglet sans l'afficher, si le fichier n'en a pas déjà un. */
  async load(path: string): Promise<Doc> {
    const doc = await this.document(path);
    if (!this.groups.some((g) => g.tabs.some((t) => t.doc === doc))) this.current.add({ key: path, path, doc });
    return doc;
  }

  private document(path: string): Promise<Doc> {
    const existing = this.docs.get(path);
    if (existing) return Promise.resolve(existing);
    let pending = this.opening.get(path);
    if (!pending) {
      pending = this.createDoc(path).finally(() => this.opening.delete(path));
      this.opening.set(path, pending);
    }
    return pending;
  }

  /** `unsaved`, `remembered` : texte et encodage gardés par la session. */
  private async createDoc(path: string, unsaved?: { text: string; mtime: number }, remembered?: Encoding): Promise<Doc> {
    const [{ text, mtime, encoding }, style] = await Promise.all([
      api.readFile(path).catch((e): FileData => {
        if (unsaved) return { text: '', mtime: unsaved.mtime };
        throw e;
      }),
      this.styleOf(path),
    ]);
    const uri = monaco.Uri.file(path);
    let model = monaco.editor.getModel(uri);
    if (!model) model = this.createModel(uri, text);
    else if (model.getValue() !== text) model.setValue(text);
    this.indent(model, path, style);
    const doc: Doc = { path, model, saved: model.getAlternativeVersionId(), mtime, readOnly: isReadOnly(path), encoding: isAscii(text) ? remembered : encoding, style };
    model.onDidChangeContent(() => this.changed());
    if (unsaved && unsaved.text !== model.getValue()) {
      // Annuler (Ctrl+Z) ramène au texte du disque ; la date d'origine fait signaler un conflit s'il a changé entre-temps.
      model.pushEditOperations([], [{ range: model.getFullModelRange(), text: unsaved.text }], () => null);
      model.pushStackElement();
      doc.mtime = unsaved.mtime;
    }
    this.docs.set(path, doc);
    return doc;
  }

  /** Un document ou la liste des onglets a changé. */
  private changed(): void {
    for (const g of this.groups) g.renderTabs();
    this.onDiffCursor();
    void api.setDirty(this.dirtyCount);
    this.onSession();
  }

  /** Libère un document que plus aucun onglet ne montre. */
  private release(doc: Doc): void {
    if (this.groups.some((g) => g.tabs.some((t) => editedIn(t) === doc))) return;
    const previews = this.groups.flatMap((g) => g.tabs.filter((t) => t.preview === doc).map((t) => () => this.close(t, g)));
    if (previews.length) {
      // L'aperçu peut rester seul, mais pas avec un texte que plus rien ne permet d'enregistrer.
      const close = () => previews.forEach((run) => run());
      if (isUntitled(doc.path)) close();
      else if (this.isDirty(doc)) void this.reload(doc).catch(close);
      return;
    }
    this.docs.delete(doc.path);
    // Ce nom resservira pour un autre nouveau fichier.
    if (isUntitled(doc.path)) chosenLanguages.delete(doc.path);
    doc.model.dispose();
  }

  // ---- session ----
  session(): Session {
    for (const g of this.groups) g.saveView();
    const seen = new Set<Doc>();
    // Une comparaison ne se rouvre pas, mais le texte qu'on vient d'y écrire ne doit pas se perdre : son fichier prend sa place.
    const only = (doc?: Doc) => (doc && this.isDirty(doc) && !this.groups.some((g) => g.tabs.some((t) => t.doc === doc)) ? doc : undefined);
    const docOf = (t: Tab) => t.doc ?? t.preview ?? only(t.diff?.doc);
    const shown = (g: Group) => (g.active && docOf(g.active) ? (g.active.diff ? g.active.path : g.active.key) : undefined);
    return {
      tabs: this.groups.flatMap((g, side) => g.tabs.filter(docOf).map((t) => {
        const doc = docOf(t)!;
        const first = !seen.has(doc) && !!seen.add(doc);
        return {
          path: t.path,
          side: side || undefined,
          preview: t.preview && true,
          view: t.view ?? undefined,
          folder: doc.folder,
          // Un nouveau fichier n'existe que là, même vide.
          unsaved: first && (isUntitled(t.path) || this.isDirty(doc)) ? { text: doc.model.getValue(), mtime: doc.mtime } : undefined,
          encoding: doc.encoding,
        };
      })),
      active: shown(this.groups[0]),
      split: this.isSplit ? { active: shown(this.groups[1]), focused: this.current === this.groups[1], ratio: this.ratio } : undefined,
      breakpoints: [...this.breakpoints].flatMap(([path, list]) => list.map(({ line, condition, hitCondition, logMessage }) => ({ path, line, condition, hitCondition, logMessage }))),
      bookmarks: this.bookmarks.all(),
      exceptions: Object.fromEntries(this.exceptions),
      languages: Object.fromEntries(chosenLanguages),
    };
  }

  /** Rouvre les onglets ; rend les chemins dont le texte n'était pas enregistré. */
  async restore(session: Session): Promise<string[]> {
    const recovered: string[] = [];
    for (const [path, id] of Object.entries(session.languages ?? {})) chosenLanguages.set(path, id);
    for (const { path, ...breakpoint } of session.breakpoints) this.breakpoints.set(path, [...(this.breakpoints.get(path) ?? []), breakpoint]);
    for (const [language, chosen] of Object.entries(session.exceptions ?? {})) this.exceptions.set(language, chosen);
    // Avant les fichiers : chacun retrouve ses lignes en s'ouvrant.
    this.bookmarks.restore(session.bookmarks);
    const [left] = this.groups;
    if (session.split) this.ratio = session.split.ratio;
    for (const { path, side, view, unsaved, folder, preview, encoding } of session.tabs) {
      // Un fichier supprimé depuis ne revient que s'il portait du texte à sauver.
      const doc = this.docs.get(path) ?? (isUntitled(path) ? this.createUntitled(path, unsaved?.text ?? '', folder) : await this.createDoc(path, unsaved, encoding).catch(() => undefined));
      if (!doc) continue;
      (side ? this.other() : left).add(preview ? { key: previewKey(path), path, preview: doc } : { key: path, path, doc, view: view as Tab['view'] });
      if (unsaved && this.isDirty(doc)) recovered.push(path);
    }
    const active = [session.active, session.split?.active];
    this.groups.forEach((g, i) => g.show(g.tabs.find((t) => t.key === active[i]) ?? g.tabs[0]));
    if (session.split?.focused && this.isSplit) this.focus(this.groups[1]);
    this.settle();
    this.changed();
    for (const path of this.breakpoints.keys()) this.onBreakpoints(path);
    return recovered;
  }

  // ---- comparaisons ----
  /** Côté droit de la comparaison affichée sous cette clé : il peut y en avoir une de chaque côté. */
  private diffEditorOf(key: string): monaco.editor.IStandaloneCodeEditor {
    const group = this.groups.find((g) => g.active?.key === key) ?? this.current;
    return group.diffEditor.getModifiedEditor();
  }
  /** Endroit du curseur dans la comparaison affichée, et lignes choisies s'il y en a. */
  diffCursor(key: string): { side: LineChoice['side']; line: number; choice?: LineChoice } {
    const group = this.groups.find((g) => g.active?.key === key) ?? this.current;
    return { side: group.diffSide, line: group.diffEditorAt(group.diffSide).getPosition()?.lineNumber ?? 1, choice: group.diffChoice };
  }
  /** Ligne du curseur dans la version modifiée de la comparaison affichée. */
  diffLine(key: string): number {
    return this.diffEditorOf(key).getPosition()?.lineNumber ?? 1;
  }
  revealDiffLine(key: string, line: number): void {
    const editor = this.diffEditorOf(key);
    (this.groups.find((g) => g.active?.key === key) ?? this.current).diffSide = 'modified';
    editor.setPosition({ lineNumber: Math.max(1, line), column: 1 });
    editor.revealLineInCenter(Math.max(1, line));
  }
  isActive = (key: string) => this.groups.some((g) => g.active?.key === key);
  isFocused = (key: string) => this.current.active?.key === key;
  hasTab = (key: string) => this.groups.some((g) => g.tabs.some((t) => t.key === key));
  closeDiff(key: string): void {
    for (const g of [...this.groups]) for (const t of g.tabs.filter((x) => x.key === key)) this.close(t, g);
  }

  /** Fichier à modifier dans sa comparaison ; rien s'il est hors des dossiers ouverts. À confier aussitôt à `openDiff`. */
  editable = async (path: string): Promise<Doc | undefined> => (isReadOnly(path) ? undefined : this.document(path));
  /** Fichier modifié dans la comparaison ouverte sous cette clé. */
  diffDoc(key: string): Doc | undefined {
    return this.groups.flatMap((g) => g.tabs).find((t) => t.key === key)?.diff?.doc;
  }
  /** Met un fichier intact au texte qui vient d'être lu, sauf si l'éditeur en connaît un plus récent. */
  async follow(doc: Doc, read: FileData): Promise<void> {
    if (!this.isDirty(doc) && read.mtime >= doc.mtime) await this.reload(doc, true, read);
  }
  /** Ferme un onglet s'il ne contient rien à enregistrer. */
  closeIntact(key: string): void {
    for (const g of [...this.groups]) for (const t of g.tabs.filter((x) => x.key === key)) if (!editedIn(t) || !this.isDirty(editedIn(t)!)) this.close(t, g);
  }

  /**
   * Rend la clé de l'onglet ; une comparaison déjà ouverte sur le même sujet est remplacée sur place.
   * `refresh` : simple mise à jour, qui ne change ni l'onglet affiché ni le côté utilisé.
   */
  openDiff(path: string, title: string, original: string, modified: string | Doc, toolbar?: HTMLElement, refresh = false): string {
    const key = `diff:${path}:${title}`;
    const holder = this.groups.find((g) => g.tabs.some((t) => t.key === key));
    const doc = typeof modified === 'string' ? undefined : modified;
    if (refresh && !holder) {
      // Fermée entre-temps.
      if (doc) this.release(doc);
      return key;
    }
    const language = doc?.model.getLanguageId() ?? chosenLanguages.get(path) ?? monaco.languages.getLanguages().find((l) => l.extensions?.some((e) => path.endsWith(e)))?.id;
    // Les outils n'agissent que sur la dernière comparaison ouverte.
    if (toolbar) {
      for (const g of this.groups) {
        for (const t of g.tabs) if (t.diff?.toolbar === toolbar) t.diff.toolbar = undefined;
        g.renderDiffBar();
      }
    }
    const group = holder ?? this.current;
    const old = group.tabs.find((t) => t.key === key);
    if (old && doc && old.diff!.doc === doc) {
      // Le même fichier : le curseur, le défilement et l'annulation restent.
      if (old.diff!.original.getValue() !== original) old.diff!.original.setValue(original);
      old.diff!.toolbar = toolbar;
      if (refresh) group.renderDiffBar();
      else {
        group.show(old);
        this.focus(group);
      }
      return key;
    }
    const tab: Tab = { key, path, diff: { title, toolbar, doc, original: monaco.editor.createModel(original, language), modified: typeof modified === 'string' ? monaco.editor.createModel(modified, language) : modified.model } };
    const at = old ? group.tabs.indexOf(old) : group.tabs.length;
    const shown = !refresh || group.active === old;
    if (old) {
      group.remove(old, false);
      this.disposeDiff(old);
    }
    group.add(tab, at);
    if (shown) group.show(tab);
    if (!refresh) this.focus(group);
    return key;
  }

  /** Le fichier d'une comparaison, lui, ne part qu'avec son dernier onglet. */
  private disposeDiff({ diff }: Tab): void {
    diff?.original.dispose();
    if (diff?.doc) this.release(diff.doc);
    else diff?.modified.dispose();
  }

  // ---- conflits ----
  /** Fichiers montrés en trois volets. */
  get merging(): { path: string; id: string }[] {
    return this.groups.flatMap((g) => g.tabs).flatMap((t) => (t.merge ? [{ path: t.path, id: t.merge.id }] : []));
  }

  /** Montre un fichier en conflit entre ses deux versions. `refresh` : les versions ont changé, rien d'autre ne bouge. */
  async openMerge(path: string, id: string, sides: { title: string; text: string }[], onResolve: () => void, refresh = false): Promise<void> {
    const doc = await this.document(path);
    const holder = this.groups.find((g) => g.tabs.some((t) => t.merge && t.path === path));
    if (refresh && !holder) return this.release(doc); // fermé entre-temps
    if (doc.readOnly) return this.open(path);
    const group = holder ?? this.current;
    const tab = group.add({ key: path, path, doc });
    const old = tab.merge;
    const merge: Merge = { id, onResolve, sides: sides.map(({ title, text }) => ({ title, model: monaco.editor.createModel(text, doc.model.getLanguageId()) })) };
    tab.merge = merge;
    if (!refresh || group.active === tab) group.show(tab);
    disposeMerge(old);
    if (refresh) return;
    this.focus(group);
    if (!old) group.panes.first();
    group.editor.focus();
  }

  /** Le conflit est réglé ou abandonné : le fichier reste ouvert, seul. */
  endMerge(path: string): void {
    for (const g of this.groups) {
      const tab = g.tabs.find((t) => t.merge && t.path === path);
      if (!tab) continue;
      const old = tab.merge;
      tab.merge = undefined;
      if (g.active === tab) g.show(tab);
      else g.renderTabs();
      disposeMerge(old);
    }
  }

  /** Va au conflit voisin ; faux si l'onglet actif n'en montre pas. */
  goToConflict(step: number): boolean {
    if (!this.current.active?.merge) return false;
    this.current.panes.go(step);
    return true;
  }

  /** Enregistre le fichier s'il est ouvert et modifié ; faux s'il ne l'est toujours pas. */
  async saved(path: string): Promise<boolean> {
    const doc = this.docs.get(path);
    if (doc && this.isDirty(doc)) await this.save(doc);
    return !doc || !this.isDirty(doc);
  }
  /** Reprend le texte du disque, retouches comprises. */
  async discardEdits(path: string): Promise<void> {
    const doc = this.docs.get(path);
    if (doc) await this.reload(doc).catch(() => {}); // supprimé du disque
  }

  // ---- enregistrer et fermer ----
  /** Faux si rien n'a été écrit : enregistrement refusé, ou abandonné par l'utilisateur. */
  async save(doc = editedIn(this.current.active) ?? this.current.active?.preview): Promise<boolean> {
    if (!doc || doc.readOnly) return false;
    if (isUntitled(doc.path)) return !!(await this.saveNew(doc));
    const { model } = doc;
    // Aucun outil de mise en forme ne lit des marques de conflit.
    if (settingsOf(doc.path).formatOnSave && !parseConflicts(model.getLinesContent()).length) await this.formatter(model).catch((e) => toast(cleanError(e), 'error'));
    const eol = doc.style.eol && { lf: '\n', crlf: '\r\n' }[doc.style.eol];
    if (eol && model.getEOL() !== eol) {
      model.pushStackElement();
      model.pushEOL(eol === '\n' ? monaco.editor.EndOfLineSequence.LF : monaco.editor.EndOfLineSequence.CRLF);
    }
    let { encoding } = doc;
    const lost = encoding && this.missing(doc);
    if (lost) {
      const choice = await api.confirm(
        tr`« ${lost.char} » n’existe pas en Windows-1252`,
        tr`« ${basename(doc.path)} » est dans cet encodage, et ce caractère est à la ligne ${lost.line}. UTF-8 les accepte tous, mais les programmes qui lisent ce fichier doivent s’y attendre.`,
        [tr`Enregistrer en UTF-8`, tr`Annuler`],
      );
      if (choice !== 0) return false;
      encoding = undefined;
    }
    const version = model.getAlternativeVersionId();
    try {
      doc.mtime = await api.writeFile(doc.path, model.getValue(), doc.mtime, encoding);
    } catch (e) {
      if (!cleanError(e).includes('CONFLICT')) return toast(cleanError(e), 'error'), false;
      const choice = await api.confirm(
        tr`« ${basename(doc.path)} » a changé sur le disque`,
        tr`Le fichier a été modifié par un autre programme depuis son ouverture.`,
        [tr`Garder ma version`, tr`Prendre celle du disque`, tr`Annuler`],
      );
      if (choice === 0) doc.mtime = await api.writeFile(doc.path, model.getValue(), undefined, encoding);
      else if (choice === 1) return await this.reload(doc), true;
      else return false;
    }
    doc.saved = version;
    doc.encoding = encoding;
    this.changed();
    this.onCursor();
    this.onSaved(doc.path);
    return true;
  }

  /** Premier caractère que l'encodage du fichier ne sait pas écrire. */
  private missing({ model }: Doc): { char: string; line: number } | undefined {
    const found = missing(model.getValue());
    return found && { char: found.char, line: model.getPositionAt(found.index).lineNumber };
  }

  /** Encodage du fichier affiché ; absent si aucun ne l'est. */
  get encoding(): { value?: Encoding } | undefined {
    const doc = this.current.active?.doc;
    return doc && { value: doc.encoding };
  }

  /** Enregistre aussitôt le fichier affiché dans un autre encodage. */
  async setEncoding(encoding?: Encoding): Promise<void> {
    const doc = this.current.active?.doc;
    if (!doc || doc.encoding === encoding) return;
    if (isUntitled(doc.path)) return toast(tr`Enregistrez d’abord ce fichier`, 'error');
    if (doc.readOnly) return toast(tr`Ce fichier est hors des dossiers ouverts`, 'error');
    const lost = encoding && this.missing(doc);
    if (lost) return toast(tr`« ${lost.char} », ligne ${lost.line}, n’existe pas en Windows-1252`, 'error');
    const before = doc.encoding;
    doc.encoding = encoding;
    if (!(await this.save(doc))) doc.encoding = before;
    this.onCursor();
  }

  /** Demande où ranger un nouveau fichier, l'écrit, et met le vrai fichier à sa place. Rien si l'utilisateur renonce. */
  private async saveNew(doc: Doc): Promise<Doc | undefined> {
    for (let value = doc.folder ?? ''; ; ) {
      const answer = await ask(tr`Enregistrer « ${titleOf(doc.path)} » sous (chemin dans ${workspace.folders.length > 1 ? tr`« ${workspace.folders[0].name} », ou chemin complet` : tr`le projet`})`, value);
      if (answer === null || doc.model.isDisposed()) return;
      value = answer.trim();
      const name = (onWindows() ? withSlashes(value) : value).replace(/^\.\//, '');
      if (!name || name.endsWith('/')) {
        toast(tr`Donnez un nom au fichier`, 'error');
        continue;
      }
      const path = isAbsolute(name) ? name : `${workspace.root}/${name}`;
      try {
        // Refuse un nom déjà pris : aucun fichier n'est écrasé.
        await api.createEntry(path, false);
      } catch (e) {
        toast(cleanError(e), 'error');
        continue;
      }
      const next = await this.replace(doc, path);
      await this.save(next);
      return next;
    }
  }

  /** `named` : seulement les fichiers qui ont un nom, sans rien demander ; pour un lancement de test ou de tâche. */
  async saveAll(named = false): Promise<void> {
    for (const d of [...this.docs.values()].filter((d) => this.isDirty(d) && !(named && isUntitled(d.path)))) await this.save(d);
  }

  async requestClose(tab = this.current.active, group = this.current, discard = false): Promise<void> {
    if (tab) await this.requestCloseAll([tab], group, discard);
  }

  /** Ferme des onglets d'un même côté, avec une seule question pour tous. Annuler n'en ferme aucun. */
  async requestCloseAll(tabs: Tab[], group: Group, discard = false): Promise<void> {
    const closing = new Set(tabs);
    // Encore ouvert ailleurs, de l'autre côté ou dans sa comparaison : rien n'est perdu.
    const elsewhere = (doc: Doc) => this.groups.some((g) => g.tabs.some((t) => editedIn(t) === doc && !(g === group && closing.has(t))));
    const dirty = discard ? [] : tabs.filter((t, i) => {
      const doc = editedIn(t);
      return doc && this.isDirty(doc) && !elsewhere(doc) && tabs.findIndex((x) => editedIn(x) === doc) === i;
    });
    if (dirty.length) {
      const names = dirty.map((t) => tr`« ${titleOf(t.path)} »`);
      const choice = dirty.length === 1
        ? await api.confirm(tr`Enregistrer ${names[0]} ?`, tr`Ses modifications seront perdues sinon.`, [tr`Enregistrer`, tr`Ne pas enregistrer`, tr`Annuler`])
        : await api.confirm(tr`Enregistrer ${dirty.length} fichiers ?`, tr`Leurs modifications seront perdues sinon : ${names.slice(0, 10).join(', ')}${names.length > 10 ? '…' : ''}`, [tr`Tout enregistrer`, tr`Ne pas enregistrer`, tr`Annuler`]);
      if (choice === 2) return;
      if (choice === 0) {
        for (const tab of dirty) {
          let doc: Doc | undefined = editedIn(tab)!;
          if (isUntitled(doc.path)) {
            // Le vrai fichier prend la place du nouveau, dans un autre onglet.
            doc = await this.saveNew(doc);
            const saved = doc && group.tabs.find((t) => t.doc === doc);
            if (saved) closing.delete(tab), closing.add(saved);
            const preview = group.tabs.find((t) => t.preview && t.preview === doc);
            if (preview && tabs.some((t) => t.preview === tab.doc)) closing.add(preview);
          } else await this.save(doc);
          if (!doc || this.isDirty(doc)) return;
        }
      }
    }
    // L'onglet affiché en dernier : ses voisins ne défilent pas à l'écran.
    const { active } = group;
    for (const tab of closing) if (tab !== active) this.close(tab, group);
    if (active && closing.has(active)) this.close(active, group);
  }

  private close(tab: Tab, group: Group): void {
    if (!group.tabs.includes(tab)) return;
    group.remove(tab);
    const doc = tab.doc ?? tab.preview;
    if (doc) this.release(doc);
    this.disposeDiff(tab);
    disposeMerge(tab.merge);
    tab.response?.dispose();
    this.settle();
    this.changed();
  }

  /** Ferme les onglets d'un dossier qu'on retire. Faux si l'utilisateur en garde un. */
  async closeFolder(root: string): Promise<boolean> {
    for (const g of [...this.groups]) {
      for (const tab of g.tabs.filter((t) => t.path.startsWith(`${root}/`))) {
        await this.requestClose(tab, g);
        if (g.tabs.includes(tab)) return false;
      }
    }
    return true;
  }

  /** Un dossier a été ajouté ou retiré : ses fichiers ouverts deviennent modifiables, ou ne le sont plus. */
  foldersChanged(): void {
    for (const doc of this.docs.values()) {
      if (isUntitled(doc.path)) {
        if (doc.folder && isAbsolute(doc.folder) && !folderOf(doc.folder)) doc.folder = '';
      } else doc.readOnly = isReadOnly(doc.path);
    }
    for (const g of this.groups) {
      if (g.active?.doc) g.editor.updateOptions({ readOnly: g.active.doc.readOnly });
      g.lockDiff();
      g.renderTabs();
    }
  }

  closeAll(): void {
    for (const g of this.groups) {
      const responses = g.tabs.map((t) => t.response);
      g.active = undefined;
      g.tabs = [];
      g.show(undefined);
      for (const r of responses) r?.dispose();
    }
    this.settle();
    this.docs.clear();
    for (const m of monaco.editor.getModels()) m.dispose();
    this.breakpoints.clear();
    this.bookmarks.clear();
    this.exceptions.clear();
    chosenLanguages.clear();
    this.changed();
  }

  /** Suit un renommage dans l'explorateur, dossiers compris. */
  async renamed(from: string, to: string): Promise<void> {
    this.bookmarks.renamed(from, to);
    for (const doc of [...this.docs.values()].filter((d) => d.path === from || d.path.startsWith(`${from}/`))) {
      await this.replace(doc, to + doc.path.slice(from.length));
    }
    // Les fichiers fermés aussi gardent leur choix.
    for (const path of [...chosenLanguages.keys()].filter((p) => p === from || p.startsWith(`${from}/`))) this.moveLanguage(path, to + path.slice(from.length));
    this.changed();
  }

  /** Met un autre fichier à la place d'un document dans tous ses onglets, avec son texte non enregistré. */
  private async replace(doc: Doc, path: string): Promise<Doc> {
    this.moveLanguage(doc.path, path);
    const next = await this.document(path);
    if (isAscii(next.model.getValue())) next.encoding = doc.encoding;
    if (this.isDirty(doc)) next.model.setValue(doc.model.getValue());
    const tabs = this.groups.flatMap((g) => g.tabs.filter((t) => (editedIn(t) ?? t.preview) === doc).map((tab) => ({ g, tab })));
    for (const { g, tab } of tabs) {
      g.saveView();
      const wasActive = tab === g.active;
      const focused = g.editor.hasTextFocus();
      const at = g.tabs.indexOf(tab);
      g.remove(tab, false);
      const added = g.add(tab.preview ? { key: previewKey(path), path, preview: next, at: tab.at } : { key: path, path, doc: next, view: tab.view }, at);
      if (wasActive) g.show(added);
      // Changer de texte fait perdre le curseur : on doit pouvoir continuer à écrire.
      if (focused) g.editor.focus();
      disposeMerge(tab.merge);
      // Git ne compare plus ce nom : le fichier prend la place de sa comparaison.
      tab.diff?.original.dispose();
    }
    for (const tab of this.groups.flatMap((g) => g.tabs).filter((t) => t.response && t.path === doc.path)) Object.assign(tab, { path, key: responseKey(path) });
    this.release(doc);
    return next;
  }

  private async reload(doc: Doc, onlyIfClean = false, read?: FileData): Promise<void> {
    const { text, mtime, encoding } = read ?? (await api.readFile(doc.path));
    const { model } = doc;
    // L'utilisateur a pu taper pendant la lecture.
    if (model.isDisposed() || (onlyIfClean && this.isDirty(doc))) return;
    doc.mtime = mtime;
    if (model.getValue() !== text) replaceText(model, text);
    doc.saved = model.getAlternativeVersionId();
    // Sans accent, le fichier ne dit plus son encodage : garder celui qu'il avait.
    if (!isAscii(text)) doc.encoding = encoding;
    this.changed();
    this.onCursor();
  }

  /** Modifications externes : recharge les fichiers intacts, laisse les autres au contrôle de conflit. */
  async externalChange(paths: string[]): Promise<void> {
    const changed = new Set(paths);
    for (const g of this.groups) g.preview.filesChanged(paths);
    if (paths.some((p) => basename(p) === '.editorconfig')) await this.restyle();
    for (const d of [...this.docs.values()]) if (changed.has(d.path) && !this.isDirty(d)) await this.reload(d, true).catch(() => {});
  }

  /** Textes modifiés et pas encore enregistrés, par chemin ; sans les nouveaux fichiers, qui n'en ont pas. */
  unsaved(): Record<string, string> {
    return Object.fromEntries([...this.docs.values()].filter((d) => this.isDirty(d) && !isUntitled(d.path)).map((d) => [d.path, d.model.getValue()]));
  }

  /** Modifie un fichier ouvert sans l'enregistrer ; Ctrl+Z annule. */
  edit(path: string, edits: Edit[]): void {
    const { model } = this.docs.get(path)!;
    model.pushStackElement();
    model.pushEditOperations([], edits.map((e) => ({ range: monaco.Range.fromPositions(model.getPositionAt(e.start), model.getPositionAt(e.end)), text: e.text })), () => null);
    model.pushStackElement();
  }

  // ---- points d'arrêt ----
  toggleBreakpoint(line = this.editor.getPosition()?.lineNumber): void {
    const path = this.path;
    if (!path || !line || !languageOf(path)) return;
    const list = this.breakpoints.get(path) ?? [];
    const i = list.findIndex((b) => b.line === line);
    if (i >= 0) list.splice(i, 1);
    else list.push({ line });
    this.breakpoints.set(path, list);
    this.renderBreakpoints();
    this.onBreakpoints(path);
  }

  /** Règle d'un point d'arrêt, créé au besoin : condition, passages comptés, message. */
  async editBreakpoint(line: number): Promise<void> {
    const path = this.path;
    if (!path || !languageOf(path)) return;
    const old = this.breakpoints.get(path)?.find((b) => b.line === line);
    const always = 'always';
    const choice = await pick(tr`Point d’arrêt, ligne ${line}`, [
      { value: 'condition', label: tr`S’arrêter si…`, detail: old?.condition },
      { value: 'hitCondition', label: tr`S’arrêter au N-ième passage…`, detail: old?.hitCondition },
      { value: 'logMessage', label: tr`Écrire un message, sans s’arrêter…`, detail: old?.logMessage },
      ...(old?.condition || old?.hitCondition || old?.logMessage ? [{ value: always, label: tr`Toujours s’arrêter` }] : []),
    ]) as keyof BreakpointRule | typeof always | null;
    if (!choice) return;
    let rule: BreakpointRule = { condition: undefined, hitCondition: undefined, logMessage: undefined };
    if (choice !== always) {
      const label = {
        condition: tr`Condition d’arrêt (vide : toujours)`,
        hitCondition: tr`Passage : 3 (le troisième), >=3 (dès le troisième), %3 (un sur trois) ; vide : tous`,
        logMessage: tr`Message ; {expression} montre une valeur. Vide : s’arrêter`,
      }[choice];
      const typed = (await ask(label, old?.[choice]))?.trim();
      if (typed === undefined) return;
      if (choice === 'hitCondition' && typed && !HIT_CONDITION.test(typed)) return toast(tr`« ${typed} » n’est pas un nombre de passages : écrivez par exemple 3, >=3 ou %3`, 'error');
      rule = { [choice]: typed || undefined };
    }
    // Le point d'arrêt a pu bouger ou partir pendant la saisie.
    const list = this.breakpoints.get(path) ?? [];
    const bp = old && list.includes(old) ? old : list.find((b) => b.line === line);
    if (bp) Object.assign(bp, rule);
    else list.push({ line, ...rule });
    this.breakpoints.set(path, list);
    this.renderBreakpoints();
    this.onBreakpoints(path);
  }

  renderBreakpoints(): void {
    for (const g of this.groups) g.renderBreakpoints();
    this.onSession();
  }

  async showStopped(at: { path: string; line: number } | undefined): Promise<void> {
    this.stoppedAt = at;
    if (at) {
      // Déjà visible d'un côté : inutile de l'ouvrir aussi de l'autre.
      const visible = this.path === at.path ? undefined : this.groups.find((g) => g.path === at.path);
      if (visible) this.focus(visible);
      await this.open(at.path, { line: at.line });
    }
    for (const g of this.groups) g.renderStopped();
  }

  action(id: string): void {
    const { active } = this.current;
    const editor = active?.diff?.doc ? this.current.diffEditorAt('modified') : this.editor;
    editor.focus();
    // « getAction » ne connaît pas les actions de navigation : définition, références, implémentation, type.
    editor.trigger('triskell', id, null);
  }
}
