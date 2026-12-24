import * as monaco from 'monaco-editor';
import type { Breakpoints } from '../shared/dap';
import { BUILTIN, COLOR_KEYS, SYNTAX_KEYS } from '../shared/themes';
import type { Edit } from '../shared/search';
import type { Session } from '../shared/types';
import { api, basename, languageOf, relative, workspace } from './context';
import { ask, attempt, cleanError, h, icon, iconButton, toast } from './ui';

(self as any).MonacoEnvironment = { getWorker: (_: string, label: string) => new Worker(label === 'json' ? 'json.worker.js' : 'editor.worker.js') };

for (const [id, extensions] of Object.entries({ perl: ['.t', '.psgi', '.pod'], go: ['.go'], ini: ['.toml', '.cfg'] })) {
  monaco.languages.register({ id, extensions });
}
monaco.languages.register({ id: 'go-mod', filenames: ['go.mod', 'go.sum', 'go.work'] });
// Coloration seule pour ces langages : leurs modules d'analyse ne sont pas embarqués.
for (const d of [monaco.typescript.typescriptDefaults, monaco.typescript.javascriptDefaults, monaco.css.cssDefaults, monaco.css.scssDefaults, monaco.css.lessDefaults,
  monaco.html.htmlDefaults, monaco.html.handlebarDefaults, monaco.html.razorDefaults]) d.setModeConfiguration({});

/** Décrit settings.json : complétion des clés et sélecteur de couleur pour les thèmes. */
const colors = (keys: readonly string[]) => ({ type: 'object', additionalProperties: false, properties: Object.fromEntries(keys.map((k) => [k, { type: 'string', format: 'color-hex' }])) });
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
        theme: { type: 'string', description: '« auto », un thème intégré ou une clé de « themes »', examples: ['auto', ...Object.keys(BUILTIN)] },
        themes: { type: 'object', additionalProperties: { type: 'object', additionalProperties: false, properties: { label: { type: 'string' }, extends: { type: 'string', examples: Object.keys(BUILTIN) }, colors: colors(COLOR_KEYS), syntax: colors(SYNTAX_KEYS) } } },
        tools: { type: 'object' }, lsp: { type: 'object' }, perlInclude: { type: 'array', items: { type: 'string' } }, launch: { type: 'array' },
      },
    },
  }],
});

interface Tab {
  key: string;
  path: string;
  model?: monaco.editor.ITextModel;
  diff?: { original: monaco.editor.ITextModel; modified: monaco.editor.ITextModel; title: string; toolbar?: HTMLElement };
  view?: monaco.editor.ICodeEditorViewState | null;
  saved: number;
  mtime: number;
  readOnly: boolean;
}

export interface Position {
  line: number;
  column?: number;
}

export class EditorArea {
  readonly element: HTMLElement;
  readonly editor: monaco.editor.IStandaloneCodeEditor;
  readonly breakpoints: Breakpoints = new Map();
  onActive: (path: string | null) => void = () => {};
  onBreakpoints: (path: string) => void = () => {};
  onSaved: (path: string) => void = () => {};
  /** Onglets, curseur, défilement, texte ou points d'arrêt : la session a changé. */
  onSession: () => void = () => {};
  formatter: (model: monaco.editor.ITextModel) => Promise<void> = async () => {};

  private readonly diffEditor: monaco.editor.IStandaloneDiffEditor;
  private readonly tabBar = h('div', { class: 'tabs', role: 'tablist' });
  // monaco-component : les menus de Monaco s'attachent ici, hors de .monaco-editor, et y prennent leurs couleurs.
  private readonly codeHost = h('div', { class: 'editor-host monaco-component' });
  private readonly diffBar = h('div', { class: 'diff-bar', hidden: true });
  private readonly diffHost = h('div', { class: 'editor-host monaco-component', hidden: true });
  private readonly empty = h('div', { class: 'empty' });
  private tabs: Tab[] = [];
  private active?: Tab;
  private bpDecorations: monaco.editor.IEditorDecorationsCollection;
  private currentLine: monaco.editor.IEditorDecorationsCollection;
  private stoppedAt?: { path: string; line: number };
  private opening = new Map<string, Promise<Tab>>();

  constructor() {
    const options: monaco.editor.IEditorOptions = {
      automaticLayout: true,
      glyphMargin: true,
      minimap: { enabled: true },
      scrollBeyondLastLine: false,
      smoothScrolling: true,
      bracketPairColorization: { enabled: true },
      stickyScroll: { enabled: true },
      fixedOverflowWidgets: true,
    };
    this.editor = monaco.editor.create(this.codeHost, { ...options, model: null });
    this.diffEditor = monaco.editor.createDiffEditor(this.diffHost, { ...options, readOnly: true, originalEditable: false });
    this.diffEditor.getModifiedEditor().onDidChangeCursorPosition(() => this.onDiffCursor());
    this.bpDecorations = this.editor.createDecorationsCollection();
    this.currentLine = this.editor.createDecorationsCollection();
    this.element = h('main', { class: 'editor-area' }, this.tabBar, this.codeHost, this.diffBar, this.diffHost, this.empty);
    this.empty.append(
      h('h1', {}, 'Triskell'),
      h('p', {}, 'Ctrl+P pour ouvrir un fichier, Ctrl+Maj+P pour toutes les commandes.'),
    );

    this.editor.onMouseDown((e) => {
      if (e.target.type !== monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN || !e.target.position) return;
      const line = e.target.position.lineNumber;
      if (e.event.shiftKey || e.event.rightButton) void this.editCondition(line);
      else this.toggleBreakpoint(line);
    });
    this.editor.onDidChangeModelContent(() => this.trackBreakpoints());
    this.editor.onDidChangeCursorPosition(() => this.onSession());
    this.editor.onDidScrollChange(() => this.onSession());
    monaco.editor.registerEditorOpener({
      openCodeEditor: async (_source, resource, target) => {
        if (resource.scheme !== 'file') return false;
        const at = target && ('startLineNumber' in target ? { line: target.startLineNumber, column: target.startColumn } : { line: target.lineNumber, column: target.column });
        await attempt(() => this.open(resource.fsPath, at));
        return true;
      },
    });
    this.show(undefined);
  }

  get path(): string | null {
    return this.active?.model ? this.active.path : null;
  }
  get openPaths(): string[] {
    return this.tabs.filter((t) => t.model).map((t) => t.path);
  }
  get dirtyCount(): number {
    return this.tabs.filter((t) => this.isDirty(t)).length;
  }

  setFontSize(fontSize: number): void {
    const options = { fontSize, fontFamily: "'JetBrains Mono', 'Fira Code', 'DejaVu Sans Mono', monospace" };
    this.editor.updateOptions(options);
    this.diffEditor.updateOptions(options);
  }

  applySettings(): void {
    const { tabSize } = workspace.settings;
    for (const t of this.tabs) t.model?.updateOptions({ tabSize });
  }

  /** Modèle partagé avec les serveurs de langage ; chargé depuis le disque au besoin. */
  async ensureModel(uri: monaco.Uri): Promise<monaco.editor.ITextModel> {
    const existing = monaco.editor.getModel(uri);
    if (existing) return existing;
    const { text } = await api.readFile(uri.fsPath);
    return monaco.editor.getModel(uri) ?? this.createModel(uri, text);
  }

  private createModel(uri: monaco.Uri, text: string): monaco.editor.ITextModel {
    const model = monaco.editor.createModel(text, undefined, uri);
    if (model.getLanguageId() === 'plaintext' && /^#!.*\b(python|perl)/.test(text)) {
      monaco.editor.setModelLanguage(model, /^#!.*perl/.test(text) ? 'perl' : 'python');
    }
    const go = languageOf(uri.fsPath) === 'go';
    model.updateOptions({ tabSize: workspace.settings.tabSize, insertSpaces: !go });
    if (!go) model.detectIndentation(true, workspace.settings.tabSize);
    return model;
  }

  async open(path: string, at?: Position): Promise<void> {
    const tab = await this.load(path);
    this.show(tab);
    if (at) {
      const position = { lineNumber: at.line, column: at.column ?? 1 };
      this.editor.setPosition(position);
      this.editor.revealPositionInCenterIfOutsideViewport(position);
    }
    this.editor.focus();
  }

  /** Ajoute l'onglet sans l'afficher. */
  load(path: string): Promise<Tab> {
    const existing = this.tabs.find((t) => t.key === path);
    if (existing) return Promise.resolve(existing);
    let pending = this.opening.get(path);
    if (!pending) {
      pending = this.createTab(path).finally(() => this.opening.delete(path));
      this.opening.set(path, pending);
    }
    return pending;
  }

  private async createTab(path: string, unsaved?: { text: string; mtime: number }): Promise<Tab> {
    const { text, mtime } = await api.readFile(path).catch((e) => {
      if (unsaved) return { text: '', mtime: unsaved.mtime };
      throw e;
    });
    const uri = monaco.Uri.file(path);
    let model = monaco.editor.getModel(uri);
    if (!model) model = this.createModel(uri, text);
    else if (model.getValue() !== text) model.setValue(text);
    const tab: Tab = {
      key: path,
      path,
      model,
      saved: model.getAlternativeVersionId(),
      mtime,
      readOnly: !path.startsWith(`${workspace.root}/`) && !path.endsWith('/triskell/settings.json'),
    };
    model.onDidChangeContent(() => this.renderTabs());
    if (unsaved && unsaved.text !== model.getValue()) {
      // Annuler (Ctrl+Z) ramène au texte du disque ; la date d'origine fait signaler un conflit s'il a changé entre-temps.
      model.pushEditOperations([], [{ range: model.getFullModelRange(), text: unsaved.text }], () => null);
      model.pushStackElement();
      tab.mtime = unsaved.mtime;
    }
    this.tabs.push(tab);
    this.renderTabs();
    return tab;
  }

  session(): Session {
    return {
      tabs: this.tabs.filter((t) => t.model).map((t) => ({
        path: t.path,
        view: (t === this.active ? this.editor.saveViewState() : t.view) ?? undefined,
        unsaved: this.isDirty(t) ? { text: t.model!.getValue(), mtime: t.mtime } : undefined,
      })),
      active: this.path ?? undefined,
      breakpoints: [...this.breakpoints].flatMap(([path, list]) => list.map(({ line, condition }) => ({ path, line, condition }))),
    };
  }

  /** Rouvre les onglets ; rend les chemins dont le texte n'était pas enregistré. */
  async restore(session: Session): Promise<string[]> {
    const recovered: string[] = [];
    for (const { path, line, condition } of session.breakpoints) this.breakpoints.set(path, [...(this.breakpoints.get(path) ?? []), { line, condition }]);
    for (const { path, view, unsaved } of session.tabs) {
      // Un fichier supprimé depuis ne revient que s'il portait du texte à sauver.
      const tab = await (unsaved ? this.createTab(path, unsaved) : this.load(path)).catch(() => undefined);
      if (!tab) continue;
      tab.view = view as Tab['view'];
      if (unsaved && this.isDirty(tab)) recovered.push(path);
    }
    const active = this.tabs.find((t) => t.path === session.active) ?? this.tabs[0];
    if (active) this.show(active);
    for (const path of this.breakpoints.keys()) this.onBreakpoints(path);
    return recovered;
  }

  /** Textes modifiés et pas encore enregistrés, par chemin. */
  unsaved(): Record<string, string> {
    return Object.fromEntries(this.tabs.filter((t) => this.isDirty(t)).map((t) => [t.path, t.model!.getValue()]));
  }

  /** Modifie un fichier ouvert sans l'enregistrer ; Ctrl+Z annule. */
  edit(path: string, edits: Edit[]): void {
    const { model } = this.tabs.find((t) => t.model && t.path === path)!;
    model!.pushStackElement();
    model!.pushEditOperations([], edits.map((e) => ({ range: monaco.Range.fromPositions(model!.getPositionAt(e.start), model!.getPositionAt(e.end)), text: e.text })), () => null);
    model!.pushStackElement();
  }

  /** Ligne du curseur dans la version modifiée de la comparaison affichée. */
  get diffLine(): number {
    return this.diffEditor.getModifiedEditor().getPosition()?.lineNumber ?? 1;
  }
  onDiffCursor: () => void = () => {};
  revealDiffLine(line: number): void {
    const editor = this.diffEditor.getModifiedEditor();
    editor.setPosition({ lineNumber: Math.max(1, line), column: 1 });
    editor.revealLineInCenter(Math.max(1, line));
  }
  isActive = (key: string) => this.active?.key === key;
  closeDiff = (key: string) => this.close(key);

  /** Rend la clé de l'onglet ; une comparaison déjà ouverte sur le même sujet est remplacée. */
  openDiff(path: string, title: string, original: string, modified: string, toolbar?: HTMLElement): string {
    const key = `diff:${path}:${title}`;
    this.close(key, true);
    const language = monaco.languages.getLanguages().find((l) => l.extensions?.some((e) => path.endsWith(e)))?.id;
    const tab: Tab = {
      key,
      path,
      diff: { title, toolbar, original: monaco.editor.createModel(original, language), modified: monaco.editor.createModel(modified, language) },
      saved: 0,
      mtime: 0,
      readOnly: true,
    };
    this.tabs.push(tab);
    this.show(tab);
    return key;
  }

  private show(tab: Tab | undefined): void {
    if (this.active?.model) this.active.view = this.editor.saveViewState();
    this.active = tab;
    this.codeHost.hidden = !tab?.model;
    this.diffHost.hidden = !tab?.diff;
    this.empty.hidden = !!tab;
    this.diffBar.hidden = !tab?.diff?.toolbar;
    this.diffBar.replaceChildren(...(tab?.diff?.toolbar ? [tab.diff.toolbar] : []));
    this.diffEditor.setModel(tab?.diff ?? null);
    this.editor.setModel(tab?.model ?? null);
    if (tab?.model) {
      this.editor.updateOptions({ readOnly: tab.readOnly });
      if (tab.view) this.editor.restoreViewState(tab.view);
    }
    this.renderTabs();
    this.renderBreakpoints();
    this.renderStopped();
    this.onActive(this.path);
  }

  private isDirty(tab: Tab): boolean {
    return !!tab.model && tab.model.getAlternativeVersionId() !== tab.saved;
  }

  private renderTabs(): void {
    this.tabBar.replaceChildren(
      ...this.tabs.map((t) =>
        h('div', {
          class: `tab ${t === this.active ? 'active' : ''} ${this.isDirty(t) ? 'dirty' : ''}`,
          role: 'tab',
          ariaSelected: String(t === this.active),
          title: relative(t.path),
          onmousedown: (e: MouseEvent) => (e.button === 1 ? void this.requestClose(t.key) : this.show(t)),
        },
          t.readOnly && t.model && icon('lock'),
          h('span', {}, t.diff?.title ?? basename(t.path)),
          h('span', { class: 'dot', title: 'Non enregistré' }),
          h('span', { onmousedown: (e: MouseEvent) => e.stopPropagation() }, iconButton('close', 'Fermer', () => void this.requestClose(t.key))),
        ),
      ),
    );
    this.tabBar.querySelector('.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    void api.setDirty(this.dirtyCount);
    this.onSession();
  }

  async save(tab = this.active): Promise<void> {
    if (!tab?.model || tab.readOnly) return;
    if (workspace.settings.formatOnSave) await this.formatter(tab.model).catch((e) => toast(cleanError(e), 'error'));
    const { model } = tab;
    const version = model.getAlternativeVersionId();
    try {
      tab.mtime = await api.writeFile(tab.path, model.getValue(), tab.mtime);
    } catch (e) {
      if (!cleanError(e).includes('CONFLICT')) return toast(cleanError(e), 'error');
      const choice = await api.confirm(
        `« ${basename(tab.path)} » a changé sur le disque`,
        'Le fichier a été modifié par un autre programme depuis son ouverture.',
        ['Garder ma version', 'Prendre celle du disque', 'Annuler'],
      );
      if (choice === 0) tab.mtime = await api.writeFile(tab.path, model.getValue());
      else if (choice === 1) return void (await this.reload(tab));
      else return;
    }
    tab.saved = version;
    this.renderTabs();
    this.onSaved(tab.path);
  }

  async saveAll(): Promise<void> {
    for (const t of this.tabs.filter((t) => this.isDirty(t))) await this.save(t);
  }

  async requestClose(key = this.active?.key): Promise<void> {
    const tab = this.tabs.find((t) => t.key === key);
    if (!tab) return;
    if (this.isDirty(tab)) {
      const choice = await api.confirm(`Enregistrer « ${basename(tab.path)} » ?`, 'Ses modifications seront perdues sinon.', ['Enregistrer', 'Ne pas enregistrer', 'Annuler']);
      if (choice === 2) return;
      if (choice === 0) {
        await this.save(tab);
        if (this.isDirty(tab)) return;
      }
    }
    this.close(tab.key);
  }

  private close(key: string, silent = false): void {
    const i = this.tabs.findIndex((t) => t.key === key);
    if (i < 0) return;
    const [tab] = this.tabs.splice(i, 1);
    if (tab === this.active) {
      this.active = undefined;
      this.editor.setModel(null);
      this.diffEditor.setModel(null);
      if (!silent) this.show(this.tabs[Math.min(i, this.tabs.length - 1)]);
    } else this.renderTabs();
    tab.model?.dispose();
    tab.diff?.original.dispose();
    tab.diff?.modified.dispose();
  }

  closeAll(): void {
    for (const t of [...this.tabs]) this.close(t.key);
    for (const m of monaco.editor.getModels()) m.dispose();
    this.breakpoints.clear();
  }

  /** Suit un renommage dans l'explorateur, dossiers compris. */
  async renamed(from: string, to: string): Promise<void> {
    for (const tab of this.tabs.filter((t) => t.model && (t.path === from || t.path.startsWith(`${from}/`)))) {
      const text = this.isDirty(tab) ? tab.model!.getValue() : null;
      const wasActive = tab === this.active;
      const path = to + tab.path.slice(from.length);
      this.close(tab.key);
      const next = await this.load(path);
      if (text !== null) next.model!.setValue(text);
      if (wasActive) this.show(next);
    }
  }

  private async reload(tab: Tab, onlyIfClean = false): Promise<void> {
    const { text, mtime } = await api.readFile(tab.path);
    // L'utilisateur a pu taper pendant la lecture.
    if (tab.model!.isDisposed() || (onlyIfClean && this.isDirty(tab))) return;
    tab.mtime = mtime;
    if (tab.model!.getValue() !== text) {
      tab.model!.pushEditOperations([], [{ range: tab.model!.getFullModelRange(), text }], () => null);
    }
    tab.saved = tab.model!.getAlternativeVersionId();
    this.renderTabs();
  }

  /** Modifications externes : recharge les onglets intacts, laisse les autres au contrôle de conflit. */
  async externalChange(paths: string[]): Promise<void> {
    const changed = new Set(paths);
    for (const t of this.tabs) if (t.model && changed.has(t.path) && !this.isDirty(t)) await this.reload(t, true).catch(() => {});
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

  private async editCondition(line: number): Promise<void> {
    const path = this.path;
    if (!path || !languageOf(path)) return;
    const list = this.breakpoints.get(path) ?? [];
    const bp = list.find((b) => b.line === line);
    const condition = await ask('Condition d’arrêt (vide : toujours)', bp?.condition);
    if (condition === null) return;
    if (bp) bp.condition = condition || undefined;
    else list.push({ line, condition: condition || undefined });
    this.breakpoints.set(path, list);
    this.renderBreakpoints();
    this.onBreakpoints(path);
  }

  renderBreakpoints(): void {
    this.onSession();
    const list = (this.path && this.breakpoints.get(this.path)) || [];
    this.bpDecorations.set(
      list.map((b) => ({
        range: new monaco.Range(b.line, 1, b.line, 1),
        options: {
          glyphMarginClassName: `bp ${b.condition ? 'bp-condition' : ''} ${b.verified === false ? 'bp-unverified' : ''}`,
          glyphMarginHoverMessage: { value: b.condition ? `Arrêt si : \`${b.condition}\`` : 'Point d’arrêt (Maj+clic : condition)' },
          stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
        },
      })),
    );
  }

  /** Les points d'arrêt suivent leur ligne pendant l'édition. */
  private trackBreakpoints(): void {
    const list = this.breakpoints.get(this.path ?? '');
    if (!list?.length) return;
    this.bpDecorations.getRanges().forEach((r, i) => list[i] && (list[i].line = r.startLineNumber));
    const seen = new Set<number>();
    const unique = list.filter((b) => !seen.has(b.line) && seen.add(b.line));
    if (unique.length !== list.length) {
      this.breakpoints.set(this.path!, unique);
      this.renderBreakpoints();
    }
  }

  async showStopped(at: { path: string; line: number } | undefined): Promise<void> {
    this.stoppedAt = at;
    if (at) await this.open(at.path, { line: at.line });
    this.renderStopped();
  }

  private renderStopped(): void {
    const at = this.stoppedAt;
    this.currentLine.set(
      at && at.path === this.path
        ? [{ range: new monaco.Range(at.line, 1, at.line, 1), options: { isWholeLine: true, className: 'debug-line', glyphMarginClassName: 'debug-arrow' } }]
        : [],
    );
  }

  action(id: string): void {
    this.editor.focus();
    void this.editor.getAction(id)?.run();
  }
}
