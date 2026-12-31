/** Conflit en trois volets : version actuelle à gauche, résultat modifiable au centre, version entrante à droite. */
import * as monaco from 'monaco-editor';
import { align, type Alignment, type Choice, chosen, type Conflict, parseConflicts } from '../shared/conflicts';
import { contextMenu, h, iconButton } from './ui';
import { tr } from '../shared/i18n';

export interface Merge {
  /** Change quand Git compare d'autres versions. */
  id: string;
  sides: { title: string; model: monaco.editor.ITextModel }[];
  onResolve: () => void;
}
export const disposeMerge = (merge?: Merge) => merge?.sides.forEach((s) => s.model.dispose());

type Editor = monaco.editor.IStandaloneCodeEditor;
const NAMES = ['merge-left', 'merge-right'];
const DELAY = 60;

/** Entoure l'éditeur d'un côté ; son texte est le fichier lui-même, marques de conflit comprises. */
export class MergePanes {
  readonly element: HTMLElement;
  readonly toolbar = h('div', { class: 'diff-tools merge-tools' });
  private merge?: Merge;
  private panes: { editor: Editor; element: HTMLElement; title: HTMLElement; marks: monaco.editor.IEditorDecorationsCollection }[] = [];
  private readonly title = h('div', { class: 'merge-title', hidden: true }, tr`Résultat`);
  private readonly marks: monaco.editor.IEditorDecorationsCollection;
  private conflicts: Conflict[] = [];
  private alignments: Alignment[] = [];
  private names = ['', ''];
  private fontOptions: monaco.editor.IEditorOptions = {};
  private timer?: number;
  /** Volet utilisé en dernier : lui seul entraîne les autres, qui défilent aussi d'eux-mêmes à la mise en page. */
  private driver: Editor;

  constructor(private readonly editor: Editor, host: HTMLElement, private readonly options: monaco.editor.IEditorOptions) {
    this.element = h('div', { class: 'code-row' }, h('div', { class: 'merge-pane' }, this.title, host));
    this.marks = editor.createDecorationsCollection();
    this.driver = editor;
    this.drive(host, editor);
    editor.onDidChangeModelContent(() => {
      if (!this.merge) return;
      clearTimeout(this.timer);
      this.timer = window.setTimeout(() => this.refresh(), DELAY);
    });
    editor.onDidChangeCursorPosition(() => this.merge && this.renderToolbar());
  }

  private drive(host: HTMLElement, editor: Editor): void {
    for (const type of ['wheel', 'pointerdown', 'keydown']) host.addEventListener(type, () => (this.driver = editor), { capture: true, passive: true });
    // Monaco peut émettre ces événements pendant son dessin : déplacer alors un autre volet le laisserait à moitié dessiné.
    const follow = () => this.driver === editor && queueMicrotask(() => this.sync());
    editor.onDidScrollChange((e) => (e.scrollTopChanged || e.scrollLeftChanged) && follow());
    editor.onDidLayoutChange(follow);
  }

  setFont(options: monaco.editor.IEditorOptions): void {
    this.fontOptions = options;
    for (const p of this.panes) p.editor.updateOptions(options);
  }

  private create(side: 0 | 1): void {
    const host = h('div', { class: 'editor-host monaco-component' });
    const title = h('div', { class: `merge-title ${NAMES[side]}` });
    const element = h('div', { class: 'merge-pane merge-side' }, title, host);
    if (side) this.element.append(element);
    else this.element.prepend(element);
    const editor = monaco.editor.create(host, { ...this.options, ...this.fontOptions, model: null, readOnly: true, folding: false, minimap: { enabled: false }, stickyScroll: { enabled: false }, lineNumbersMinChars: 3 });
    this.drive(host, editor);
    editor.onMouseDown((e) => {
      if (!e.event.leftButton || !e.target.element?.classList.contains('merge-take') || !e.target.position) return;
      const line = e.target.position.lineNumber;
      const at = this.alignments[side].conflicts.findIndex((r, i) => !this.conflicts[i].ambiguous && this.glyphLine(r, side) === line);
      if (at >= 0) this.take(at, side);
    });
    this.panes[side] = { editor, element, title, marks: editor.createDecorationsCollection() };
  }

  show(merge?: Merge): void {
    if (!merge && !this.merge) return;
    clearTimeout(this.timer);
    this.merge = merge;
    this.driver = this.editor;
    if (merge && !this.panes.length) {
      this.create(0);
      this.create(1);
    }
    this.element.classList.toggle('merging', !!merge);
    this.title.hidden = !merge;
    this.editor.updateOptions({ minimap: { enabled: !merge } });
    this.panes.forEach((p, i) => {
      p.element.hidden = !merge;
      p.editor.setModel(merge?.sides[i].model ?? null);
    });
    this.names = ['', ''];
    this.conflicts = [];
    this.alignments = [];
    this.marks.clear();
    if (merge) this.refresh();
  }

  private refresh(): void {
    const model = this.editor.getModel();
    if (!this.merge || !model) return;
    const lines = model.getLinesContent();
    this.conflicts = parseConflicts(lines);
    this.alignments = this.merge.sides.map((s, i) => align(lines, this.conflicts, i as 0 | 1, s.model.getLinesContent()));
    // Les noms disparaissent du texte avec le dernier conflit : on garde les premiers vus.
    if (this.conflicts.length && !this.names.some(Boolean)) this.names = this.conflicts[0].names;
    this.panes.forEach((p, i) => p.title.replaceChildren(this.merge!.sides[i].title, h('small', {}, this.names[i])));
    this.decorate();
    this.renderToolbar();
    this.sync();
  }

  /** Une version sans aucune ligne porte son bouton sur la ligne qui précède. */
  private glyphLine = (r: { start: number; end: number }, side: number) => Math.min(this.merge!.sides[side].model.getLineCount(), r.end > r.start ? r.start + 1 : Math.max(1, r.start));

  private decorate(): void {
    const whole = (start: number, end: number, className: string): monaco.editor.IModelDeltaDecoration[] =>
      end > start ? [{ range: new monaco.Range(start + 1, 1, end, 1), options: { isWholeLine: true, className } }] : [];
    this.marks.set(this.conflicts.flatMap((c) => [
      { range: new monaco.Range(c.start + 1, 1, c.end, 1), options: { isWholeLine: true, className: 'merge-marker', overviewRuler: { color: { id: 'editorWarning.foreground' }, position: monaco.editor.OverviewRulerLane.Full } } },
      ...c.sides.flatMap((r, i) => whole(r.start, r.end, NAMES[i])),
    ]));
    this.panes.forEach((p, i) => p.marks.set([
      ...this.alignments[i].others.flatMap((r) => whole(r.start, r.end, 'merge-other')),
      ...this.alignments[i].conflicts.flatMap((r, at) => {
        const line = this.glyphLine(r, i);
        return [
          ...whole(r.start, r.end, NAMES[i]),
          { range: new monaco.Range(line, 1, line, 1), options: {
            isWholeLine: true,
            ...(r.end > r.start ? {} : { className: 'merge-none' }),
            ...(this.conflicts[at].ambiguous ? {} : { glyphMarginClassName: `merge-take codicon codicon-arrow-${i ? 'left' : 'right'}`, glyphMarginHoverMessage: { value: r.end > r.start ? tr`Garder ce bloc` : tr`Garder cette version : aucune ligne` } }),
          } },
        ];
      }),
    ]));
  }

  // ---- choix ----
  /** Conflit le plus proche du curseur. */
  private get current(): number {
    const line = (this.editor.getPosition()?.lineNumber ?? 1) - 1;
    const distance = (c: Conflict) => (line < c.start ? c.start - line : Math.max(0, line - c.end + 1));
    return this.conflicts.reduce((best, c, i) => (distance(c) < distance(this.conflicts[best]) ? i : best), 0);
  }

  private reveal(at: number): void {
    const c = this.conflicts[at];
    if (!c) return;
    this.driver = this.editor;
    this.editor.setPosition({ lineNumber: c.start + 1, column: 1 });
    this.editor.revealLinesInCenterIfOutsideViewport(c.start + 1, c.end, monaco.editor.ScrollType.Immediate);
  }

  go(step: number): void {
    const { length } = this.conflicts;
    if (length) this.reveal((this.current + step + length) % length);
  }
  first(): void {
    this.reveal(0);
  }

  private take(at: number, choice: Choice): void {
    this.apply([this.conflicts[at]], choice);
    // Les boutons agissent sur le conflit du curseur : il doit rester visible.
    if (this.conflicts.length) this.reveal(Math.min(at, this.conflicts.length - 1));
  }

  private apply(conflicts: Conflict[], choice: Choice): void {
    const model = this.editor.getModel()!;
    const lines = model.getLinesContent();
    this.editor.pushUndoStop();
    this.editor.executeEdits('triskell.merge', conflicts.map((c) => {
      const kept = chosen(lines, c, choice);
      if (c.end < lines.length) return { range: new monaco.Range(c.start + 1, 1, c.end + 1, 1), text: kept.map((l) => `${l}\n`).join('') };
      // Bloc collé à la fin du fichier : sans ligne gardée, le saut de ligne qui précède part aussi.
      const end = model.getLineMaxColumn(c.end);
      if (!kept.length && c.start) return { range: new monaco.Range(c.start, model.getLineMaxColumn(c.start), c.end, end), text: '' };
      return { range: new monaco.Range(c.start + 1, 1, c.end, end), text: kept.join('\n') };
    }));
    this.editor.pushUndoStop();
    clearTimeout(this.timer);
    this.refresh();
  }

  private renderToolbar(): void {
    const { length } = this.conflicts;
    const at = length ? this.current : 0;
    const ambiguous = this.conflicts[at]?.ambiguous;
    const why = ambiguous ? tr`Ce bloc contient lui-même une ligne « ======= » : réglez-le à la main` : '';
    const button = (label: string, title: string, choice: Choice) => h('button', { disabled: ambiguous, title: why || title, onclick: () => this.take(at, choice) }, label);
    const all = (label: string, choice: Choice) => ({ label, run: () => this.apply(this.conflicts.filter((c) => !c.ambiguous), choice) });
    this.toolbar.replaceChildren(...(length ? [
      iconButton('arrow-up', tr`Conflit précédent (Maj+Alt+F5)`, () => this.go(-1)), iconButton('arrow-down', tr`Conflit suivant (Alt+F5)`, () => this.go(1)),
      h('span', {}, tr`Conflit ${at + 1} sur ${length}`), h('span', { class: 'spacer' }),
      button(tr`Garder la gauche`, this.merge!.sides[0].title, 0), button(tr`Garder les deux`, tr`La gauche, puis la droite`, 'both'), button(tr`Garder la droite`, this.merge!.sides[1].title, 1),
      iconButton('ellipsis', tr`Tous les conflits restants`, (e) => contextMenu(e, [all(tr`Garder la gauche pour tous les conflits restants`, 0), all(tr`Garder la droite pour tous les conflits restants`, 1)])),
    ] : [h('span', {}, tr`Aucun conflit restant : relisez le résultat.`), h('span', { class: 'spacer' })]),
      h('button', { class: length ? '' : 'primary', title: tr`Enregistre le résultat et l’indexe`, onclick: () => this.merge?.onResolve() }, tr`Marquer comme résolu`));
  }

  // ---- défilement ----
  /** Garde en face les lignes qui se correspondent, au tiers de la hauteur. */
  private sync(): void {
    const source = this.driver;
    if (!this.merge || this.alignments.length < 2) return;
    const all = [this.panes[0].editor, this.editor, this.panes[1].editor];
    if (all.some((e) => !e.getModel())) return;
    const height = source.getOption(monaco.editor.EditorOption.lineHeight);
    const offset = source.getLayoutInfo().height / 3;
    const y = source.getScrollTop() + offset;
    let low = 1;
    let high = source.getModel()!.getLineCount();
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      if (source.getTopForLineNumber(mid) <= y) low = mid;
      else high = mid - 1;
    }
    const rest = Math.min(height, y - source.getTopForLineNumber(low));
    const from = all.indexOf(source);
    const line = from === 1 ? low - 1 : this.alignments[from ? 1 : 0].toResult(low - 1);
    all.forEach((e, i) => {
      if (e === source) return;
      const target = i === 1 ? line : this.alignments[i ? 1 : 0].toSide(line);
      // En haut du fichier, les trois volets restent en haut.
      e.setScrollTop(source.getScrollTop() <= 0 ? 0 : e.getTopForLineNumber(target + 1) + rest - offset, monaco.editor.ScrollType.Immediate);
      e.setScrollLeft(source.getScrollLeft(), monaco.editor.ScrollType.Immediate);
    });
  }
}
