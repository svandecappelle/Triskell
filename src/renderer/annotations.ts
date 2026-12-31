/** Dans l'éditeur : lignes modifiées depuis l'index (marge) et auteur des lignes (blame). */
import * as monaco from 'monaco-editor';
import { diffLines, type LineChange } from '../shared/line-diff';
import type { GitBlameCommit } from '../shared/types';
import type { EditorArea } from './editor';
import type { Group } from './editor-group';
import { compareVersions } from './file-history';
import { ago, type Repository } from './git';
import { attempt, toast } from './ui';
import { formatLocale, tr } from '../shared/i18n';

const NBSP = '\u00a0';
const AUTHOR_WIDTH = 16;
const HASH_WIDTH = 7;
/** Lignes préparées de part et d'autre de l'écran. */
const AROUND = 60;
type Model = monaco.editor.ITextModel;

/** Choix communs aux deux côtés. */
const shown = { inline: localStorage.getItem('blame-inline') !== 'off', column: localStorage.getItem('blame-column') === 'on' };

/** Un même réglage et un même état Git pour chaque côté de l'éditeur. */
export class Annotations {
  onOpenChange: (path: string, line: number) => void = () => {};
  /** `line` : montrer aussi ce que le commit a changé dans ce fichier, à cette ligne. */
  onCommit: (commit: GitBlameCommit, path: string, line?: number) => void = () => {};
  onHistory: (path: string) => void = () => {};
  private repositories: Repository[] = [];
  private readonly sides: Side[] = [];

  constructor(private readonly editors: EditorArea) {
    editors.eachGroup((group) => this.sides.push(new Side(group, this)));
  }

  /** L'index, la branche ou le dossier a changé. */
  update(repositories: Repository[], changed?: Repository): void {
    this.repositories = repositories;
    // Un autre dépôt n'a rien changé au fichier affiché.
    for (const s of this.sides) if (!changed || !s.repository || s.repository.git === changed.git) void s.refresh();
  }
  /** Dépôt du fichier : le plus proche, si l'un en contient un autre. */
  repositoryOf = (path: string) => this.repositories.filter((r) => path.startsWith(`${r.status.root}/`)).sort((a, b) => b.status.root.length - a.status.root.length)[0] as Repository | undefined;
  private get side(): Side {
    return this.sides.find((s) => s.group === this.editors.focused)!;
  }
  goToChange = (step: 1 | -1) => this.side.goToChange(step);
  openCommit = () => this.side.openCommit();
  /** Ce qui a changé dans le fichier affiché : depuis le dernier commit, sinon par ce commit, puis de version en version. */
  async compareVersions(group = this.editors.focused): Promise<void> {
    const { path } = group;
    if (!path) return toast(tr`Aucun fichier enregistré à comparer`);
    const repository = this.repositoryOf(path);
    if (!repository) return toast(tr`Ce fichier n’est dans aucun dépôt ouvert`);
    await attempt(() => compareVersions(this.editors, repository, path, group.editor.getValue(), (commit) => this.onCommit(commit, path)));
  }
  toggleInline(): void {
    shown.inline = !shown.inline;
    localStorage.setItem('blame-inline', shown.inline ? 'on' : 'off');
    for (const s of this.sides) s.redraw();
  }
  toggleColumn(): void {
    shown.column = !shown.column;
    localStorage.setItem('blame-column', shown.column ? 'on' : 'off');
    if (shown.column && !this.side.tracked) toast(tr`Ce fichier n’est pas suivi par Git`);
    for (const s of this.sides) s.redraw();
  }
}

class Side {
  /** Lignes du fichier dans l'index ; absent s'il n'est pas suivi. */
  private base?: { model: Model; lines: string[] };
  private changes: LineChange[] = [];
  private blame?: { model: Model; version: number; commits: GitBlameCommit[]; lines: number[]; origins: number[] };
  private readonly marks: monaco.editor.IEditorDecorationsCollection;
  private readonly inline: monaco.editor.IEditorDecorationsCollection;
  private readonly column: monaco.editor.IEditorDecorationsCollection;
  /** Lignes qui portent la colonne des auteurs. */
  private columnAt?: { first: number; last: number };
  private request = 0;
  private diffTimer?: number;
  private blameTimer?: number;

  constructor(readonly group: Group, private readonly owner: Annotations) {
    const { editor } = group;
    editor.onDidChangeModel(() => void this.refresh());
    this.marks = editor.createDecorationsCollection();
    this.inline = editor.createDecorationsCollection();
    this.column = editor.createDecorationsCollection();
    editor.onDidChangeModelContent(() => {
      clearTimeout(this.diffTimer);
      this.diffTimer = window.setTimeout(() => this.drawChanges(), 100);
      this.scheduleBlame(600);
    });
    editor.onDidChangeCursorPosition(() => this.drawInline());
    editor.onDidScrollChange((e) => e.scrollTopChanged && this.drawColumn());
    editor.onDidLayoutChange(() => this.drawColumn());
    editor.onMouseDown((e) => {
      if (!e.event.leftButton || !e.target.position || !group.path) return;
      const on = (name: string) => e.target.element?.classList.contains(name);
      if (on('git-mark')) owner.onOpenChange(group.path, e.target.position.lineNumber);
      else if (on('blame-commit')) this.openChanges(e.target.position.lineNumber);
      else if (on('blame-column')) void this.openCommit(e.target.position.lineNumber);
    });
    const action = (id: string, label: string, order: number, run: () => unknown) => editor.addAction({ id, label, contextMenuGroupId: '9_git', contextMenuOrder: order, run: () => void run() });
    action('triskell.versions', tr`Git : comparer avec la version précédente`, 1, () => owner.compareVersions(group));
    action('triskell.history', tr`Git : historique du fichier`, 2, () => (group.path ? owner.onHistory(group.path) : toast(tr`Aucun fichier enregistré`)));
    action('triskell.lineCommit', tr`Git : voir le commit de cette ligne`, 3, () => this.openCommit());
    action('triskell.blameColumn', tr`Git : afficher ou masquer l’auteur de chaque ligne`, 4, () => owner.toggleColumn());
  }

  get tracked(): boolean {
    return !!this.base;
  }

  /** Recharge la référence du fichier affiché. */
  async refresh(): Promise<void> {
    const request = ++this.request;
    const model = this.group.editor.getModel();
    const { source } = this;
    if (this.base?.model !== model) this.base = undefined;
    if (this.blame?.model !== model) this.blame = undefined;
    const text = model && source ? await source.git.gitBase(source.path).catch(() => null) : null;
    if (request !== this.request) return;
    this.base = model && text !== null ? { model, lines: text.split(/\r?\n/) } : undefined;
    this.drawChanges();
    if (!this.base) this.blame = undefined;
    this.drawBlame();
    this.scheduleBlame(0);
  }

  get repository(): Repository | undefined {
    return this.group.path ? this.owner.repositoryOf(this.group.path) : undefined;
  }
  /** Fichier affiché, dans son dépôt. */
  private get source(): { git: Repository['git']; path: string } | undefined {
    const { repository } = this;
    return repository && { git: repository.git, path: this.group.path!.slice(repository.status.root.length + 1) };
  }

  // ---- marge ----
  private drawChanges(): void {
    const model = this.group.editor.getModel();
    const { base } = this;
    this.changes = base && base.model === model ? diffLines(base.lines, model.getLinesContent()) : [];
    this.marks.set(this.changes.map((c) => {
      const kind = !c.count ? 'deleted' : c.oldCount ? 'modified' : 'added';
      // Une suppression se marque sous la ligne qui la précède, ou au-dessus de la première.
      const first = c.count ? c.start + 1 : Math.max(1, c.start);
      const old = base!.lines.slice(c.oldStart, c.oldStart + Math.min(c.oldCount, 12)).join('\n');
      const color = { deleted: '--error', modified: '--accent', added: '--ok' }[kind];
      return {
        range: new monaco.Range(first, 1, Math.max(first, c.start + c.count), 1),
        options: {
          isWholeLine: true,
          linesDecorationsClassName: `git-mark git-${kind}${kind === 'deleted' && c.start === 0 ? ' git-top' : ''}`,
          linesDecorationsTooltip: tr`${{ deleted: tr`Lignes supprimées`, modified: tr`Lignes modifiées`, added: tr`Lignes ajoutées` }[kind]} (cliquer pour comparer)${old ? tr`\n\nAvant :\n${old}${c.oldCount > 12 ? '\n…' : ''}` : ''}`,
          overviewRuler: { color: getComputedStyle(document.documentElement).getPropertyValue(color).trim(), position: monaco.editor.OverviewRulerLane.Left },
          stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
        },
      };
    }));
  }

  /** Va à la modification suivante (1) ou précédente (-1), en boucle. */
  goToChange(step: 1 | -1): void {
    const { editor } = this.group;
    if (!this.changes.length) return toast(tr`Aucune modification dans ce fichier`);
    const lines = this.changes.map((c) => (c.count ? c.start + 1 : Math.max(1, c.start)));
    const here = editor.getPosition()?.lineNumber ?? 1;
    const line = step > 0 ? (lines.find((l) => l > here) ?? lines[0]) : (lines.findLast((l) => l < here) ?? lines.at(-1)!);
    editor.setPosition({ lineNumber: line, column: 1 });
    editor.revealLineInCenterIfOutsideViewport(line);
    editor.focus();
  }

  // ---- blame ----
  private scheduleBlame(delay: number): void {
    clearTimeout(this.blameTimer);
    if (shown.inline || shown.column) this.blameTimer = window.setTimeout(() => void this.loadBlame(), delay);
    this.drawInline();
  }

  private async loadBlame(): Promise<void> {
    const model = this.group.editor.getModel();
    const { source } = this;
    if (!model || !source || this.base?.model !== model) return;
    const version = model.getVersionId();
    const found = await source.git.gitBlame(source.path, model.getValue()).catch(() => null);
    // Le texte ou l'onglet a pu changer entre-temps : une autre demande suit.
    if (model !== this.group.editor.getModel() || version !== model.getVersionId()) return;
    this.blame = found ? { model, version, ...found } : undefined;
    this.drawBlame();
  }

  private commitAt(line: number): GitBlameCommit | undefined {
    const b = this.blame;
    return b && b.model === this.group.editor.getModel() && b.version === b.model.getVersionId() ? b.commits[b.lines[line - 1]] : undefined;
  }

  private drawBlame(): void {
    this.drawInline();
    this.columnAt = undefined;
    this.drawColumn();
  }

  /** Seulement autour de l'écran : décorer toutes les lignes d'un gros fichier fige l'éditeur. */
  private drawColumn(): void {
    const { editor } = this.group;
    const b = this.blame;
    if (!shown.column || !b || b.model !== editor.getModel()) return this.column.length ? this.column.clear() : undefined;
    const visible = editor.getVisibleRanges();
    if (!visible.length) return;
    const [top, bottom] = [visible[0].startLineNumber, visible.at(-1)!.endLineNumber];
    const old = this.columnAt;
    if (old && old.first <= Math.max(1, top - 5) && old.last >= Math.min(b.lines.length, bottom + 5)) return;
    // Texte modifié depuis : les numéros de ligne ne vont plus, une nouvelle lecture arrive.
    if (old && b.version !== b.model.getVersionId()) return;
    const [first, last] = [Math.max(1, top - AROUND), Math.min(b.lines.length, bottom + AROUND)];
    this.columnAt = { first, last };
    const label = ({ hash, author, time }: GitBlameCommit) => {
      const name = hash ? author : tr`Non validé`;
      return `${(name.length > AUTHOR_WIDTH ? `${name.slice(0, AUTHOR_WIDTH - 1)}…` : name).padEnd(AUTHOR_WIDTH)} ${hash ? new Date(time * 1000).toLocaleDateString(formatLocale(), { day: '2-digit', month: '2-digit', year: '2-digit' }) : ''.padEnd(8)} `;
    };
    const blank = NBSP.repeat(HASH_WIDTH + AUTHOR_WIDTH + 11);
    const cursorStops = monaco.editor.InjectedTextCursorStops.None;
    this.column.set(b.lines.slice(first - 1, last).map((c, i) => {
      const commit = b.commits[c];
      const text = label(commit).replaceAll(' ', NBSP);
      const author = (content: string) => ({ content, inlineClassName: 'blame-column', cursorStops });
      return {
        range: new monaco.Range(first + i, 1, first + i, 1),
        options: {
          showIfCollapsed: true,
          // Seule la première ligne d'un même commit porte son identifiant et son nom.
          ...(c === b.lines[first + i - 2] ? { before: author(blank) }
            : !commit.hash ? { before: author(NBSP.repeat(HASH_WIDTH + 1) + text) }
              : { before: { content: commit.hash.slice(0, HASH_WIDTH), inlineClassName: 'blame-commit', cursorStops }, after: author(NBSP + text) }),
        },
      };
    }));
  }

  private drawInline(): void {
    const { editor } = this.group;
    const line = editor.getPosition()?.lineNumber;
    const commit = shown.inline && line ? this.commitAt(line) : undefined;
    if (!commit) return this.inline.clear();
    const end = editor.getModel()!.getLineMaxColumn(line!);
    const text = commit.hash ? `${commit.author}, ${ago(commit.time)} · ${commit.subject}` : tr`Pas encore validé`;
    this.inline.set([{
      range: new monaco.Range(line!, end, line!, end),
      options: { showIfCollapsed: true, after: { content: `${NBSP.repeat(4)}${text.length > 100 ? `${text.slice(0, 99)}…` : text}`, inlineClassName: 'blame-inline', cursorStops: monaco.editor.InjectedTextCursorStops.None } },
    }]);
  }

  redraw(): void {
    this.drawBlame();
    this.scheduleBlame(0);
  }

  /** Montre le commit de cette ligne et ce qu'il a changé dans le fichier. */
  private openChanges(line: number): void {
    const commit = this.commitAt(line);
    if (commit?.hash) this.owner.onCommit(commit, this.group.path!, this.blame!.origins[line - 1]);
  }

  async openCommit(line = this.group.editor.getPosition()?.lineNumber ?? 1): Promise<void> {
    if (!shown.inline && !shown.column) await this.loadBlame();
    const commit = this.commitAt(line);
    if (!commit) toast(tr`Auteur inconnu pour cette ligne`);
    else if (!commit.hash) toast(tr`Cette ligne n’est pas encore validée`);
    else this.owner.onCommit(commit, this.group.path!);
  }
}
