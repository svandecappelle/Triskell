/** Hiérarchie des appels : qui appelle une fonction, ou ce qu'elle appelle, en arbre. */
import * as monaco from 'monaco-editor';
import { folderOf, shownPath } from './context';
import type { Call, CallDirection, CallItem, LanguageClients } from './lsp';
import { attempt, h, icon, toast } from './ui';
import { tr } from '../shared/i18n';

interface Node extends Call {
  parent?: Node;
  open: boolean;
  /** Lus à la première ouverture. */
  children?: Node[];
}
const MAX_SITES = 8;
/** Une variable ou un fichier appelle au chargement ; rien ne l'appelle. */
const CALLABLE = new Set([5, 6, 9, 12]);
const same = (a: CallItem, b: CallItem) => a.path === b.path && a.line === b.line && a.column === b.column;

export class CallsView {
  readonly element = h('div', { class: 'panel-body tree calls', role: 'tree', ariaLabel: tr`Hiérarchie des appels` });
  onOpen: (path: string, line: number, column: number) => void = () => {};
  onChange: () => void = () => {};
  direction: CallDirection = 'incoming';
  private root?: Node;
  /** Suit le nom de la fonction pendant que son fichier change. */
  private mark?: { model: monaco.editor.ITextModel; id: string };
  private revision = -1;
  /** Une réponse d'une demande remplacée entre-temps est ignorée. */
  private run = 0;
  private busy = new Set<Node>();
  private chosen?: Node;

  constructor(private readonly lsp: LanguageClients, private readonly ensureModel: (uri: monaco.Uri) => Promise<monaco.editor.ITextModel>) {}

  /** Une fonction est affichée. */
  get used(): boolean {
    return !!this.root;
  }

  /** Affiche la fonction sous le curseur, ou celle qui l'entoure ; `false` s'il n'y en a pas. */
  async show(model: monaco.editor.ITextModel, position: monaco.IPosition): Promise<boolean> {
    const run = ++this.run;
    const revision = this.lsp.revision;
    const item = await this.lsp.callItem(model, position);
    if (run !== this.run) return false;
    if (!item) {
      toast(tr`Placez le curseur sur une fonction, ou à l’intérieur`, 'error');
      return false;
    }
    this.revision = revision;
    // L'arbre se montre aussitôt : les appels d'un gros projet se font attendre.
    void attempt(() => this.start(item));
    return true;
  }

  async turn(direction: CallDirection): Promise<void> {
    if (!this.root || this.direction === direction) return;
    this.direction = direction;
    this.run++;
    Object.assign(this.root, { open: false, children: undefined });
    if (this.stale) await attempt(() => this.refresh());
    if (this.root) await this.start(this.root.item);
  }

  /** Redemande tout ce qui est ouvert : les positions suivent le texte d'un instant. */
  async refresh(): Promise<void> {
    const root = this.root;
    if (!root) return;
    const run = ++this.run;
    const revision = this.lsp.revision;
    const model = await this.ensureModel(monaco.Uri.file(root.item.path));
    const item = await this.lsp.callItem(model, this.position(model, root.item), false);
    if (run !== this.run) return;
    if (!item) {
      toast(tr`« ${root.item.name} » est introuvable : son code a changé`, 'error');
      return;
    }
    this.revision = revision;
    this.setRoot(root, item);
    await this.reload(root, run);
    if (run === this.run) this.render();
  }

  reset(): void {
    this.run++;
    this.unmark();
    this.root = this.chosen = undefined;
    this.busy.clear();
    this.element.replaceChildren();
    this.onChange();
  }

  private get stale(): boolean {
    return this.revision !== this.lsp.revision;
  }

  private async start(item: CallItem): Promise<void> {
    const root: Node = { item, sites: [], open: false };
    this.root = this.chosen = root;
    this.busy.clear();
    this.setRoot(root, item);
    this.onChange();
    await this.toggle(root, true);
  }

  private setRoot(root: Node, item: CallItem): void {
    root.item = item;
    this.unmark();
    const model = monaco.editor.getModel(monaco.Uri.file(item.path));
    if (!model) return;
    const range = new monaco.Range(item.line, item.column, item.line, item.column + item.name.length);
    this.mark = { model, id: model.deltaDecorations([], [{ range, options: { stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges } }])[0] };
  }

  private unmark(): void {
    if (this.mark && !this.mark.model.isDisposed()) this.mark.model.deltaDecorations([this.mark.id], []);
    this.mark = undefined;
  }

  /** Où est la fonction maintenant ; son fichier a pu être fermé et changer depuis : le même nom, au plus près. */
  private position(model: monaco.editor.ITextModel, item: CallItem): monaco.IPosition {
    const followed = this.mark?.model === model && model.getDecorationRange(this.mark.id);
    if (followed) return followed.getStartPosition();
    const at = { lineNumber: item.line, column: item.column };
    const far = (m: monaco.editor.FindMatch) => Math.abs(m.range.startLineNumber - item.line);
    // Les mots d'un identifiant : les séparateurs habituels de Monaco.
    const found = model.findMatches(item.name, true, false, true, '`~!@#$%^&*()-=+[{]}\\|;:\'",.<>/?', false).sort((a, b) => far(a) - far(b));
    return found[0]?.range.getStartPosition() ?? at;
  }

  private async load(node: Node): Promise<Node[]> {
    const calls = CALLABLE.has(node.item.kind) ? await this.lsp.calls(node.item, this.direction) : [];
    return calls.map((c) => ({ ...c, parent: node, open: false }));
  }

  /** Garde ouvertes les fonctions qui le sont encore. */
  private async reload(node: Node, run: number): Promise<void> {
    if (!node.children) return;
    const before = node.children;
    const now = await this.load(node);
    if (run !== this.run) return;
    node.children = now.map((n) => {
      const at = before.findIndex((b) => b.item.path === n.item.path && b.item.name === n.item.name);
      return at < 0 ? n : Object.assign(before.splice(at, 1)[0], { item: n.item, sites: n.sites });
    });
    await Promise.all(node.children.map((n) => (n.open ? this.reload(n, run) : (n.children = undefined))));
  }

  private async toggle(node: Node, open = !node.open): Promise<void> {
    if (this.loops(node)) return;
    this.chosen = node;
    if (open && this.stale) await this.refresh();
    if (open && !node.children) {
      const run = this.run;
      this.busy.add(node);
      this.render();
      const children = await attempt(() => this.load(node));
      this.busy.delete(node);
      if (run !== this.run) return;
      if (!children) return this.render();
      node.children = children;
    }
    node.open = open;
    this.render();
  }

  /** L'appel, ou la fonction appelée. */
  private async go(node: Node, site = 0): Promise<void> {
    this.chosen = node;
    if (this.stale) await this.refresh();
    this.render();
    const at = node.sites[site] ?? node.sites[0];
    if (this.direction === 'incoming' && at) this.onOpen(node.item.path, at.line, at.column);
    else this.onOpen(node.item.path, node.item.line, node.item.column);
  }

  /** Une fonction qui se rappelle, même par d'autres, s'ouvrirait sans fin. */
  private loops(node: Node): boolean {
    for (let p = node.parent; p; p = p.parent) if (same(p.item, node.item)) return true;
    return false;
  }

  private key(e: KeyboardEvent, node: Node): void {
    const row = e.currentTarget as HTMLElement;
    const list = [...this.rows.values()];
    const step = (by: number) => list[list.indexOf(row) + by]?.focus();
    if (e.target !== row) return;
    if (e.key === 'Enter') void attempt(() => this.go(node));
    else if (e.key === ' ') void attempt(() => this.toggle(node));
    else if (e.key === 'ArrowDown') step(1);
    else if (e.key === 'ArrowUp') step(-1);
    else if (e.key === 'ArrowRight') node.open ? step(1) : void attempt(() => this.toggle(node, true));
    else if (e.key === 'ArrowLeft') {
      if (node.open) void attempt(() => this.toggle(node, false));
      else if (node.parent) this.rows.get(node.parent)?.focus();
    } else return;
    e.preventDefault();
    e.stopPropagation();
  }

  private rows = new Map<Node, HTMLElement>();
  private render(): void {
    if (!this.root) return;
    const focused = this.element.contains(document.activeElement);
    const { scrollTop } = this.element;
    this.rows = new Map();
    this.element.replaceChildren(...this.draw(this.root, 0));
    this.element.scrollTop = scrollTop;
    if (focused) this.rows.get(this.chosen!)?.focus();
  }

  private draw(node: Node, depth: number): HTMLElement[] {
    const { item, sites } = node;
    const loops = this.loops(node);
    const incoming = this.direction === 'incoming' && !!node.parent;
    const arrow = this.busy.has(node) ? 'loading codicon-modifier-spin' : node.open ? 'chevron-down' : 'chevron-right';
    const path = folderOf(item.path) ? shownPath(item.path) : item.detail || item.path;
    const row = h('div', {
      class: `row ${node === this.chosen ? 'chosen' : ''}`, role: 'treeitem', tabIndex: 0, ariaLevel: String(depth + 1), ariaExpanded: loops ? undefined : String(node.open),
      title: incoming ? tr`Aller à l’appel` : tr`Aller à la fonction`,
      onclick: () => void attempt(() => this.go(node)), onkeydown: (e: KeyboardEvent) => this.key(e, node),
    },
      h('span', { class: `codicon codicon-${loops ? 'blank' : arrow}`, ariaHidden: 'true', onclick: (e: MouseEvent) => {
        e.stopPropagation();
        void attempt(() => this.toggle(node));
      } }),
      icon(item.kind === 6 ? 'symbol-method' : item.kind === 12 ? 'symbol-function' : 'symbol-misc'),
      h('span', {}, item.name),
      loops && h('small', {}, tr`(récursif)`),
      h('small', {}, incoming ? path : `${path}:${item.line}`),
      ...(incoming ? sites.slice(0, MAX_SITES).map((s, i) => h('button', { class: 'call-site', tabIndex: -1, title: tr`Aller à l’appel, ligne ${s.line}`, onclick: (e: MouseEvent) => {
        e.stopPropagation();
        void attempt(() => this.go(node, i));
      } }, String(s.line))) : []),
      incoming && sites.length > MAX_SITES && h('small', {}, `+${sites.length - MAX_SITES}`));
    row.style.paddingLeft = `${8 + depth * 16}px`;
    this.rows.set(node, row);
    if (!node.open) return [row];
    const below = (node.children ?? []).flatMap((c) => this.draw(c, depth + 1));
    if (!below.length) {
      const none = h('p', { class: 'hint' }, this.direction === 'incoming' ? tr`Aucun appel trouvé` : tr`N’appelle aucune fonction`);
      none.style.paddingLeft = `${30 + (depth + 1) * 16}px`;
      return [row, none];
    }
    return [row, ...below];
  }
}
