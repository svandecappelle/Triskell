import type { Entry, GitStatus } from '../shared/types';
import { api, basename, dirname, folderOf, gitAt, isAbsolute, relative, shownPath, workspace } from './context';
import { fileIconElement } from './file-icon';
import { LABELS } from './git';
import { ask, attempt, contextMenu, h, icon, iconButton } from './ui';
import { tr } from '../shared/i18n';

/** Du plus au moins pressant : un dossier montre l'état le plus fort de ce qu'il contient. */
const STRENGTH = ['U', 'D', 'M', 'T', 'R', 'C', 'A', '?'];
const stronger = (a: string | undefined, b: string) => (a === undefined || STRENGTH.indexOf(b) < STRENGTH.indexOf(a) ? b : a);

export class Explorer {
  readonly element: HTMLElement;
  onOpen: (path: string) => void = () => {};
  onOpenAside: (path: string) => void = () => {};
  /** Nouveau fichier demandé, à ranger dans ce dossier. */
  onNew: (folder: string) => void = () => {};
  onAddFolder: () => void = () => {};
  onRemoveFolder: (root: string) => void = () => {};
  onTerminal: (root: string) => void = () => {};
  onHistory: (path: string) => void = () => {};
  onCompare: (path: string) => void = () => {};
  onRenamed: (from: string, to: string) => void = () => {};
  private readonly tree = h('div', { class: 'tree', role: 'tree' });
  private expanded = new Set<string>();
  private children = new Map<string, Entry[]>();
  private selected = '';
  /** Fichiers modifiés selon Git, puis dossiers qui en contiennent, par chemin complet. */
  private changes = { files: new Map<string, { status: string; compare: boolean }>(), dirs: new Map<string, string>() };
  /** Fichiers et dossiers ignorés par Git, parmi ceux affichés. */
  private ignored = new Set<string>();
  private asked = 0;
  private rabbit?: () => void;

  constructor() {
    this.element = h('section', { class: 'view' },
      h('header', {}, h('h2', {}, tr`Explorateur`),
        iconButton('new-file', tr`Nouveau fichier (Ctrl+N)`, () => this.onNew(this.folder)),
        iconButton('new-folder', tr`Nouveau dossier`, () => void this.createFolder()),
        iconButton('root-folder', tr`Ajouter un dossier à l’espace de travail`, () => this.onAddFolder()),
        iconButton('refresh', tr`Actualiser`, () => void this.refresh())),
      this.tree);
  }

  async reset(): Promise<void> {
    this.expanded.clear();
    this.children.clear();
    this.selected = '';
    for (const f of workspace.folders) if (!f.missing) this.expanded.add(f.root);
    await this.refresh();
  }

  async expand(dir: string): Promise<void> {
    this.selected = dir;
    this.expanded.add(dir);
    await this.refresh();
    this.tree.querySelector('.selected')?.scrollIntoView({ block: 'nearest' });
  }

  async refresh(): Promise<void> {
    if (!workspace.root) return;
    // Rien à relire d'un dossier retiré.
    for (const d of this.expanded) if (!folderOf(d)) this.expanded.delete(d);
    const dirs = [...new Set([workspace.root, ...this.expanded])];
    await Promise.all(dirs.map(async (d) => {
      try {
        this.children.set(d, await api.listDir(d));
      } catch {
        this.expanded.delete(d);
        this.children.delete(d);
      }
    }));
    this.render();
    void this.readIgnored();
  }

  /** Après l'affichage, qui n'a pas à attendre Git. */
  private async readIgnored(): Promise<void> {
    const turn = ++this.asked;
    const shown = [...this.expanded, workspace.root];
    const lists = await Promise.all(workspace.folders.filter((f) => f.trusted && !f.missing).map((f) =>
      gitAt(f.root).gitIgnored(shown.filter((d) => folderOf(d) === f)).catch(() => [])));
    // Une demande plus récente répondra.
    if (turn !== this.asked) return;
    this.ignored = new Set(lists.flat());
    this.decorate();
  }
  /** Le contenu d'un dossier ignoré l'est aussi. */
  private isIgnored(path: string): boolean {
    for (let p = path; ; p = dirname(p)) {
      if (this.ignored.has(p)) return true;
      if (p === dirname(p)) return false;
    }
  }

  /** Ne relit que les dossiers affichés touchés par la modification. */
  async changed(paths: string[]): Promise<void> {
    // Un dossier peut être signalé lui-même, quand un de ses fichiers a disparu.
    const dirs = new Set(paths.flatMap((p) => [p, dirname(p)]));
    if ([workspace.root, ...this.expanded].some((d) => dirs.has(d))) await this.refresh();
  }

  /** Montre le fichier à la demande et lui donne le clavier ; faux s'il n'est pas dans l'arbre. */
  async show(path: string): Promise<boolean> {
    await this.reveal(path);
    const row = [...this.tree.querySelectorAll<HTMLElement>('.row')].find((r) => r.dataset.path === path);
    row?.scrollIntoView({ block: 'center' });
    row?.focus({ preventScroll: true });
    return !!row;
  }

  async reveal(path: string | null): Promise<void> {
    const root = path && folderOf(path)?.root;
    if (!path || !root || path === root) return;
    this.selected = path;
    let missing = false;
    for (let d = dirname(path); d.length >= root.length; d = dirname(d)) {
      if (!this.expanded.has(d)) missing = true;
      this.expanded.add(d);
    }
    if (missing) await this.refresh();
    else this.render();
    this.tree.querySelector('.selected')?.scrollIntoView({ block: 'nearest' });
  }

  /** État Git de tous les dépôts ouverts. */
  setGit(repositories: GitStatus[]): void {
    const [files, dirs] = [new Map<string, { status: string; compare: boolean }>(), new Map<string, string>()];
    for (const { root, files: list } of repositories) {
      for (const f of list) {
        const path = `${root}/${f.path}`;
        const before = files.get(path);
        // Indexé puis retouché : c'est la retouche qui reste à traiter.
        files.set(path, { status: before && f.staged ? before.status : f.status, compare: before?.compare || (!f.staged && (f.status === 'M' || f.status === 'T')) });
        for (let d = path; d !== root; ) {
          d = dirname(d);
          dirs.set(d, stronger(dirs.get(d), f.status));
        }
      }
    }
    this.changes = { files, dirs };
    this.decorate();
  }

  /** Change les lignes en place : les refaire déplacerait le clavier et la souris. */
  private decorate(): void {
    for (const row of this.tree.querySelectorAll<HTMLElement>('.row[data-path]')) {
      const path = row.dataset.path!;
      const file = this.changes.files.get(path)?.status;
      const status = file ?? this.changes.dirs.get(path);
      const title = row.dataset.title!;
      // Un fichier suivi malgré tout montre son état, pas l'exclusion.
      const ignored = !status && this.isIgnored(path);
      row.classList.toggle('ignored', ignored);
      if (!status) {
        delete row.dataset.git;
        delete row.dataset.mark;
        row.title = ignored ? tr`${title}\nIgnoré par Git` : title;
        continue;
      }
      row.dataset.git = status === '?' ? 'new' : status;
      row.dataset.mark = file ?? '●';
      row.title = `${title}\n${file ? LABELS[file] ?? file : status === 'U' ? tr`Contient des conflits` : tr`Contient des modifications`}`;
    }
  }

  private render(): void {
    const rows: HTMLElement[] = [];
    const visit = (dir: string, depth: number) => {
      for (const e of this.children.get(dir) ?? []) {
        const open = this.expanded.has(e.path);
        rows.push(h('div', {
          class: `row ${e.path === this.selected ? 'selected' : ''}`,
          role: 'treeitem',
          tabIndex: 0,
          'data-path': e.path,
          'data-title': shownPath(e.path),
          title: shownPath(e.path),
          ariaExpanded: e.dir ? String(open) : undefined,
          style: `padding-left:${8 + depth * 14}px`,
          onclick: () => void this.activate(e),
          onkeydown: (ev: KeyboardEvent) => this.key(ev, e),
          oncontextmenu: (ev: MouseEvent) => this.menu(ev, e),
        }, e.dir ? icon(open ? 'chevron-down' : 'chevron-right') : fileIconElement(e.name), h('span', {}, e.name)));
        if (e.dir && open) visit(e.path, depth + 1);
      }
    };
    if (workspace.folders.length < 2) visit(workspace.root, 0);
    else for (const [i, f] of workspace.folders.entries()) {
      const open = this.expanded.has(f.root);
      const entry = { name: f.name, path: f.root, dir: true };
      const note = f.missing ? tr`introuvable` : i === 0 ? tr`principal` : f.trusted ? '' : tr`non approuvé`;
      const title = `${f.root}${i === 0 ? tr`\nDossier principal : le rouvrir rouvre aussi les autres` : ''}`;
      rows.push(h('div', {
        class: `row root ${f.missing ? 'missing' : ''} ${f.root === this.selected ? 'selected' : ''}`,
        role: 'treeitem',
        tabIndex: 0,
        'data-path': f.root,
        'data-title': title,
        title,
        ariaExpanded: String(open),
        style: 'padding-left:8px',
        onclick: () => void this.activate(entry),
        onkeydown: (ev: KeyboardEvent) => this.key(ev, entry),
        oncontextmenu: (ev: MouseEvent) => this.menu(ev, entry),
      }, icon(open ? 'chevron-down' : 'chevron-right'), h('span', {}, f.name), note && h('small', {}, note)));
      if (open) visit(f.root, 1);
    }
    if (this.rabbit) rows.push(this.rabbitRow(this.rabbit));
    const active = this.tree.contains(document.activeElement) ? (document.activeElement as HTMLElement) : undefined;
    this.tree.replaceChildren(...rows);
    this.decorate();
    // La même ligne, ou la ligne choisie si elle a disparu.
    if (active) (rows.find((r) => r.dataset.path && r.dataset.path === active.dataset.path) ?? this.tree.querySelector<HTMLElement>('.selected'))?.focus({ preventScroll: true });
  }

  /** Faux fichier, jamais écrit sur le disque. */
  setRabbit(run?: () => void): void {
    if (!!run === !!this.rabbit) return;
    this.rabbit = run;
    if (workspace.root) this.render();
  }

  private rabbitRow(run: () => void): HTMLElement {
    return h('div', {
      class: 'row rabbit',
      role: 'treeitem',
      tabIndex: 0,
      title: tr`Suis-moi`,
      style: 'padding-left:8px',
      onclick: run,
      onkeydown: (ev: KeyboardEvent) => {
        if (ev.key === 'Enter' || ev.key === ' ') run();
        else if (ev.key === 'ArrowUp') ((ev.currentTarget as HTMLElement).previousElementSibling as HTMLElement)?.focus();
        else return;
        ev.preventDefault();
        ev.stopPropagation();
      },
    }, fileIconElement('lapin_blanc.txt'), h('span', {}, 'lapin_blanc.txt'));
  }

  private key(ev: KeyboardEvent, e: Entry): void {
    const row = ev.currentTarget as HTMLElement;
    if (ev.key === 'Enter' || ev.key === ' ') void this.activate(e);
    else if (ev.key === 'ArrowDown') (row.nextElementSibling as HTMLElement)?.focus();
    else if (ev.key === 'ArrowUp') (row.previousElementSibling as HTMLElement)?.focus();
    else if (this.isRoot(e.path)) return;
    else if (ev.key === 'F2') void this.rename(e);
    else if (ev.key === 'Delete') void this.trash(e);
    else return;
    ev.preventDefault();
    ev.stopPropagation();
  }

  private async activate(e: Entry): Promise<void> {
    this.selected = e.path;
    if (workspace.folders.some((f) => f.missing && f.root === e.path)) return this.render();
    if (!e.dir) {
      this.render();
      return this.onOpen(e.path);
    }
    if (this.expanded.delete(e.path)) return this.render();
    this.expanded.add(e.path);
    this.children.set(e.path, (await attempt(() => api.listDir(e.path))) ?? []);
    this.render();
    void this.readIgnored();
  }

  private menu(ev: MouseEvent, e: Entry): void {
    this.selected = e.path;
    this.render();
    const folder = this.isRoot(e.path) && folderOf(e.path);
    if (folder) {
      return contextMenu(ev, [
        ...(folder.missing ? [] : [
          { label: tr`Nouveau fichier`, run: () => this.onNew(this.folder) },
          { label: tr`Nouveau dossier…`, run: () => void this.createFolder() },
          ...(folder.trusted ? [{ label: tr`Ouvrir un terminal ici`, run: () => this.onTerminal(folder.root) }] : []),
        ]),
        { label: tr`Ajouter un dossier à l’espace de travail…`, run: () => this.onAddFolder() },
        { label: tr`Copier le chemin`, run: () => void navigator.clipboard.writeText(folder.root) },
        ...(folder === workspace.folders[0] ? [] : [{ label: tr`Retirer de l’espace de travail`, run: () => this.onRemoveFolder(folder.root) }]),
      ]);
    }
    contextMenu(ev, [
      ...(e.dir ? [] : [{ label: tr`Ouvrir de l’autre côté`, run: () => this.onOpenAside(e.path) }]),
      { label: tr`Nouveau fichier`, run: () => this.onNew(this.folder) },
      { label: tr`Nouveau dossier…`, run: () => void this.createFolder() },
      { label: tr`Renommer…`, run: () => void this.rename(e) },
      { label: tr`Copier le chemin relatif`, run: () => void navigator.clipboard.writeText(e.path.slice(folderOf(e.path)!.root.length + 1)) },
      ...(this.changes.files.get(e.path)?.compare ? [{ label: tr`Voir les modifications`, run: () => this.onCompare(e.path) }] : []),
      ...(e.dir ? [] : [{ label: tr`Historique Git`, run: () => this.onHistory(e.path) }]),
      { label: tr`Mettre à la corbeille`, run: () => void this.trash(e) },
    ]);
  }

  private isRoot = (path: string) => workspace.folders.some((f) => f.root === path);

  /** Dossier sélectionné, ou celui du fichier sélectionné, terminé par « / » : relatif au dossier principal (vide à sa racine), complet dans un autre. */
  get folder(): string {
    if (!this.selected || !folderOf(this.selected)) return '';
    const isDir = this.isRoot(this.selected) || [...this.children.values()].flat().some((e) => e.dir && e.path === this.selected);
    const base = isDir ? this.selected : dirname(this.selected);
    return base === workspace.root ? '' : `${relative(base)}/`;
  }

  private async createFolder(): Promise<void> {
    if (!workspace.root) return;
    const name = await ask(tr`Nom du nouveau dossier`, this.folder);
    if (!name) return;
    const path = isAbsolute(name) ? name : `${workspace.root}/${name}`;
    await attempt(async () => {
      await api.createEntry(path, true);
      await this.refresh();
      await this.reveal(path);
    });
  }

  private async rename(e: Entry): Promise<void> {
    const name = await ask(tr`Nouveau nom`, basename(e.path));
    if (!name || name === e.name) return;
    const to = `${dirname(e.path)}/${name}`;
    await attempt(async () => {
      await api.renameEntry(e.path, to);
      this.selected = to;
      await this.refresh();
      this.onRenamed(e.path, to);
    });
  }

  private async trash(e: Entry): Promise<void> {
    const choice = await api.confirm(tr`Mettre « ${e.name} » à la corbeille ?`, shownPath(e.path), [tr`Mettre à la corbeille`, tr`Annuler`]);
    if (choice !== 0) return;
    await attempt(() => api.trashEntry(e.path));
    await this.refresh();
  }
}
