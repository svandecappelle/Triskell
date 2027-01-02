/** Un côté de l'éditeur : ses onglets, son éditeur et sa comparaison. Les documents appartiennent à EditorArea. */
import * as monaco from 'monaco-editor';
import { folderOf, isUntitled, languageOf, shownPath, titleOf } from './context';
import type { EditorArea } from './editor';
import { HttpPane, type HttpRun } from './http';
import { MarkdownPreview } from './markdown';
import { type Merge, MergePanes } from './merge';
import { keepQuickFix } from './quick-fix';
import { attempt, contextMenu, h, icon, iconButton } from './ui';
import { describeRule } from '../shared/dap';
import type { FileStyle } from '../shared/editorconfig';
import type { Encoding } from '../shared/encoding';
import type { LineChoice } from '../shared/hunk-lines';
import { tr } from '../shared/i18n';

/** Fichier ouvert, partagé par tous ses onglets. */
export interface Doc {
  path: string;
  model: monaco.editor.ITextModel;
  saved: number;
  mtime: number;
  readOnly: boolean;
  /** Celui du fichier sur le disque ; absent : UTF-8. */
  encoding?: Encoding;
  /** Demandé par le « .editorconfig » du projet. */
  style: FileStyle;
  /** Nouveau fichier : dossier proposé à l'enregistrement. */
  folder?: string;
}
export interface Tab {
  key: string;
  path: string;
  doc?: Doc;
  /** `doc` : le côté droit est ce fichier, qui s'y modifie ; sinon, un texte à lire. */
  diff?: { original: monaco.editor.ITextModel; modified: monaco.editor.ITextModel; title: string; toolbar?: HTMLElement; doc?: Doc };
  /** Fichier en conflit, montré entre ses deux versions. */
  merge?: Merge;
  /** Aperçu mis en forme de ce fichier Markdown ; `at` : son défilement, ou l'ancre à montrer. */
  preview?: Doc;
  at?: number | string;
  /** Réponse à la dernière requête envoyée depuis ce fichier .http, ou aux appels d'un fichier .hurl. */
  response?: HttpRun;
  /** Curseur et défilement, propres à chaque côté. */
  view?: monaco.editor.ICodeEditorViewState | null;
}

/** Fichier que cet onglet permet de modifier. */
export const editedIn = (t?: Tab): Doc | undefined => t?.doc ?? t?.diff?.doc;

export const isMarkdown = (doc: Doc) => doc.model.getLanguageId() === 'markdown';
export const previewKey = (path: string) => `aperçu:${path}`;
export const responseKey = (path: string) => `réponse:${path}`;
export const tabTitle = (t: Tab) => t.diff?.title ?? (t.preview ? tr`Aperçu : ${titleOf(t.path)}` : t.response ? tr`Réponse : ${titleOf(t.path)}` : `${titleOf(t.path)}${t.merge ? tr` (conflit)` : ''}`);

export class Group {
  readonly element: HTMLElement;
  readonly editor: monaco.editor.IStandaloneCodeEditor;
  readonly diffEditor: monaco.editor.IStandaloneDiffEditor;
  readonly panes: MergePanes;
  readonly preview = new MarkdownPreview();
  readonly response = new HttpPane();
  tabs: Tab[] = [];
  active?: Tab;
  /** Côté de la comparaison utilisé en dernier. */
  diffSide: LineChoice['side'] = 'modified';
  private readonly tabBar = h('div', { class: 'tabs', role: 'tablist' });
  private readonly splitButton = iconButton('split-horizontal', tr`Partager l’éditeur en deux (Ctrl+\\)`, () => (this.area.focus(this), this.area.split()));
  private readonly previewButton = iconButton('open-preview', tr`Aperçu Markdown à côté : afficher ou fermer (Ctrl+Maj+M)`, () => this.togglePreview());
  private readonly sourceButton = iconButton('go-to-file', tr`Revenir au texte Markdown (Ctrl+Maj+M)`, () => this.togglePreview());
  // monaco-component : les menus de Monaco s'attachent ici, hors de .monaco-editor, et y prennent leurs couleurs.
  private readonly codeHost = h('div', { class: 'editor-host monaco-component' });
  /** Auteur de chaque ligne, à gauche du code et hors de l'éditeur ; rempli par annotations.ts. */
  readonly blame = h('div', { class: 'blame', hidden: true });
  /** Chemin du fichier et déclarations autour du curseur ; rempli par landmarks.ts. */
  readonly crumbs = h('nav', { class: 'crumbs', hidden: true, ariaLabel: tr`Chemin dans le code` });
  private readonly diffBar = h('div', { class: 'diff-bar', hidden: true });
  private readonly diffHost = h('div', { class: 'editor-host monaco-component', hidden: true });
  private readonly empty = h('div', { class: 'empty' },
    h('h1', {}, 'Triskell'),
    h('p', {}, tr`Ctrl+P pour ouvrir un fichier, Ctrl+Maj+P pour toutes les commandes.`));
  private diffModel?: monaco.editor.IDiffEditorViewModel;
  private readonly bpDecorations: monaco.editor.IEditorDecorationsCollection;
  private readonly currentLine: monaco.editor.IEditorDecorationsCollection;

  constructor(readonly area: EditorArea) {
    const options: monaco.editor.IEditorOptions = {
      automaticLayout: true,
      glyphMargin: true,
      minimap: { enabled: true },
      scrollBeyondLastLine: false,
      smoothScrolling: true,
      bracketPairColorization: { enabled: true },
      stickyScroll: { enabled: true },
      fixedOverflowWidgets: true,
      dropIntoEditor: { enabled: false },
    };
    this.editor = monaco.editor.create(this.codeHost, { ...options, inlayHints: { enabled: area.hints ? 'on' : 'off' }, model: null });
    keepQuickFix(this.editor);
    this.panes = new MergePanes(this.editor, h('div', { class: 'code-area' }, this.blame, this.codeHost), options);
    this.diffEditor = monaco.editor.createDiffEditor(this.diffHost, { ...options, readOnly: true, originalEditable: false });
    this.bpDecorations = this.editor.createDecorationsCollection();
    this.currentLine = this.editor.createDecorationsCollection();
    this.element = h('div', { class: 'editor-group' }, h('div', { class: 'tab-row' }, this.tabBar, this.splitButton), this.crumbs, this.diffBar, this.panes.element, this.diffHost, this.preview.element, this.response.element, this.empty);
    this.preview.onWeb = (url) => area.onOpenUrl(url);
    this.preview.onFile = (path, anchor) => void attempt(() => area.followLink(this, path, anchor));
    this.editor.onDidChangeModelLanguage(() => this.renderTools());

    const focus = () => area.focus(this);
    this.element.addEventListener('pointerdown', focus, true);
    this.element.addEventListener('focusin', focus, true);
    for (const side of ['original', 'modified'] as const) {
      const editor = this.diffEditorAt(side);
      editor.onDidFocusEditorText(() => {
        this.diffSide = side;
        area.onDiffCursor();
      });
      editor.onDidChangeCursorSelection(() => area.onDiffCursor());
    }
    const onNumber = (e: monaco.editor.IEditorMouseEvent) => e.target.type === monaco.editor.MouseTargetType.GUTTER_LINE_NUMBERS && !!e.target.position && !!this.path && !!languageOf(this.path);
    // Sur le numéro : au relâchement, car glisser sélectionne des lignes et Maj+clic étend la sélection.
    let pressed = 0;
    this.editor.onMouseUp((e) => {
      const line = pressed;
      pressed = 0;
      if (!line || !onNumber(e) || e.target.position!.lineNumber !== line) return;
      // Sans la ligne sélectionnée par Monaco, que la frappe suivante effacerait.
      this.editor.setPosition({ lineNumber: line, column: 1 });
      area.toggleBreakpoint(line);
    });
    this.editor.onMouseDown((e) => {
      pressed = onNumber(e) && e.event.leftButton && !e.event.shiftKey ? e.target.position!.lineNumber : 0;
      if (e.target.type !== monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN || !e.target.position) return;
      const line = e.target.position.lineNumber;
      if (e.event.shiftKey || e.event.rightButton) void area.editBreakpoint(line);
      else area.toggleBreakpoint(line);
    });
    // Repère pâle au survol : la marge se clique.
    const hint = this.editor.createDecorationsCollection();
    let hinted = 0;
    const showHint = (line: number) => {
      if (line === hinted) return;
      hinted = line;
      hint.set(line ? [{ range: new monaco.Range(line, 1, line, 1), options: { glyphMarginClassName: 'bp bp-hint', glyphMarginHoverMessage: { value: tr`Cliquer : point d’arrêt (F9). Maj+clic : condition, passages ou message` } } }] : []);
    };
    this.editor.onMouseMove((e) => {
      const line = onNumber(e) || (e.target.type === monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN && this.path && languageOf(this.path)) ? (e.target.position?.lineNumber ?? 0) : 0;
      showHint(line && !area.breakpoints.get(this.path!)?.some((b) => b.line === line) ? line : 0);
    });
    this.editor.onMouseLeave(() => showHint(0));
    this.editor.onMouseDown(() => showHint(0));
    const action = (id: string, label: string, order: number, run: (line: number) => unknown) =>
      this.editor.addAction({ id, label, contextMenuGroupId: '8_debug', contextMenuOrder: order, precondition: 'editorLangId == go || editorLangId == python || editorLangId == perl', run: (e) => void run(e.getPosition()!.lineNumber) });
    action('triskell.breakpoint', tr`Ajouter ou retirer un point d’arrêt (F9)`, 1, (line) => area.toggleBreakpoint(line));
    action('triskell.condition', tr`Point d’arrêt : condition, passages, message…`, 2, (line) => area.editBreakpoint(line));
    this.editor.addAction({ id: 'triskell.reveal', label: tr`Afficher dans l’explorateur`, contextMenuGroupId: 'navigation', contextMenuOrder: 10, run: () => area.onReveal() });
    this.editor.addAction({ id: 'triskell.bookmark', label: tr`Ajouter ou retirer un marque-page (Ctrl+F9)`, contextMenuGroupId: 'navigation', contextMenuOrder: 11, run: (e) => area.bookmarks.toggle(this.path, e.getPosition()!.lineNumber) });
    this.editor.addAction({ id: 'triskell.calls', label: tr`Hiérarchie des appels`, contextMenuGroupId: 'navigation', contextMenuOrder: 5, precondition: 'editorLangId == go || editorLangId == python', run: () => area.onCalls() });
    const generate = (what: 'test' | 'implement', label: string, order: number) =>
      this.editor.addAction({ id: `triskell.go.${what}`, label, contextMenuGroupId: '1_modification', contextMenuOrder: order, precondition: 'editorLangId == go', run: () => area.onGenerate(what) });
    generate('test', tr`Générer un test de la fonction`, 10);
    generate('implement', tr`Implémenter une interface…`, 11);
    this.editor.onDidChangeModelContent(() => this.trackBreakpoints());
    // Monaco abandonne les boutons qu'il allait demander quand l'éditeur perd le focus : les redemander, une fois qu'il l'a fait.
    this.editor.onDidBlurEditorText(() => setTimeout(() => area.lenses.fire(undefined)));
    this.editor.onDidChangeCursorPosition(() => {
      if (area.focused === this) area.onCursor();
      area.onSession();
    });
    this.editor.onDidScrollChange(() => area.onSession());
    this.openOnDoubleClick();
    this.acceptDrops();
  }

  diffEditorAt(side: LineChoice['side']): monaco.editor.IStandaloneCodeEditor {
    return side === 'original' ? this.diffEditor.getOriginalEditor() : this.diffEditor.getModifiedEditor();
  }
  /** Lignes choisies dans la comparaison affichée, s'il y en a. */
  get diffChoice(): LineChoice | undefined {
    const editor = this.diffEditorAt(this.diffSide);
    const s = editor.getSelection();
    if (!s || s.isEmpty() || !editor.getModel()) return undefined;
    // Arrêtée au tout début d'une ligne, la sélection ne la contient pas ; à la fin du fichier, elle va jusqu'au bout.
    const short = s.endColumn === 1 && s.endLineNumber > s.startLineNumber && s.endLineNumber < editor.getModel()!.getLineCount();
    return { side: this.diffSide, from: s.startLineNumber, to: s.endLineNumber - (short ? 1 : 0) };
  }

  /** Double-clic dans le vide de la barre d'onglets : nouveau fichier. */
  private openOnDoubleClick(): void {
    const row = this.tabBar.parentElement!;
    const empty = (e: MouseEvent) => e.target === row || e.target === this.tabBar;
    // Le premier clic compte aussi : en fermant deux onglets de suite, le second peut tomber dans le vide.
    let armed = false;
    row.addEventListener('mousedown', (e) => {
      if (e.detail <= 1) armed = e.button === 0 && empty(e);
    });
    row.addEventListener('dblclick', (e) => {
      if (!armed || !empty(e)) return;
      this.area.focus(this);
      this.area.newFile();
    });
  }

  setFont(options: monaco.editor.IEditorOptions): void {
    this.editor.updateOptions(options);
    this.diffEditor.updateOptions(options);
    this.panes.setFont(options);
    this.preview.setFont(options);
    this.response.setFont(options);
  }

  /** Fichier affiché ; `null` pour une comparaison ou un nouveau fichier, qui n'ont pas de chemin. */
  get path(): string | null {
    return this.active?.doc && !isUntitled(this.active.path) ? this.active.path : null;
  }

  add(tab: Tab, at = this.tabs.length): Tab {
    const existing = this.tabs.find((t) => t.key === tab.key);
    if (existing) return existing;
    this.tabs.splice(at, 0, tab);
    this.renderTabs();
    this.area.onSession();
    return tab;
  }

  saveView(): void {
    if (this.active?.doc) this.active.view = this.editor.saveViewState();
    if (this.active?.preview) this.active.at = this.preview.position;
  }

  show(tab: Tab | undefined): void {
    this.saveView();
    this.active = tab;
    this.codeHost.hidden = !tab?.doc;
    this.panes.element.hidden = !tab?.doc;
    this.diffHost.hidden = !tab?.diff;
    this.empty.hidden = !!tab;
    this.splitButton.hidden = !tab;
    this.renderDiffBar();
    this.diffSide = 'modified';
    this.compare(tab?.diff);
    this.lockDiff();
    this.editor.setModel(tab?.doc?.model ?? null);
    if (tab?.doc) {
      this.editor.updateOptions({ readOnly: tab.doc.readOnly });
      if (tab.view) this.editor.restoreViewState(tab.view);
    }
    this.panes.show(tab?.merge);
    this.preview.show(tab?.preview, tab?.at);
    this.response.show(tab?.response);
    this.renderTools();
    this.renderTabs();
    this.renderBreakpoints();
    this.renderStopped();
    if (this.area.focused === this) this.area.onActive(this.path);
    if (tab?.diff) this.area.onDiffShown(tab.key);
    this.area.onSession();
  }

  /**
   * Laissé à Monaco, le calcul des différences ne s'annule qu'après la destruction de ses textes, et finit en erreur.
   * Ici, il l'est avant de rendre la main à qui les détruit.
   */
  private compare(diff: Tab['diff']): void {
    const before = this.diffModel;
    this.diffModel = diff && this.diffEditor.createViewModel(diff);
    this.diffEditor.setModel(this.diffModel ?? null);
    before?.dispose();
  }

  /** Seul un fichier des dossiers ouverts se modifie dans sa comparaison. */
  lockDiff(): void {
    const doc = this.active?.diff?.doc;
    this.diffEditor.updateOptions({ readOnly: !doc || doc.readOnly });
  }

  /** Retire l'onglet sans toucher au document ; montre son voisin s'il était affiché. */
  remove(tab: Tab, showNext = true): void {
    const i = this.tabs.indexOf(tab);
    if (i < 0) return;
    if (tab === this.active) this.saveView();
    this.tabs.splice(i, 1);
    if (tab === this.active) {
      this.active = undefined;
      this.panes.show(undefined);
      this.editor.setModel(null);
      this.compare(undefined);
      this.preview.show(undefined);
      this.response.show(undefined);
      if (showNext) this.show(this.tabs[Math.min(i, this.tabs.length - 1)]);
    } else this.renderTabs();
  }

  private togglePreview(): void {
    this.area.focus(this);
    void attempt(() => this.area.togglePreview());
  }

  /** Bouton de l'aperçu, pour un fichier Markdown seulement. */
  private renderTools(): void {
    this.previewButton.remove();
    this.sourceButton.remove();
    if (this.active?.preview) this.splitButton.before(this.sourceButton);
    else if (this.active?.doc && isMarkdown(this.active.doc)) this.splitButton.before(this.previewButton);
  }

  renderDiffBar(): void {
    const toolbar = this.active?.merge ? this.panes.toolbar : this.active?.diff?.toolbar;
    this.diffBar.hidden = !toolbar;
    this.diffBar.replaceChildren(...(toolbar ? [toolbar] : []));
  }

  renderTabs(): void {
    this.tabBar.replaceChildren(
      ...this.tabs.map((t) =>
        h('div', {
          class: `tab ${t === this.active ? 'active' : ''} ${editedIn(t) && this.area.isDirty(editedIn(t)!) ? 'dirty' : ''}`,
          role: 'tab',
          ariaSelected: String(t === this.active),
          title: isUntitled(t.path) ? tr`${titleOf(t.path)}, pas encore enregistré` : shownPath(t.path),
          draggable: true,
          onclick: () => this.show(t),
          onmousedown: (e: MouseEvent) => e.button === 1 && (e.preventDefault(), void this.area.requestClose(t, this)),
          oncontextmenu: (e: MouseEvent) => this.menu(e, t),
          ondragstart: (e: DragEvent) => {
            e.dataTransfer!.effectAllowed = 'move';
            e.dataTransfer!.setData('application/x-triskell-tab', '');
            this.area.dragged = { tab: t, from: this };
          },
          ondragend: () => (this.area.dragged = undefined),
        },
          t.doc?.readOnly && icon('lock'),
          t.preview && icon('open-preview'),
          t.response && icon('globe'),
          h('span', {}, tabTitle(t)),
          h('span', { class: 'dot', title: tr`Non enregistré` }),
          iconButton('close', tr`Fermer`, () => void this.area.requestClose(t, this)),
        ),
      ),
    );
    this.tabBar.querySelector('.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  private menu(e: MouseEvent, tab: Tab): void {
    // Relu au clic. Une entrée sans rien à fermer n'est pas montrée.
    const closeAll = (label: string, which: (i: number, own: number) => boolean) => {
      const gone = () => this.tabs.filter((_, i) => which(i, this.tabs.indexOf(tab)));
      return this.tabs.length > 1 && gone().length ? [{ label, run: () => void this.area.requestCloseAll(gone(), this) }] : [];
    };
    contextMenu(e, [
      ...(tab.doc ? [{ label: tr`Ouvrir aussi de l’autre côté`, run: () => void this.area.openAside(tab.path) }] : []),
      ...(this.area.isSplit || this.tabs.length > 1 ? [{ label: tr`Déplacer de l’autre côté`, run: () => this.area.moveAside(tab, this) }] : []),
      { label: tr`Fermer`, run: () => void this.area.requestClose(tab, this) },
      ...closeAll(tr`Fermer tous les onglets`, () => true),
      ...closeAll(tr`Fermer tous les onglets sauf celui-ci`, (i, own) => i !== own),
      ...closeAll(tr`Fermer tous les onglets à gauche`, (i, own) => i < own),
      ...closeAll(tr`Fermer tous les onglets à droite`, (i, own) => i > own),
    ]);
  }

  /** Un onglet se dépose sur la barre (à la place visée), sur un côté, ou sur la moitié droite pour partager l'éditeur. */
  private acceptDrops(): void {
    const target = (e: DragEvent) => {
      const over = (e.target as HTMLElement).closest?.('.tab-row');
      if (over) {
        const tabs = [...this.tabBar.children] as HTMLElement[];
        const at = tabs.findIndex((t) => e.clientX < t.getBoundingClientRect().left + t.offsetWidth / 2);
        return { at: at < 0 ? tabs.length : at, aside: false };
      }
      const box = this.element.getBoundingClientRect();
      return { at: this.tabs.length, aside: !this.area.isSplit && e.clientX > box.left + box.width / 2 };
    };
    const mark = (kind = '') => (this.element.dataset.drop = kind);
    // En phase de capture : Monaco ne doit pas voir passer l'onglet.
    this.element.addEventListener('dragover', (e) => {
      if (!this.area.dragged) return;
      e.preventDefault();
      e.stopPropagation();
      mark((e.target as HTMLElement).closest?.('.tab-row') ? 'tabs' : target(e).aside ? 'right' : 'all');
    }, true);
    this.element.addEventListener('dragleave', (e) => !this.element.contains(e.relatedTarget as Node) && mark());
    this.element.addEventListener('drop', (e) => {
      const { dragged } = this.area;
      mark();
      if (!dragged) return;
      e.preventDefault();
      e.stopPropagation();
      const { at, aside } = target(e);
      this.area.dragged = undefined;
      if (aside) this.area.moveAside(dragged.tab, dragged.from);
      else this.area.move(dragged.tab, dragged.from, this, at);
    }, true);
  }

  // ---- points d'arrêt et ligne courante ----
  renderBreakpoints(): void {
    const list = (this.path && this.area.breakpoints.get(this.path)) || [];
    this.bpDecorations.set(
      list.map((b) => ({
        range: new monaco.Range(b.line, 1, b.line, 1),
        options: {
          glyphMarginClassName: `bp ${b.logMessage ? 'bp-log' : describeRule(b) ? 'bp-condition' : ''} ${b.verified === false ? 'bp-unverified' : ''}`,
          // En bloc de code : une condition n'est pas du Markdown.
          glyphMarginHoverMessage: { value: describeRule(b) ? `\`\`\`text\n${describeRule(b)}\n\`\`\`` : tr`Point d’arrêt (Maj+clic : condition, passages ou message)` },
          stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
        },
      })),
    );
  }

  /** Les points d'arrêt suivent leur ligne pendant l'édition. */
  private trackBreakpoints(): void {
    const path = this.path;
    const list = path && languageOf(path) ? this.area.breakpoints.get(path) : undefined;
    if (!list?.length) return;
    this.bpDecorations.getRanges().forEach((r, i) => list[i] && (list[i].line = r.startLineNumber));
    const seen = new Set<number>();
    const unique = list.filter((b) => !seen.has(b.line) && seen.add(b.line));
    if (unique.length !== list.length) {
      this.area.breakpoints.set(path!, unique);
      this.area.renderBreakpoints();
    }
  }

  renderStopped(): void {
    const at = this.area.stoppedAt;
    this.currentLine.set(
      at && at.path === this.path
        ? [{ range: new monaco.Range(at.line, 1, at.line, 1), options: { isWholeLine: true, className: 'debug-line', glyphMarginClassName: 'debug-arrow' } }]
        : [],
    );
  }
}

/** Hors du dossier ouvert, seuls les réglages de l'utilisateur sont modifiables. */
export const isReadOnly = (path: string) => !folderOf(path) && !path.endsWith('/triskell/settings.json');
