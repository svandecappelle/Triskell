/** Se repérer dans le code : plan du fichier et chemin au-dessus du code, marque-pages, TODO et FIXME du projet. */
import * as monaco from 'monaco-editor';
import { enclosing, headings, type OutlineItem, outlineOf } from '../shared/outline';
import type { FileHits } from '../shared/search';
import { symbolsIn } from '../shared/symbols';
import { tr } from '../shared/i18n';
import { api, basename, languageOf, pathOf, shownPath, workspace } from './context';
import type { EditorArea } from './editor';
import type { Group } from './editor-group';
import type { LanguageClients } from './lsp';
import { attempt, h, icon, iconButton } from './ui';

const ICONS: Record<number, string> = {
  4: 'class', 5: 'method', 6: 'property', 7: 'field', 8: 'method', 9: 'enum', 10: 'interface', 11: 'function', 12: 'variable', 13: 'constant', 22: 'structure', 21: 'enum-member', 1: 'namespace', 2: 'namespace', 3: 'namespace',
};
const FUNCTION = new Set([5, 8, 11]);
const VALUE = new Set([12, 13]);
/** Après la dernière frappe. */
const QUIET = 350;
/** Le code des dépendances a ses propres TODO. */
const NOT_OURS = '!vendor/, !node_modules/, !site-packages/, !dist-packages/, !local/lib/perl5/';
type Section = 'outline' | 'bookmarks' | 'todo';
const TITLES: Record<Section, string> = { outline: tr`Plan du fichier`, bookmarks: tr`Marque-pages`, todo: tr`TODO et FIXME` };

const fromServer = (s: monaco.languages.DocumentSymbol, inside = false): OutlineItem[] => (inside && VALUE.has(s.kind) ? [] : [{
  name: s.name, icon: ICONS[s.kind] ?? 'misc', line: s.selectionRange.startLineNumber, column: s.selectionRange.startColumn, end: s.range.endLineNumber,
  // Les variables d'une fonction noieraient le reste.
  children: (s.children ?? []).flatMap((c) => fromServer(c, FUNCTION.has(s.kind))),
}]);

/** Plan d'un côté de l'éditeur, et chemin au-dessus de son code. */
class Side {
  items: OutlineItem[] = [];
  /** Le langage du fichier a un plan, même vide ; absent avant la première lecture. */
  known?: boolean;
  private timer?: number;
  private run = 0;

  constructor(readonly group: Group, private readonly owner: LandmarksView) {
    group.editor.onDidChangeModel(() => {
      this.items = [];
      this.known = undefined;
      void this.read();
    });
    group.editor.onDidChangeModelLanguage(() => void this.read());
    group.editor.onDidChangeModelContent(() => this.later());
    group.editor.onDidChangeCursorPosition(() => this.moved());
    // Le second côté a déjà son fichier quand il est annoncé.
    void this.read();
  }

  later(): void {
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => void this.read(), QUIET);
  }

  async read(): Promise<void> {
    clearTimeout(this.timer);
    const run = ++this.run;
    const model = this.group.editor.getModel();
    const found = model && (await this.find(model));
    // Le texte a changé pendant la lecture : une autre est déjà prévue.
    if (run !== this.run || model !== this.group.editor.getModel()) return;
    this.known = !!found;
    this.items = found ?? [];
    this.moved();
    this.owner.outlineChanged(this);
  }

  private async find(model: monaco.editor.ITextModel): Promise<OutlineItem[] | undefined> {
    if (model.getLanguageId() === 'markdown') return headings(model.getValue());
    const language = model.uri.scheme === 'file' ? languageOf(pathOf(model.uri)) : null;
    if (!language) return undefined;
    const symbols = await this.owner.lsp.symbols(model);
    if (model.isDisposed()) return undefined;
    return symbols?.length ? symbols.flatMap((s) => fromServer(s)).sort((a, b) => a.line - b.line) : outlineOf(symbolsIn(language, model.getValue()), model.getLineCount());
  }

  get here(): OutlineItem[] {
    return enclosing(this.items, this.group.editor.getPosition()?.lineNumber ?? 1);
  }

  private moved(): void {
    const { crumbs, path } = this.group;
    crumbs.hidden = !path || !this.owner.crumbs;
    if (path && !crumbs.hidden) {
      crumbs.replaceChildren(
        h('button', { class: 'crumb-path', title: tr`Afficher dans l’explorateur`, onclick: () => (this.group.area.focus(this.group), this.group.area.onReveal()) }, shownPath(path).split('/').join(' › ')),
        ...this.here.flatMap((item) => [icon('chevron-right'), h('button', { title: tr`Aller à ${item.name}`, onclick: () => this.owner.go(this.group, item) }, icon(`symbol-${item.icon}`), h('span', {}, item.name))]));
    }
    this.owner.cursorMoved(this);
  }
  redraw = () => this.moved();
}

export class LandmarksView {
  readonly element: HTMLElement;
  crumbs = localStorage.getItem('crumbs') !== 'off';
  private readonly sides: Side[] = [];
  private readonly bodies: Record<Section, HTMLElement> = { outline: h('div', { class: 'tree' }), bookmarks: h('div', { class: 'tree' }), todo: h('div', { class: 'tree' }) };
  private readonly closed = new Set<string>((localStorage.getItem('landmarks-closed') ?? '').split(' '));
  /** Déclarations repliées, par fichier et par nom : elles le restent pendant la frappe. */
  private readonly folded = new Set<string>();
  private rows: { item: OutlineItem; row: HTMLElement }[] = [];
  private files: FileHits[] = [];
  private truncated = false;
  private run = 0;
  private timer?: number;

  constructor(private readonly editors: EditorArea, readonly lsp: LanguageClients) {
    this.element = h('section', { class: 'view landmarks' },
      h('header', {}, h('h2', {}, tr`Repères`), iconButton('refresh', tr`Actualiser`, () => this.refresh())),
      h('div', { class: 'tree landmark-sections' }, ...(Object.keys(TITLES) as Section[]).flatMap((s) => this.section(s))));
    editors.eachGroup((group) => this.sides.push(new Side(group, this)));
    editors.bookmarks.onChange = () => {
      this.showBookmarks();
      editors.onSession();
    };
    this.showBookmarks();
  }

  private section(id: Section): HTMLElement[] {
    const body = this.bodies[id];
    body.hidden = this.closed.has(id);
    const arrow = h('span', {});
    const head = h('button', { class: 'group', 'data-section': id, onclick: () => {
      body.hidden = !body.hidden;
      if (body.hidden) this.closed.add(id);
      else this.closed.delete(id);
      localStorage.setItem('landmarks-closed', [...this.closed].join(' ').trim());
      draw();
      if (id === 'todo') void this.findTodos();
    } }, arrow, TITLES[id]);
    const draw = () => {
      arrow.replaceChildren(icon(body.hidden ? 'chevron-right' : 'chevron-down'));
      head.ariaExpanded = String(!body.hidden);
    };
    draw();
    return [head, body];
  }

  private get side(): Side | undefined {
    return this.sides.find((s) => s.group === this.editors.focused);
  }
  private get visible(): boolean {
    return !!this.element.offsetParent;
  }

  /** La vue vient à l'écran, ou l'utilisateur le demande. */
  refresh(): void {
    this.showOutline();
    this.showBookmarks();
    for (const s of this.sides) void s.read();
    void this.findTodos();
  }
  /** Un fichier a changé sur le disque, ou vient d'être enregistré. */
  changed(): void {
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => void this.findTodos(), 600);
  }
  /** Un serveur vient d'être prêt : il connaît mieux le code que son seul texte. */
  serversChanged(): void {
    for (const s of this.sides) s.later();
  }
  focusChanged(): void {
    this.showOutline();
  }
  reset(): void {
    this.run++;
    this.folded.clear();
    this.files = [];
    this.showTodos();
  }
  toggleCrumbs(): void {
    this.crumbs = !this.crumbs;
    localStorage.setItem('crumbs', this.crumbs ? 'on' : 'off');
    for (const s of this.sides) s.redraw();
  }

  go(group: Group, { line, column }: { line: number; column: number }): void {
    this.editors.focus(group);
    group.editor.setPosition({ lineNumber: line, column });
    group.editor.revealLineInCenterIfOutsideViewport(line);
    group.editor.focus();
  }

  // ---- plan ----
  outlineChanged(side: Side): void {
    if (side === this.side) this.showOutline();
  }
  cursorMoved(side: Side): void {
    if (side !== this.side) return;
    const here = side.here.at(-1);
    let current: HTMLElement | undefined;
    for (const { item, row } of this.rows) {
      row.classList.toggle('chosen', item === here);
      if (item === here) current = row;
    }
    if (this.visible) current?.scrollIntoView({ block: 'nearest' });
  }

  private showOutline(): void {
    const { side } = this;
    const path = side?.group.path;
    this.rows = [];
    if (!side || !side.group.editor.getModel()) return this.bodies.outline.replaceChildren(h('p', { class: 'hint' }, tr`Ouvrez un fichier pour voir son plan.`));
    if (side.known === undefined) return this.bodies.outline.replaceChildren();
    if (!side.items.length) return this.bodies.outline.replaceChildren(h('p', { class: 'hint' }, side.known ? tr`Aucune déclaration dans ce fichier.` : tr`Pas de plan pour ce langage : Go, Python, Perl et Markdown en ont un.`));
    const draw = (items: OutlineItem[], depth: number, parent: string): HTMLElement[] => items.flatMap((item) => {
      const key = `${parent}/${item.name}`;
      const closed = this.folded.has(key);
      const fold = () => {
        if (!this.folded.delete(key)) this.folded.add(key);
        this.showOutline();
      };
      const row = this.row({ style: `padding-left:${8 + depth * 14}px`, title: tr`${item.name}, ligne ${item.line}` }, () => this.go(side.group, item),
        h('span', { class: 'twist', onclick: (e: MouseEvent) => item.children.length && (e.stopPropagation(), fold()) }, item.children.length > 0 && icon(closed ? 'chevron-right' : 'chevron-down')),
        icon(`symbol-${item.icon}`), h('span', {}, item.name));
      row.addEventListener('keydown', (e) => {
        if (item.children.length && e.key === (closed ? 'ArrowRight' : 'ArrowLeft')) fold();
      });
      this.rows.push({ item, row });
      return [row, ...(closed ? [] : draw(item.children, depth + 1, key))];
    });
    this.bodies.outline.replaceChildren(...draw(side.items, 0, path ?? ''));
    this.cursorMoved(side);
  }

  private row(props: Record<string, unknown>, run: () => void, ...children: (Node | string | false)[]): HTMLElement {
    return h('div', { class: 'row', tabIndex: 0, onclick: run, onkeydown: (e: KeyboardEvent) => e.key === 'Enter' && e.target === e.currentTarget && run(), ...props }, ...children);
  }
  private open = (path: string, line: number, column = 1) => void attempt(() => this.editors.open(path, { line, column }));

  // ---- marque-pages ----
  toggleBookmark(line = this.editors.editor.getPosition()?.lineNumber): void {
    const { path } = this.editors.focused;
    if (path && line) this.editors.bookmarks.toggle(path, line);
  }
  goToBookmark(step: 1 | -1): void {
    const next = this.editors.bookmarks.next(this.editors.focused.path, this.editors.editor.getPosition()?.lineNumber ?? 0, step);
    if (next) this.open(next.path, next.line);
  }
  private showBookmarks(): void {
    const { bookmarks } = this.editors;
    const all = bookmarks.all();
    this.bodies.bookmarks.replaceChildren(...(all.length ? all.map(({ path, line, text }) =>
      this.row({ title: tr`${shownPath(path)}, ligne ${line}` }, () => this.open(path, line),
        icon('bookmark'), h('span', { class: 'code' }, text || tr`(ligne vide)`), h('small', {}, `${basename(path)}:${line}`),
        h('span', { class: 'row-actions' }, iconButton('close', tr`Retirer ce marque-page`, () => bookmarks.remove(path, line)))))
      : [h('p', { class: 'hint' }, tr`Ctrl+F9 marque la ligne du curseur, Ctrl+F11 va au marque-page suivant.`)]));
  }

  // ---- TODO et FIXME ----
  private async findTodos(): Promise<void> {
    if (!workspace.root || !this.visible || this.bodies.todo.hidden) return;
    const run = ++this.run;
    const result = await attempt(() => api.search('TODO|FIXME', { regex: true, caseSensitive: true, wholeWord: true, files: NOT_OURS, ignored: false }, this.editors.unsaved()));
    if (run !== this.run) return;
    this.files = result?.files ?? [];
    this.truncated = !!result?.truncated;
    this.showTodos();
  }
  private showTodos(): void {
    this.bodies.todo.replaceChildren(
      ...(this.files.length ? this.files.flatMap(({ path, hits }) => [
        h('div', { class: 'row search-file static', title: path }, h('span', {}, shownPath(path)), h('small', {}, String(hits.length))),
        ...hits.map((hit) => this.row({ class: 'row nested', title: tr`Ligne ${hit.line}` }, () => this.open(path, hit.line, hit.column),
          h('small', { class: 'line-no' }, String(hit.line)), h('span', { class: `todo-${hit.match.toLowerCase()}` }, hit.match), h('span', {}, hit.after.replace(/^\s*[:-]\s*/, '').trim()))),
      ]) : [h('p', { class: 'hint' }, tr`Aucun TODO ni FIXME dans le projet.`)]),
      ...(this.truncated ? [h('p', { class: 'hint' }, tr`Liste incomplète : il y en a trop.`)] : []));
  }
}
