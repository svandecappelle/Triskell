import { allFiles, type FileTree, fileTree } from '../shared/file-tree';
import { graph } from '../shared/git-graph';
import type { GitBlameCommit, GitBranch, GitCarried, GitChange, GitCommit, GitComparison, GitFile, GitHunk, GitOperation, GitStash, GitStatus, Folder } from '../shared/types';
import { api, basename, dirname, folderOf, gitAt, workspace } from './context';
import type { EditorArea } from './editor';
import { drawRow } from './git-graph';
import { ask, attempt, cleanError, contextMenu, h, icon, iconButton, pick, toast } from './ui';

export const LABELS: Record<string, string> = { M: 'Modifié', A: 'Ajouté', D: 'Supprimé', R: 'Renommé', C: 'Copié', T: 'Type modifié', U: 'Conflit', '?': 'Non suivi' };
const OPERATIONS = { merge: 'Fusion', rebase: 'Rebasage', 'cherry-pick': 'Report de commit', revert: 'Annulation de commit' };
/** Titres des deux volets d'un conflit : lors d'un rebasage, « actuelle » désigne la branche d'arrivée. */
const SIDES: Record<GitOperation | 'stash', [string, string]> = {
  merge: ['Votre version', 'Version fusionnée'], rebase: ['Branche d’arrivée', 'Votre commit'], 'cherry-pick': ['Votre version', 'Commit reporté'],
  revert: ['Votre version', 'Avant le commit annulé'], stash: ['Votre version', 'Remise'],
};
const DELETED: Record<string, string> = { UD: 'supprimé dans la version entrante', DU: 'supprimé dans la version actuelle', DD: 'supprimé des deux côtés' };
/** Les deux versions existent : il y a quelque chose à comparer. */
const hasSides = (f: GitFile) => f.conflict?.kind === 'UU' || f.conflict?.kind === 'AA';
const PAGE = 50;
/** Au-delà, une liste de fichiers ne se lit plus et ralentit la vue. */
const MAX_FILES = 500;
/** Git refuse d'écraser des modifications non validées. */
const BLOCKED = /would be overwritten by|You have unstaged changes|index contains uncommitted changes/;
/** Le dépôt distant a des commits absents d'ici ; « [remote rejected] » est un refus de ses règles, que récupérer n'arrangerait pas. */
const REJECTED = /! \[rejected\]/;

const relativeFormat = new Intl.RelativeTimeFormat('fr', { numeric: 'auto' });
export function ago(time: number): string {
  const seconds = time - Date.now() / 1000;
  for (const [unit, size] of [['year', 31_536_000], ['month', 2_592_000], ['day', 86_400], ['hour', 3600], ['minute', 60]] as const) {
    if (Math.abs(seconds) >= size) return relativeFormat.format(Math.round(seconds / size), unit);
  }
  return 'à l’instant';
}

/** Partie de la vue où se trouve un fichier, et sa ligne : un même fichier peut être indexé et modifié. */
const groupOf = (f: GitFile) => (f.status === 'U' ? 'conflicts' : f.staged ? 'staged' : 'changes');
const keyOf = (f: GitFile) => `${groupOf(f)}:${f.path}`;

/** État d'un dépôt, et de quoi l'interroger. */
export interface Repository {
  status: GitStatus;
  git: ReturnType<typeof gitAt>;
}
interface Data {
  commits: GitCommit[];
  branches: GitBranch[];
  stashes: GitStash[];
  remotes: string[];
  /** Lignes ajoutées et supprimées, par état puis par fichier : voir `keyOf`. */
  lines: Map<string, [number, number]>;
}
/** Ce que montre une comparaison. */
interface DiffContent {
  original: string;
  modified: string;
  hunks: GitHunk[];
}
interface OpenDiff extends DiffContent {
  key: string;
  file: GitFile;
  /** Numéro de la lecture qui a donné ce contenu. */
  asked: number;
}
const sameDiff = (a: DiffContent, b: DiffContent) => a.original === b.original && a.modified === b.modified && a.hunks.map((x) => x.id).join() === b.hunks.map((x) => x.id).join();

/** Un des deux côtés d'une comparaison ; `branch` : suivie quand elle avance. */
interface Side {
  hash: string;
  label: string;
  branch?: string;
}
interface Comparison extends GitComparison {
  from: Side;
  to: Side;
  /** Seulement ce que l'arrivée apporte depuis l'ancêtre commun. */
  fromBase: boolean;
}
const branchKey = (b: GitBranch) => `${b.remote ? 'remotes' : 'heads'}/${b.name}`;
const sideOf = (b: GitBranch): Side => ({ hash: b.hash, label: b.name, branch: branchKey(b) });
const sideAt = (c: GitCommit): Side => ({ hash: c.hash, label: c.hash.slice(0, 7) });

/** Dépôt d'un dossier ouvert : sa partie de la vue Git, et ce qu'on y fait. */
class Repo {
  readonly body = h('div', {});
  /** Titre et boutons, montrés seulement quand plusieurs dossiers sont ouverts. */
  readonly head = h('div', { class: 'repo-line', hidden: true });
  readonly element = h('div', { class: 'repo' }, this.head, this.body);
  readonly git: ReturnType<typeof gitAt>;
  status?: GitStatus;
  /** Le dossier n'est plus ouvert : les réponses en route ne comptent plus. */
  gone = false;
  private readonly message = h('textarea', { placeholder: 'Message de commit (Ctrl+Entrée)', ariaLabel: 'Message de commit', rows: 3 });
  private readonly amend = h('input', { type: 'checkbox', onchange: () => void this.toggleAmend() });
  private data: Data = { commits: [], branches: [], stashes: [], remotes: [], lines: new Map() };
  /** Lecture en cours ; finie quand ce qui est montré est à jour. */
  private reading?: Promise<boolean>;
  private again = false;
  private busy = '';

  private readonly collapsed: Set<string>;
  private readonly details = new Map<string, { message?: string; changes: GitChange[] }>();
  /** Dossiers repliés de l'arbre des fichiers. */
  private readonly folded = new Set<string>();
  /** Ligne choisie : ses boutons restent visibles. */
  private chosen = '';
  private limit = PAGE;
  private all = false;
  private file = '';
  private readonly query = h('input', { type: 'search', placeholder: 'Chercher : message, auteur, identifiant', ariaLabel: 'Chercher dans l’historique', spellcheck: false });
  private typing?: number;
  private comparison?: Comparison;
  /** Comparaisons ouvertes, par clé d'onglet, et la dernière, seule dotée d'outils. */
  private readonly diffs = new Map<string, OpenDiff>();
  private lastDiff = '';
  /** Numéro de la dernière lecture de comparaison demandée. */
  private diffAsked = 0;
  /** Une comparaison tout juste lue prend sa place. */
  private placing = false;
  /** Commit demandé depuis l'éditeur, montré même s'il est loin dans l'historique. */
  private pinned?: GitBlameCommit;

  constructor(readonly folder: Folder, private readonly view: GitView, private readonly editors: EditorArea) {
    this.git = gitAt(folder.root);
    // Un dossier ajouté commence replié sur l'essentiel : plusieurs historiques rempliraient la vue.
    this.collapsed = new Set(JSON.parse(localStorage.getItem(this.collapsedKey) ?? (this.isMain ? '["branches"]' : '["branches","history"]')));
    this.message.addEventListener('keydown', (e) => e.key === 'Enter' && e.ctrlKey && void this.commit());
    this.query.addEventListener('input', () => {
      clearTimeout(this.typing);
      this.typing = window.setTimeout(() => ((this.limit = PAGE), void this.refresh()), 250);
    });
    this.query.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || !this.query.value) return;
      e.preventDefault();
      this.query.value = '';
      this.query.dispatchEvent(new Event('input'));
    });
  }

  private get isMain(): boolean {
    return this.folder.root === workspace.root;
  }
  private get collapsedKey(): string {
    return this.isMain ? 'git-collapsed' : `git-collapsed:${this.folder.root}`;
  }
  /** Replié en entier, sous son seul titre. */
  get closed(): boolean {
    return this.view.several && this.collapsed.has('all');
  }
  set closed(closed: boolean) {
    if (closed) this.collapsed.add('all');
    else this.collapsed.delete('all');
    this.saveCollapsed();
  }
  private saveCollapsed(): void {
    localStorage.setItem(this.collapsedKey, JSON.stringify([...this.collapsed]));
  }
  /** Précise le dépôt quand il y en a plusieurs. */
  private named = (text: string) => (this.view.several ? `${this.view.nameOf(this)} : ${text}` : text);

  menu(e: MouseEvent): void {
    if (!this.status?.repo) return;
    contextMenu(e, [
      { label: 'Vérifier les nouveautés distantes (fetch)', run: () => void this.fetch() },
      { label: 'Nouvelle branche…', run: () => void this.newBranch() },
      { label: 'Fusionner une branche…', run: () => void this.pickMerge() },
      { label: 'Comparer deux branches ou commits…', run: () => void this.pickComparison() },
      { label: 'Annuler le dernier commit…', run: () => void this.undoCommit() },
      { label: 'Ajouter un dépôt distant…', run: () => void this.addRemote() },
    ]);
  }

  /** Au retour, l'état est postérieur à l'appel, même si une lecture était déjà en cours. */
  async refresh(): Promise<void> {
    if (!this.folder.trusted) {
      this.body.replaceChildren(h('p', { class: 'hint' }, 'Git est désactivé : ce dossier n’est pas approuvé.'));
      return;
    }
    if (this.reading) {
      this.again = true;
      await this.reading;
      return;
    }
    this.reading = this.read();
    if (!(await this.reading)) return;
    await this.refreshMerges();
    await this.refreshDiff();
  }

  /** Vrai si l'état a été lu et affiché. */
  private async read(): Promise<boolean> {
    // Dossier retiré pendant la lecture : son erreur n'intéresse plus personne.
    const read = <T>(run: () => Promise<T>) => attempt(() => run().catch((e) => {
      if (!this.gone) throw e;
      return undefined;
    }));
    const status = await read(() => this.git.gitStatus());
    // L'historique et les branches ne sont lus que si la vue est affichée.
    if (status?.repo && !this.gone && this.view.shows(this)) {
      const [commits, branches, stashes, remotes, stats] = await Promise.all([
        read(() => this.git.gitLog({ limit: this.limit, all: this.all, path: this.file || undefined, search: this.query.value })), read(() => this.git.gitBranches()), read(() => this.git.gitStashes()),
        read(() => this.git.gitRemotes()), status.files.length ? read(() => this.git.gitStats()) : undefined,
      ]);
      this.data = { commits: commits ?? [], branches: branches ?? [], stashes: stashes ?? [], remotes: remotes ?? [], lines: new Map((['staged', 'changes'] as const).flatMap((g) => (stats?.[g] ?? []).map(([path, ...n]) => [`${g}:${path}`, n]))) };
      if (this.comparison && branches) await this.followBranches(branches);
    }
    if (this.again && !this.gone) {
      this.again = false;
      return this.read();
    }
    this.reading = undefined;
    if (this.gone || !status) return false;
    const interrupted = status.operation && status.operation !== this.status?.operation;
    this.status = status;
    this.view.changed(this);
    this.render();
    if (interrupted) this.element.scrollIntoView({ block: 'start' });
    return true;
  }

  /** Une seule commande qui modifie le dépôt à la fois. */
  private async act(label: string, action: () => Promise<unknown>, done?: string): Promise<boolean> {
    if (this.busy) {
      toast(this.named(`Git est occupé : ${this.busy}`));
      return false;
    }
    this.busy = label;
    this.element.classList.add('busy');
    const conflicts = (s?: GitStatus) => s?.files.filter((f) => f.status === 'U').length ?? 0;
    const before = conflicts(this.status);
    let error = '';
    try {
      await action();
    } catch (e) {
      error = cleanError(e);
    }
    this.busy = '';
    this.element.classList.remove('busy');
    await this.refresh();
    if (error && conflicts(this.status) > before) toast(this.named('Des fichiers sont en conflit : réglez-les dans la section « Conflits ».'), 'error');
    else if (error) toast(this.named(error), 'error');
    else if (done) toast(this.named(done));
    return !error;
  }

  /** Action que des modifications en cours peuvent empêcher : propose alors de les mettre de côté, d'agir, puis de les reprendre. */
  private async withChanges(label: string, to: string, run: (carry: boolean) => Promise<GitCarried | void>): Promise<boolean> {
    let blocked = false;
    const ok = await this.act(label, () => run(false).catch((e) => {
      if (!(blocked = BLOCKED.test(cleanError(e)))) throw e;
    }));
    if (!blocked) return ok;
    if ((await api.confirm(this.named(`Vos modifications en cours empêchent de ${to}`), `Triskell peut les mettre de côté, ${to}, puis les reprendre, fichiers non suivis compris.`, ['Remiser, puis reprendre', 'Annuler'])) !== 0) return false;
    const result: GitCarried = { kept: false };
    const done = await this.act(label, async () => {
      Object.assign(result, await run(true));
      if (result.error) throw new Error(result.error);
    });
    if (result.kept) toast(this.named(result.error ? 'Vos modifications attendent dans « Remises » : reprenez-les une fois le conflit réglé.'
      : this.status?.files.some((f) => f.status === 'U') ? 'Vos modifications sont en conflit avec les nouveaux fichiers : réglez-les dans la section « Conflits ». Une copie reste dans « Remises ».'
        : 'Vos modifications n’ont pas toutes pu être reprises : elles restent dans « Remises ».'), 'error');
    return done;
  }

  // ---- affichage ----
  render(): void {
    const s = this.status;
    if (!s) return;
    if (!s.repo) {
      this.body.replaceChildren(h('p', { class: 'hint' }, 'Ce dossier n’est pas un dépôt Git.'),
        h('div', { class: 'form' }, h('button', { class: 'primary', onclick: () => void this.act('initialisation', () => this.git.gitInit()) }, 'Initialiser un dépôt')));
      return;
    }
    const staged = s.files.filter((f) => f.staged);
    const conflicts = s.files.filter((f) => f.status === 'U');
    const changes = s.files.filter((f) => !f.staged && f.status !== 'U');
    const tracked = changes.filter((f) => f.status !== '?');
    const typing = [this.message, this.query].find((e) => e === document.activeElement);
    const focused = this.body.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.key : undefined;
    const scroll = this.view.scroller.scrollTop;
    const { commits, branches, stashes } = this.data;
    const all = !staged.length && !this.amend.checked && changes.length > 0;
    const count = all ? changes.length : staged.length;
    const canCommit = !conflicts.length && (count > 0 || this.amend.checked);

    this.body.replaceChildren(...[
      s.operation && this.operation(s, conflicts.length),
      h('div', { class: 'form' }, this.message,
        h('label', { class: 'check' }, this.amend, 'Corriger le dernier commit'),
        h('div', { class: 'pair' },
          h('button', { class: 'primary', disabled: !canCommit, title: all ? 'Rien n’est indexé : toutes les modifications seront validées' : '', onclick: () => void this.commit() },
            this.amend.checked ? 'Corriger le commit' : all ? `Tout valider (${count})` : `Valider ${count} fichier(s)`),
          h('button', { disabled: !canCommit, title: 'Valider puis envoyer au dépôt distant', onclick: () => void this.commit(true) }, 'et envoyer')),
        this.syncButton(s)),
      conflicts.length > 0 && this.files('conflicts', 'Conflits', conflicts),
      this.files('staged', 'Indexé', staged, iconButton('remove', 'Tout désindexer', () => void this.act('désindexation', () => this.git.gitUnstage(paths(staged))))),
      this.files('changes', 'Modifications', changes,
        tracked.length > 0 && iconButton('discard', 'Annuler toutes les modifications', () => void this.discardAll(tracked)),
        iconButton('add', 'Tout indexer', () => void this.act('indexation', () => this.git.gitStage(paths(changes))))),
      this.pinned && this.section('pinned', `Commit ${this.pinned.hash.slice(0, 7)}`, () => [this.detail(this.details.get(this.pinned!.hash)!, `${this.pinned!.author}, ${ago(this.pinned!.time)}`, this.pinned!.hash.slice(0, 7))], iconButton('close', 'Fermer', () => {
        this.details.delete(this.pinned!.hash);
        this.pinned = undefined;
        this.render();
      })),
      this.comparison && this.section('compare', 'Comparaison', () => this.compared(this.comparison!),
        iconButton('arrow-swap', 'Inverser le sens', () => void this.compare(this.comparison!.to, this.comparison!.from, false)),
        iconButton('close', 'Fermer la comparaison', () => {
          this.comparison = undefined;
          this.render();
        })),
      stashes.length > 0 && this.section('stashes', `Remises (${stashes.length})`, () => stashes.map((x) => this.stashRow(x))),
      this.section('branches', `Branches (${branches.filter((b) => !b.remote).length})`, () => branches.map((b) => this.branchRow(b)), iconButton('add', 'Nouvelle branche', () => void this.newBranch())),
      this.section('history', this.file ? `Historique : ${basename(this.file)}` : 'Historique', () => this.history(commits),
        iconButton('git-compare', 'Comparer deux branches ou commits…', () => void this.pickComparison()),
        this.file ? iconButton('close', 'Revenir à l’historique complet', () => void this.showHistory('')) : iconButton('git-merge', this.all ? 'Voir la branche actuelle seulement' : 'Voir toutes les branches', () => {
          this.all = !this.all;
          void this.refresh();
        })),
    ].filter((x): x is HTMLElement => !!x));
    this.view.scroller.scrollTop = scroll;
    typing?.focus({ preventScroll: true });
    // Chaque lecture refait les lignes : sans cela, le clavier perdrait la sienne.
    if (focused) this.rows.find((r) => r.dataset.key === focused)?.focus({ preventScroll: true });
  }

  /** Récupérer puis envoyer, en un bouton ; les nombres datent de la dernière vérification du dépôt distant. */
  private syncButton(s: GitStatus): HTMLElement | false {
    const { branches, remotes } = this.data;
    if (s.operation || s.branch === '(detached)') return false;
    if (!s.upstream) return remotes.length > 0 && branches.some((b) => b.current) && h('button', { class: 'sync', title: `Créer « ${s.branch} » sur le dépôt distant, et l’y suivre`, onclick: () => void this.push() }, icon('cloud-upload'), 'Publier la branche');
    const title = s.ahead || s.behind ? [s.behind && `${s.behind} commit(s) à récupérer`, s.ahead && `${s.ahead} commit(s) à envoyer`].filter(Boolean).join(', ') : 'Chercher de nouveaux commits';
    return h('button', { class: 'sync', title: `${title} (${s.upstream})`, onclick: () => void this.sync() }, icon('sync'), ['Synchroniser', s.behind && `↓${s.behind}`, s.ahead && `↑${s.ahead}`].filter(Boolean).join(' '));
  }

  private get rows(): HTMLElement[] {
    return [...this.body.querySelectorAll<HTMLElement>('.row[data-key]')];
  }
  private choose(key: string): void {
    this.chosen = key;
    for (const r of this.rows) r.classList.toggle('chosen', r.dataset.key === key);
  }

  private section(id: string, title: string, rows: () => HTMLElement[], ...actions: (HTMLElement | false)[]): HTMLElement {
    const open = !this.collapsed.has(id);
    return h('div', { class: `git-${id}` },
      h('div', { class: 'group-line' },
        h('button', { class: 'group', ariaExpanded: String(open), onclick: () => {
          if (open) this.collapsed.add(id);
          else this.collapsed.delete(id);
          this.saveCollapsed();
          this.render();
        } }, icon(open ? 'chevron-down' : 'chevron-right'), h('span', {}, title)),
        ...actions),
      ...(open ? rows() : []));
  }

  /** `data-key` : ligne qu'on peut choisir. */
  private row(props: Record<string, any>, run: () => unknown, ...children: (Node | string | false)[]): HTMLElement {
    const key: string | undefined = props['data-key'];
    return h('div', { tabIndex: 0, ...props, class: `row ${props.class ?? ''} ${key && key === this.chosen ? 'chosen' : ''}`, onclick: () => (key && this.choose(key), run()), onkeydown: (e: KeyboardEvent) => e.key === 'Enter' && e.target === e.currentTarget && run() }, ...children);
  }

  private files(id: string, title: string, files: GitFile[], ...actions: (HTMLElement | false)[]): HTMLElement {
    const inTree = this.view.tree;
    const fileRow = (f: GitFile, depth = 0) => {
      const conflict = f.status === 'U';
      const lines = this.data.lines.get(keyOf(f));
      return this.row({ 'data-key': keyOf(f), style: inTree ? `padding-left:${12 + depth * 14}px` : undefined, title: `${LABELS[f.status] ?? f.status} : ${f.from ? `${f.from} → ` : ''}${f.path}`, oncontextmenu: (e: MouseEvent) => contextMenu(e, [
        { label: 'Ouvrir le fichier', run: () => void attempt(() => this.editors.open(this.full(f.path))) },
        { label: 'Historique du fichier', run: () => void this.showHistory(this.full(f.path)) },
      ]) }, () => void attempt(() => this.diff(f)),
        h('span', { class: `git-status s-${f.status === '?' ? 'new' : f.status}` }, f.status),
        h('span', {}, basename(f.path)), h('small', {}, [DELETED[f.conflict?.kind ?? ''], !inTree && f.path.includes('/') ? dirname(f.path) : ''].filter(Boolean).join(' · ')),
        !!lines && h('span', { class: 'git-lines', title: `${lines[0]} ligne(s) ajoutée(s), ${lines[1]} supprimée(s)` }, lines[0] > 0 && h('span', { class: 's-A' }, `+${lines[0]}`), lines[1] > 0 && h('span', { class: 's-D' }, `−${lines[1]}`)),
        h('span', { class: 'row-actions' },
          conflict && iconButton('arrow-left', 'Garder la version actuelle (HEAD)', () => void this.resolve(f, 'current')),
          conflict && iconButton('arrow-right', 'Prendre la version entrante', () => void this.resolve(f, 'incoming')),
          conflict && iconButton('check', 'Marquer comme résolu', () => void this.markResolved(f)),
          !f.staged && !conflict && iconButton('discard', 'Annuler les modifications', () => void this.discard(f)),
          !conflict && (f.staged ? iconButton('remove', 'Désindexer', () => void this.act('désindexation', () => this.git.gitUnstage(paths([f])))) : iconButton('add', 'Indexer', () => void this.act('indexation', () => this.git.gitStage([f.path]))))));
    };
    const dirRows = (dir: FileTree<GitFile>, depth: number): HTMLElement[] => {
      const key = `${id}/${dir.path}`;
      const open = !this.folded.has(key);
      const inside = allFiles(dir);
      const tracked = inside.filter((f) => f.status !== '?');
      return [
        this.row({ 'data-key': key, title: dir.path, ariaExpanded: String(open), style: `padding-left:${12 + depth * 14}px` }, () => {
          if (open) this.folded.add(key);
          else this.folded.delete(key);
          this.render();
        }, icon(open ? 'chevron-down' : 'chevron-right'), h('span', {}, dir.name), h('small', {}, String(inside.length)),
          id !== 'conflicts' && h('span', { class: 'row-actions' },
            id === 'changes' && tracked.length > 0 && iconButton('discard', 'Annuler les modifications de ce dossier', () => void this.discardAll(tracked)),
            id === 'changes' ? iconButton('add', 'Indexer ce dossier', () => void this.act('indexation', () => this.git.gitStage(paths(inside))))
              : iconButton('remove', 'Désindexer ce dossier', () => void this.act('désindexation', () => this.git.gitUnstage(paths(inside)))))),
        ...(open ? treeRows(dir, depth + 1) : []),
      ];
    };
    const treeRows = (dir: FileTree<GitFile>, depth: number): HTMLElement[] => [...dir.dirs.flatMap((d) => dirRows(d, depth)), ...dir.files.map((f) => fileRow(f, depth))];
    const layout = files.length > 0 && iconButton(inTree ? 'list-flat' : 'list-tree', inTree ? 'Afficher en liste' : 'Afficher en arbre', () => this.view.toggleTree());
    return this.section(id, `${title} (${files.length})`, () => (inTree ? treeRows(fileTree(files), 0) : files.map((f) => fileRow(f))), layout, ...(files.length ? actions : []));
  }

  private operation(s: GitStatus, conflicts: number): HTMLElement {
    const what = OPERATIONS[s.operation!];
    return h('div', { class: 'notice' },
      h('p', {}, `${what} en cours. ${conflicts ? `${conflicts} fichier(s) en conflit à régler.` : 'Tous les conflits sont réglés.'}`),
      h('div', { class: 'pair' },
        h('button', { class: 'primary', disabled: conflicts > 0, onclick: () => void this.act('fin de l’opération', () => this.git.gitFinish('continue'), `${what} : étape terminée`) }, 'Continuer'),
        h('button', { onclick: async () => {
          if ((await api.confirm(`Abandonner : ${what.toLowerCase()} ?`, 'Le dépôt reviendra à son état d’avant ; les conflits déjà réglés seront perdus.', ['Abandonner', 'Continuer'])) !== 0) return;
          const paths = s.files.filter((f) => f.conflict).map((f) => this.full(f.path));
          if (await this.act('abandon', () => this.git.gitFinish('abort'))) for (const p of paths) await this.editors.discardEdits(p);
        } }, 'Abandonner')));
  }

  // ---- fichiers et blocs ----
  private readonly full = (path: string) => `${this.status!.root}/${path}`;

  private async diff(f: GitFile): Promise<void> {
    if (hasSides(f)) return this.threeWay(f);
    if (f.status === '?' || f.status === 'U') return this.editors.open(this.full(f.path));
    const asked = ++this.diffAsked;
    this.showDiff(f, await this.readDiff(f), asked);
    this.choose(keyOf(f));
    // Le fichier a pu changer pendant la lecture, sans que l'actualisation connaisse déjà cette comparaison.
    if (asked !== this.diffAsked) await this.refreshDiff();
  }

  /**
   * Les blocs d'abord : si le fichier change entre les deux lectures, ils sont plus anciens que le texte.
   * Git refuse alors de les appliquer, au lieu d'agir sur un texte qui n'est pas affiché.
   */
  private async readDiff(f: GitFile): Promise<DiffContent> {
    const hunks = f.from ? [] : await this.git.gitHunks(f.path, f.staged);
    const [original, modified] = await Promise.all([
      this.git.gitContent(f.staged ? 'HEAD' : '', f.from ?? f.path),
      f.staged ? this.git.gitContent('', f.path) : f.status === 'D' ? '' : api.readFile(this.full(f.path)).then((r) => r.text),
    ]);
    return { original, modified, hunks };
  }
  /** `old` : comparaison déjà ouverte, à mettre à jour sur place. */
  private showDiff(f: GitFile, content: DiffContent, asked: number, old?: OpenDiff): void {
    const tools = content.hunks.length > 0 && (!old || old.key === this.lastDiff);
    this.placing = true;
    const key = this.editors.openDiff(this.full(f.path), `${basename(f.path)} (${f.staged ? 'indexé' : 'modifications'})`, content.original, content.modified, tools ? this.toolbar : undefined, !!old);
    this.placing = false;
    this.diffs.set(key, { key, file: f, asked, ...content });
    if (!old) this.lastDiff = key;
    this.updateToolbar();
  }

  /** Conflit en trois volets. */
  private async threeWay(f: GitFile, refresh = false): Promise<void> {
    const texts = await this.git.gitVersions(f.path);
    const titles = SIDES[this.status!.operation ?? 'stash'];
    await this.editors.openMerge(this.full(f.path), f.conflict!.versions, texts.map((text, i) => ({ title: titles[i], text })), () => void this.markResolved(f), refresh);
  }
  /** Suit ce que Git dit des conflits affichés : réglés ailleurs, abandonnés, ou remplacés par d'autres. */
  private async refreshMerges(): Promise<void> {
    for (const { path, id } of this.editors.merging) {
      if (!path.startsWith(`${this.status!.root}/`)) continue;
      const file = this.status!.files.find((f) => hasSides(f) && this.full(f.path) === path);
      if (!file) this.editors.endMerge(path);
      else if (file.conflict!.versions !== id) await attempt(() => this.threeWay(file, true));
    }
  }

  private readonly toolbar = h('div', { class: 'diff-tools' });
  private get hunkAt(): number {
    const line = this.editors.diffLine(this.lastDiff);
    const distance = ({ line: from, count }: GitHunk) => (line < from ? from - line : Math.max(0, line - (from + Math.max(count, 1) - 1)));
    const list = this.diffs.get(this.lastDiff)!.hunks;
    return list.reduce((best, x, i) => (distance(x) < distance(list[best]) ? i : best), 0);
  }
  updateToolbar(): void {
    const d = this.diffs.get(this.lastDiff);
    if (!d?.hunks.length || !this.editors.isActive(d.key)) return;
    const at = this.hunkAt;
    const go = (step: number) => {
      this.editors.revealDiffLine(d.key, d.hunks[(at + step + d.hunks.length) % d.hunks.length].line);
      this.updateToolbar();
    };
    const apply = (label: string, action: 'stage' | 'unstage' | 'discard') => void this.act(label, () => this.git.gitApplyHunk(d.file.path, d.file.staged, d.hunks[at].id, action));
    this.toolbar.replaceChildren(
      iconButton('arrow-up', 'Bloc précédent', () => go(-1)), iconButton('arrow-down', 'Bloc suivant', () => go(1)),
      h('span', {}, `Bloc ${at + 1} sur ${d.hunks.length}`), h('span', { class: 'spacer' }),
      ...(d.file.staged ? [h('button', { onclick: () => apply('désindexation', 'unstage') }, 'Désindexer ce bloc')] : [
        h('button', { onclick: async () => {
          if ((await api.confirm('Annuler ce bloc ?', 'Ces lignes modifiées seront perdues.', ['Annuler le bloc', 'Garder'])) === 0) apply('annulation', 'discard');
        } }, 'Annuler ce bloc'),
        h('button', { class: 'primary', onclick: () => apply('indexation', 'stage') }, 'Indexer ce bloc'),
      ]));
  }

  /** Un onglet revient à l'écran : sa comparaison n'a pas été suivie pendant qu'il était masqué. */
  diffBack(key: string): void {
    // Après l'affichage en cours, que fermer une comparaison sans objet perturberait.
    if (!this.placing && this.diffs.has(key)) queueMicrotask(() => void this.refreshDiff());
  }
  /** Recharge les comparaisons affichées dont le fichier ou l'index a changé. */
  private async refreshDiff(): Promise<void> {
    const asked = ++this.diffAsked;
    for (const key of [...this.diffs.keys()]) if (!this.editors.hasTab(key)) this.diffs.delete(key);
    await Promise.all([...this.diffs.values()].filter((d) => this.editors.isActive(d.key)).map((d) => this.reloadDiff(d, asked)));
  }
  private async reloadDiff(d: OpenDiff, asked: number): Promise<void> {
    const file = this.status!.files.find((f) => f.path === d.file.path && f.staged === d.file.staged);
    if (!file || file.status === '?' || file.status === 'U') {
      this.diffs.delete(d.key);
      return this.editors.closeDiff(d.key);
    }
    const content = await attempt(() => this.readDiff(file));
    // Entre-temps, l'onglet a pu se fermer, ou une lecture plus récente finir la première.
    const shown = this.diffs.get(d.key);
    if (!content || !shown || !this.editors.hasTab(d.key) || asked < shown.asked) return;
    shown.asked = asked;
    if (sameDiff(content, shown)) return;
    const line = this.editors.diffLine(d.key);
    this.showDiff(file, content, asked, shown);
    if (this.editors.isActive(d.key)) this.editors.revealDiffLine(d.key, line);
  }

  private async discard(f: GitFile): Promise<void> {
    const untracked = f.status === '?';
    const choice = await api.confirm(
      untracked ? `Mettre « ${f.path} » à la corbeille ?` : `Annuler les modifications de « ${f.path} » ?`,
      untracked ? 'Ce fichier n’est pas suivi par Git.' : 'Cette action est définitive.',
      [untracked ? 'Mettre à la corbeille' : 'Annuler les modifications', 'Garder'],
    );
    if (choice === 0) await this.act('annulation', () => (untracked ? this.git.gitTrash(f.path) : this.git.gitDiscard([f.path])));
  }
  private async discardAll(files: GitFile[]): Promise<void> {
    const choice = await api.confirm(`Annuler les modifications de ${files.length} fichier(s) ?`, `Cette action est définitive. Les fichiers non suivis et ce qui est indexé sont gardés.\n\n${files.slice(0, 15).map((f) => f.path).join('\n')}${files.length > 15 ? '\n…' : ''}`, ['Annuler les modifications', 'Garder']);
    if (choice === 0) await this.act('annulation', () => this.git.gitDiscard(paths(files)));
  }

  private async resolve(f: GitFile, side: 'current' | 'incoming'): Promise<void> {
    const choice = await api.confirm(`Garder la version ${side === 'current' ? 'actuelle' : 'entrante'} de « ${f.path} » ?`, 'L’autre version et vos retouches dans ce fichier seront écartées.', ['Garder cette version', 'Annuler']);
    if (choice === 0 && (await this.act('résolution', () => this.git.gitResolve(f.path, side)))) await this.editors.discardEdits(this.full(f.path));
  }
  private async markResolved(f: GitFile): Promise<void> {
    if (!(await this.editors.saved(this.full(f.path)))) return;
    const text = await api.readFile(this.full(f.path)).then((r) => r.text, () => '');
    if (/^(<{7}|>{7}) /m.test(text) && (await api.confirm(`« ${f.path} » contient encore des marques de conflit`, 'Des lignes <<<<<<< ou >>>>>>> restent dans le fichier enregistré.', ['Marquer quand même', 'Annuler'])) !== 0) return;
    await this.act('résolution', () => this.git.gitStage([f.path]));
  }

  // ---- commits ----
  private async toggleAmend(): Promise<void> {
    if (this.amend.checked && !this.message.value.trim()) this.message.value = (await attempt(() => this.git.gitLastMessage())) ?? '';
    this.render();
  }

  /** Vrai si le dernier commit existe déjà sur le dépôt distant et que l'utilisateur renonce à le réécrire. */
  private async keepsPushed(): Promise<boolean> {
    if (!this.status!.upstream || this.status!.ahead > 0) return false;
    return (await api.confirm('Ce commit est déjà envoyé', 'Le réécrire fera diverger votre branche de celle de vos collègues.', ['Réécrire quand même', 'Annuler'])) !== 0;
  }

  private async commit(push = false): Promise<void> {
    if (!this.status?.repo) return;
    const message = this.message.value.trim();
    if (!message) return toast('Écrivez un message de commit', 'error');
    const amend = this.amend.checked;
    const { files } = this.status;
    if (files.some((f) => f.status === 'U')) return toast('Réglez d’abord les conflits', 'error');
    const all = !amend && !files.some((f) => f.staged);
    if (all && !files.length) return toast('Rien à valider');
    if (amend && (await this.keepsPushed())) return;
    const ok = await this.act('commit', async () => {
      if (all) await this.git.gitStage(paths(files));
      await this.git.gitCommit(message, amend);
      this.message.value = '';
      this.amend.checked = false;
    });
    if (ok && push) await this.push();
  }

  private async undoCommit(): Promise<void> {
    const [last] = await this.git.gitLog({ limit: 1 });
    if (!last || (await this.keepsPushed())) return;
    if ((await api.confirm(`Annuler le commit « ${last.subject} » ?`, 'Ses modifications restent indexées et son message revient dans la zone de saisie.', ['Annuler le commit', 'Garder'])) !== 0) return;
    await this.act('annulation du commit', async () => {
      const message = await this.git.gitUndoCommit();
      if (!this.message.value.trim()) this.message.value = message;
    });
  }

  /** Limite l'historique à un fichier ; chaîne vide pour tout voir. */
  async showHistory(path: string): Promise<void> {
    const root = this.status?.root ?? this.folder.root;
    this.file = path.startsWith(`${root}/`) ? path.slice(root.length + 1) : '';
    this.limit = PAGE;
    this.collapsed.delete('history');
    await this.refresh();
    if (this.file) this.body.querySelector('.git-history')?.scrollIntoView({ block: 'start' });
  }

  private history(commits: GitCommit[]): HTMLElement[] {
    const search = this.query.value.trim();
    // Des commits choisis ne se suivent pas : rien à relier.
    const rows = this.file || search ? [] : graph(commits);
    const columns = Math.max(1, ...rows.map((r) => 1 + Math.max(r.lane, ...r.through, ...r.up, ...r.down)));
    const elsewhere = search && !this.all && !this.file;
    return [
      h('div', { class: 'form' }, this.query),
      ...commits.flatMap((c, i) => this.commitRow(c, rows[i] && drawRow(rows[i], columns))),
      ...(commits.length ? [] : [h('p', { class: 'hint' }, search ? 'Aucun commit trouvé.' : 'Aucun commit.')]),
      ...(!commits.length && elsewhere ? [h('div', { class: 'form' }, h('button', { onclick: () => ((this.all = true), void this.refresh()) }, 'Chercher dans toutes les branches'))] : []),
      ...(commits.length >= this.limit ? [h('div', { class: 'form' }, h('button', { onclick: () => ((this.limit += PAGE * 2), void this.refresh()) }, 'Afficher plus de commits'))] : []),
    ];
  }

  private commitRow(c: GitCommit, drawing?: SVGElement): HTMLElement[] {
    const detail = c.hash === this.pinned?.hash ? undefined : this.details.get(c.hash);
    return [
      this.row({ class: `commit ${detail ? 'selected' : ''}`, title: `${c.hash.slice(0, 10)} · ${c.author}, ${new Date(c.time * 1000).toLocaleString('fr')}\n${c.subject}`, oncontextmenu: (e: MouseEvent) => this.commitMenu(e, c) }, () => void this.toggleDetail(c.hash, () => this.git.gitShow(c.hash)),
        ...(drawing ? [drawing] : []),
        ...c.refs.filter((r) => !r.endsWith('/HEAD')).map((r) => h('span', { class: `ref ${r.startsWith('HEAD') ? 'head' : ''}`, title: r }, r.replace(/^HEAD -> |^tag: /, ''))),
        h('span', {}, c.subject), h('small', {}, ago(c.time))),
      ...(detail ? [this.detail(detail, `${c.author}, ${ago(c.time)}`, c.hash.slice(0, 7))] : []),
    ];
  }

  async searchHistory(): Promise<void> {
    this.collapsed.delete('history');
    await this.refresh();
    if (!this.status?.repo) return;
    this.body.querySelector('.git-history')?.scrollIntoView({ block: 'start' });
    this.query.focus({ preventScroll: true });
    this.query.select();
  }

  // ---- comparaison de deux commits ou branches ----
  async pickComparison(from?: Side): Promise<void> {
    if (!this.status?.repo) return;
    const read = await attempt(() => Promise.all([this.git.gitBranches(), this.git.gitLog({ limit: 300, all: true })]));
    if (!read) return;
    const [branches, commits] = read;
    const sides = [
      ...branches.map((b) => ({ side: sideOf(b), label: b.name, detail: b.current ? 'branche actuelle' : b.remote ? 'branche distante' : 'branche' })),
      ...commits.map((c) => ({ side: sideAt(c), label: `${c.hash.slice(0, 7)} ${c.subject}`, detail: ago(c.time) })),
    ];
    const choose = async (title: string) => {
      const choice = await pick(this.named(title), sides.map(({ label, detail }, i) => ({ label, detail, value: String(i) })).filter((_, i) => sides[i].side.label !== from?.label));
      return choice === null ? undefined : sides[Number(choice)].side;
    };
    from ??= await choose('Comparer : branche ou commit de départ');
    const to = from && (await choose(`Comparer « ${from.label} » avec`));
    if (from && to) await this.compare(from, to);
  }

  /** `forward` : va du plus ancien au plus récent quand l'un contient l'autre. */
  private async compare(from: Side, to: Side, forward = true): Promise<void> {
    let found = await attempt(() => this.git.gitCompare(from.hash, to.hash, false));
    if (found && forward && !found.ahead.count && found.behind.count) {
      [from, to] = [to, from];
      found = await attempt(() => this.git.gitCompare(from.hash, to.hash, false));
    }
    if (!found) return;
    this.comparison = { ...found, from, to, fromBase: false };
    this.collapsed.delete('compare');
    this.render();
    this.body.querySelector('.git-compare')?.scrollIntoView({ block: 'nearest' });
  }

  /** Une branche comparée a pu avancer ; disparue, elle reste comparée là où elle était. */
  private async followBranches(branches: GitBranch[]): Promise<void> {
    const old = this.comparison!;
    const now = (s: Side): Side => ({ ...s, hash: branches.find((b) => branchKey(b) === s.branch)?.hash ?? s.hash });
    const [from, to] = [now(old.from), now(old.to)];
    if (from.hash === old.from.hash && to.hash === old.to.hash) return;
    const found = await attempt(() => this.git.gitCompare(from.hash, to.hash, old.fromBase));
    // Fermée ou remplacée pendant la lecture.
    if (found && this.comparison === old) this.comparison = { ...old, ...found, from, to };
  }

  private compared(c: Comparison): HTMLElement[] {
    const only = (id: 'ahead' | 'behind', side: Side) => {
      const { count, commits } = c[id];
      if (!count) return [];
      const key = `compare/${id}`;
      const open = this.folded.has(key); // ici, replié au départ
      return [
        this.row({ 'data-key': key, ariaExpanded: String(open) }, () => {
          if (open) this.folded.delete(key);
          else this.folded.add(key);
          this.render();
        }, icon(open ? 'chevron-down' : 'chevron-right'), h('span', {}, `Seulement dans ${side.label}`), h('small', {}, `${count} commit(s)`)),
        ...(open ? commits.flatMap((x) => this.commitRow(x)) : []),
        ...(open && count > commits.length ? [h('p', { class: 'hint' }, `Les ${commits.length} plus récents sont montrés.`)] : []),
      ];
    };
    const base = h('input', { type: 'checkbox', checked: c.fromBase, onchange: () => void attempt(async () => {
      const fromBase = !c.fromBase;
      const found = await this.git.gitCompare(c.from.hash, c.to.hash, fromBase);
      if (this.comparison === c) this.comparison = { ...c, ...found, fromBase };
      this.render();
    }) });
    const { length } = c.changes;
    return [
      h('p', { class: 'hint compare-title' }, `${c.from.label} → ${c.to.label}`),
      ...only('ahead', c.to), ...only('behind', c.from),
      ...(c.ahead.count && c.behind.count ? [h('div', { class: 'form' }, h('label', { class: 'check', title: 'Compare à partir du dernier commit commun aux deux' }, base, `Seulement ce qu’apporte ${c.to.label}`))] : []),
      this.detail({ changes: c.changes }, length ? `${length} fichier(s) différent(s)` : 'Aucune différence entre les fichiers', `${c.from.label} → ${c.to.label}`),
    ];
  }

  /** `line` : ouvre aussi la comparaison du fichier d'où vient ce commit, à cette ligne. */
  async showCommit(commit: GitBlameCommit, line?: number): Promise<void> {
    const detail = await attempt(() => this.git.gitShow(commit.hash));
    if (!detail) return;
    this.details.set(commit.hash, detail);
    this.pinned = commit;
    this.collapsed.delete('pinned');
    const change = line && detail.changes.find((c) => c.path === commit.path);
    if (change) await attempt(async () => this.editors.revealDiffLine(await this.openCommitted(change, commit.hash.slice(0, 7)), line));
    await this.refresh();
    this.body.querySelector('.git-pinned')?.scrollIntoView({ block: 'start' });
  }

  /** Compare un fichier avant et après un commit ou une remise ; rend la clé de l'onglet. */
  private async openCommitted(c: GitChange, label: string): Promise<string> {
    const [before, after] = await Promise.all([c.status === 'A' ? '' : this.git.gitContent(c.before, c.from), c.status === 'D' ? '' : this.git.gitContent(c.after, c.path)]);
    return this.editors.openDiff(this.full(c.path), `${basename(c.path)} (${label})`, before, after);
  }

  /** Compare un fichier à l'index, à partir d'une ligne. */
  async openChange(path: string, line: number): Promise<void> {
    await this.refresh();
    const file = this.status?.files.find((f) => !f.staged && this.full(f.path) === path);
    if (!file) return toast('Enregistrez le fichier pour voir la comparaison');
    await attempt(() => this.diff(file));
    if (this.diffs.has(this.lastDiff)) this.editors.revealDiffLine(this.lastDiff, line);
  }

  private async toggleDetail(hash: string, load: () => Promise<{ message?: string; changes: GitChange[] }>): Promise<void> {
    if (hash === this.pinned?.hash) return this.body.querySelector('.git-pinned')?.scrollIntoView({ block: 'start' });
    if (!this.details.delete(hash)) {
      const detail = await attempt(load);
      if (detail) this.details.set(hash, detail);
    }
    this.render();
  }

  private detail({ message, changes }: { message?: string; changes: GitChange[] }, by: string, label: string): HTMLElement {
    return h('div', { class: 'commit-detail' },
      message !== undefined && h('p', {}, message), h('small', { class: 'hint-inline' }, by),
      ...changes.slice(0, MAX_FILES).map((c) => this.row({ title: `${LABELS[c.status] ?? c.status} : ${c.from === c.path ? '' : `${c.from} → `}${c.path}` }, () => void attempt(() => this.openCommitted(c, label)), h('span', { class: `git-status s-${c.status}` }, c.status), h('span', {}, basename(c.path)), h('small', {}, c.path.includes('/') ? dirname(c.path) : ''))),
      changes.length > MAX_FILES && h('small', { class: 'hint-inline' }, `… et ${changes.length - MAX_FILES} autres`));
  }

  private commitMenu(e: MouseEvent, c: GitCommit): void {
    contextMenu(e, [
      { label: 'Copier l’identifiant', run: () => void navigator.clipboard.writeText(c.hash) },
      { label: 'Comparer avec…', run: () => void this.pickComparison(sideAt(c)) },
      { label: 'Nouvelle branche à partir d’ici…', run: () => void this.newBranch(c.hash) },
      { label: 'Reporter sur la branche actuelle (cherry-pick)', run: () => void this.act('report', () => this.git.gitCherryPick(c.hash), 'Commit reporté') },
      { label: 'Annuler par un nouveau commit (revert)', run: () => void this.act('annulation', () => this.git.gitRevert(c.hash), 'Commit inverse créé') },
    ]);
  }

  // ---- branches et dépôt distant ----
  private branchRow(b: GitBranch): HTMLElement {
    const sync = [b.ahead && `↑${b.ahead}`, b.behind && `↓${b.behind}`].filter(Boolean).join(' ');
    const switchTo = () => !b.current && void this.checkout(b);
    // Un simple clic ne fait rien : changer de branche par mégarde remplace les fichiers ouverts.
    const key = `branch:${b.name}`;
    return h('div', { tabIndex: 0, 'data-key': key, class: `row ${b.current ? 'selected' : ''} ${key === this.chosen ? 'chosen' : ''}`, onclick: () => this.choose(key), title: `${b.upstream ? `${b.name} suit ${b.upstream}` : b.name}${b.current ? '' : '\nDouble-clic ou Entrée : passer sur cette branche'}`,
      ondblclick: (e: MouseEvent) => !(e.target as Element).closest('.row-actions') && switchTo(), onkeydown: (e: KeyboardEvent) => e.key === 'Enter' && e.target === e.currentTarget && switchTo() },
      icon(b.current ? 'check' : b.remote ? 'cloud' : 'git-branch'), h('span', {}, b.name), h('small', {}, sync),
      h('span', { class: 'row-actions' },
        !b.current && iconButton('arrow-swap', 'Passer sur cette branche', switchTo),
        !b.current && iconButton('git-compare', 'Comparer avec la branche actuelle', () => void this.compareWithCurrent(b)),
        !b.current && iconButton('git-merge', 'Fusionner dans la branche actuelle', () => void this.merge(b.name)),
        !b.remote && iconButton('edit', 'Renommer', () => void this.renameBranch(b)),
        !b.remote && !b.current && iconButton('trash', 'Supprimer la branche locale', () => void this.deleteBranch(b))));
  }

  private async compareWithCurrent(b: GitBranch): Promise<void> {
    const current = this.data.branches.find((x) => x.current);
    // Sur un commit détaché, il n'y a pas de branche actuelle.
    const [head] = current ? [] : ((await attempt(() => this.git.gitLog({ limit: 1 }))) ?? []);
    const from = current ? sideOf(current) : head && sideAt(head);
    if (from) await this.compare(from, sideOf(b));
  }
  private checkout = (b: GitBranch) => this.withChanges('changement de branche', 'changer de branche', (carry) => this.git.gitCheckout(b.name, b.remote, carry));

  async switchBranch(): Promise<void> {
    if (!this.status?.repo) return;
    const branches = (await attempt(() => this.git.gitBranches())) ?? [];
    const NEW = '\0new';
    const choice = await pick(this.named('Changer de branche'), [{ label: '+ Nouvelle branche…', value: NEW }, ...branches.map((b, i) => ({ label: b.name, value: String(i), detail: b.current ? 'actuelle' : b.remote ? 'distante' : '' }))]);
    if (choice === NEW) await this.newBranch();
    else if (choice) await this.checkout(branches[Number(choice)]);
  }
  private async newBranch(from?: string): Promise<void> {
    const name = (await ask(this.named('Nom de la nouvelle branche')))?.trim();
    if (name) await this.act('création de branche', () => this.git.gitCreateBranch(name, from), `Vous êtes sur la branche ${name}`);
  }
  private async renameBranch(b: GitBranch): Promise<void> {
    const name = (await ask(`Nouveau nom de « ${b.name} »`, b.name))?.trim();
    if (name && name !== b.name) await this.act('renommage', () => this.git.gitRenameBranch(b.name, name));
  }
  private async deleteBranch(b: GitBranch): Promise<void> {
    if ((await api.confirm(`Supprimer la branche locale « ${b.name} » ?`, 'La branche distante, s’il y en a une, n’est pas touchée.', ['Supprimer', 'Annuler'])) !== 0) return;
    let unmerged = false;
    await this.act('suppression', () => this.git.gitDeleteBranch(b.name, false).catch((e) => {
      if (!(unmerged = cleanError(e).includes('not fully merged'))) throw e;
    }));
    if (unmerged && (await api.confirm(`« ${b.name} » contient des commits non fusionnés`, 'La supprimer les fera perdre.', ['Supprimer quand même', 'Garder'])) === 0) await this.act('suppression', () => this.git.gitDeleteBranch(b.name, true));
  }
  private async pickMerge(): Promise<void> {
    const others = this.data.branches.filter((b) => !b.current);
    if (!others.length) return toast('Il n’y a pas d’autre branche');
    const name = await pick(`Fusionner dans « ${this.status!.branch} »`, others.map((b) => ({ label: b.name, value: b.name, detail: b.remote ? 'distante' : '' })));
    if (name) await this.merge(name);
  }
  private merge = (name: string) => this.act('fusion', () => this.git.gitMerge(name), `« ${name} » est fusionnée`);

  fetch = () => this.act('vérification du dépôt distant', () => this.git.gitFetch(), 'Dépôt distant vérifié');

  /** Récupère, puis envoie s'il y a de quoi. */
  private async sync(): Promise<void> {
    if (!(await this.pull(true))) return;
    if (this.status!.ahead) await this.push();
    else toast(this.named('Branche à jour'));
  }

  /** Vrai si tout est récupéré ; `quiet` : la suite dira si tout s'est bien passé. */
  async pull(quiet = false): Promise<boolean> {
    let diverged = false;
    const ok = await this.pullAs('ff', (e) => (diverged = /fast-forward|divergent/i.test(cleanError(e))));
    const done = (yes: boolean) => {
      if (yes && !quiet) toast(this.named('Branche à jour'));
      return yes;
    };
    if (!diverged) return done(ok);
    const choice = await api.confirm(this.named('Votre branche et la branche distante ont divergé'), 'Fusionner garde les deux lignes de commits. Rebaser replace vos commits après ceux du dépôt distant.', ['Fusionner', 'Rebaser', 'Annuler']);
    return done(choice < 2 && (await this.pullAs(choice === 0 ? 'merge' : 'rebase')));
  }
  private pullAs = (mode: 'ff' | 'merge' | 'rebase', expected: (e: unknown) => boolean = () => false) =>
    this.withChanges('récupération', 'récupérer les nouveautés', (carry) => this.git.gitPull(mode, carry).catch((e) => {
      if (!expected(e)) throw e;
    }));

  async push(): Promise<void> {
    if (!this.status?.repo) return;
    if (!(await attempt(() => this.git.gitRemotes()))?.length && !(await this.addRemote())) return;
    let rejected = false;
    const ok = await this.act('envoi', () => this.git.gitPush().catch((e) => {
      if (!(rejected = REJECTED.test(cleanError(e)))) throw e;
    }));
    if (!rejected) return void (ok && toast(this.named('Commits envoyés')));
    const choice = await api.confirm(this.named('Le dépôt distant contient des commits que vous n’avez pas'), 'Il faut les récupérer avant d’envoyer les vôtres. Fusionner garde les deux lignes de commits ; rebaser replace les vôtres après ceux du dépôt distant.\n\nSi vous avez corrigé un commit déjà envoyé, son ancienne version reviendra : annulez, et voyez avec vos collègues.', ['Fusionner puis envoyer', 'Rebaser puis envoyer', 'Annuler']);
    if (choice < 2 && (await this.pullAs(choice === 0 ? 'merge' : 'rebase'))) await this.push();
  }
  private async addRemote(): Promise<boolean> {
    const url = (await ask(this.named('Adresse du dépôt distant (origin)')))?.trim();
    return !!url && this.act('ajout du dépôt distant', () => this.git.gitAddRemote(url), 'Dépôt distant ajouté');
  }

  // ---- remises ----
  async stash(): Promise<void> {
    if (!this.status?.repo) return;
    if (!this.status.files.length) return toast(this.named('Rien à remiser'));
    const message = await ask(this.named('Description de la remise (facultative)'));
    if (message !== null) await this.act('remise', () => this.git.gitStashPush(message.trim()), 'Modifications mises de côté');
  }
  private stashRow(x: GitStash): HTMLElement {
    const detail = this.details.get(x.hash);
    const message = x.message.replace(/^(On|WIP on) [^:]+: /, '');
    const row = this.row({ 'data-key': `stash:${x.hash}`, title: `${x.message}\n${ago(x.time)}`, class: detail ? 'selected' : '' }, () => void this.toggleDetail(x.hash, async () => ({ changes: await this.git.gitStashShow(x.hash) })),
      icon('archive'), h('span', {}, message), h('small', {}, ago(x.time)),
      h('span', { class: 'row-actions' },
        iconButton('check', 'Reprendre et retirer de la liste', () => void this.act('reprise', () => this.git.gitStashDo('pop', x), 'Modifications reprises')),
        iconButton('copy', 'Appliquer en gardant la remise', () => void this.act('reprise', () => this.git.gitStashDo('apply', x), 'Modifications appliquées')),
        iconButton('trash', 'Supprimer la remise', async () => {
          if ((await api.confirm(`Supprimer la remise « ${message} » ?`, 'Ses modifications seront perdues.', ['Supprimer', 'Garder'])) === 0) await this.act('suppression', () => this.git.gitStashDo('drop', x));
        })));
    return detail ? h('div', {}, row, this.detail(detail, ago(x.time), 'remise')) : row;
  }
}

/** Tous les dépôts des dossiers ouverts. */
export class GitView {
  readonly element: HTMLElement;
  readonly scroller = h('div', { class: 'scroll' });
  /** L'état d'un dépôt a été relu. */
  onStatus: (repo: Repository) => void = () => {};
  /** Fichiers rangés par dossier, dans tous les dépôts. */
  tree = localStorage.getItem('git-tree') === '1';
  private repos: Repo[] = [];
  /** Boutons de l'en-tête qui agissent sur un dépôt ; avec plusieurs, chacun a les siens. */
  private readonly tools: HTMLElement[];

  constructor(private readonly editors: EditorArea) {
    this.tools = this.buttons(() => this.current);
    this.element = h('section', { class: 'view' },
      h('header', {}, h('h2', {}, 'Git'), ...this.tools, iconButton('refresh', 'Actualiser', () => void this.refresh())),
      this.scroller);
    editors.onDiffCursor = () => this.repos.forEach((r) => r.updateToolbar());
    editors.onDiffShown = (key) => this.repos.forEach((r) => r.diffBack(key));
  }

  private buttons(repo: () => Repo | undefined): HTMLElement[] {
    return [
      iconButton('git-branch', 'Changer de branche', () => void repo()?.switchBranch()),
      iconButton('arrow-down', 'Récupérer (pull)', () => void repo()?.pull()),
      iconButton('arrow-up', 'Envoyer (push)', () => void repo()?.push()),
      iconButton('archive', 'Remiser les modifications', () => void repo()?.stash()),
      iconButton('ellipsis', 'Autres actions', (e) => repo()?.menu(e)),
    ];
  }

  toggleTree(): void {
    this.tree = !this.tree;
    localStorage.setItem('git-tree', this.tree ? '1' : '');
    for (const r of this.repos) r.render();
  }

  get several(): boolean {
    return workspace.folders.length > 1;
  }
  shows = (repo: Repo) => !this.element.hidden && !repo.closed && !repo.element.hidden;
  /** Dépôts lus, un seul par dépôt même si plusieurs dossiers en viennent. */
  get repositories(): Repository[] {
    return this.repos.filter((r) => r.status?.repo && !r.element.hidden).map((r) => ({ status: r.status!, git: r.git }));
  }

  /** Dépôt du fichier : le plus proche, si l'un en contient un autre. */
  private of(path: string): Repo | undefined {
    const known = this.repos.filter((r) => r.status?.repo && !r.element.hidden && path.startsWith(`${r.status.root}/`));
    return known.sort((a, b) => b.status!.root.length - a.status!.root.length)[0] ?? this.repos.find((r) => r.folder.root === folderOf(path)?.root);
  }
  /** Celui sur lequel agissent les commandes : le dépôt du fichier affiché, sinon le principal. */
  private get current(): Repo | undefined {
    const path = this.editors.focused.active?.path;
    return (path && this.of(path)) || this.repos[0];
  }

  /** Dossier ouvert, ajouté ou retiré. */
  async foldersChanged(): Promise<void> {
    const old = this.repos;
    this.repos = workspace.folders.filter((f) => !f.missing).map((f) => {
      const same = old.find((r) => r.folder.root === f.root && r.folder.trusted === f.trusted);
      return same ?? new Repo(f, this, this.editors);
    });
    for (const r of old) if (!this.repos.includes(r)) r.gone = true;
    this.scroller.replaceChildren(...this.repos.map((r) => r.element));
    for (const t of this.tools) t.hidden = this.several;
    this.arrange();
    await Promise.all(this.repos.map((r) => r.refresh()));
  }
  /** Oublie les dépôts du dossier précédent. */
  reset(): void {
    for (const r of this.repos) r.gone = true;
    this.repos = [];
    this.scroller.replaceChildren();
  }

  /** `paths` : fichiers modifiés ; seuls leurs dépôts sont relus. */
  async refresh(paths?: string[]): Promise<void> {
    const inside = (root: string) => paths!.some((p) => p === root || p.startsWith(`${root}/`));
    await Promise.all(this.repos.filter((r) => !paths || inside(r.folder.root) || (r.status?.repo && inside(r.status.root))).map((r) => r.refresh()));
  }

  changed(repo: Repo): void {
    this.arrange();
    this.onStatus({ status: repo.status!, git: repo.git });
  }

  private sharing = (repo: Repo) => this.repos.filter((r) => r === repo || (repo.status?.repo && r.status?.repo && r.status.root === repo.status.root));
  nameOf = (repo: Repo) => this.sharing(repo).map((r) => workspace.folders.find((f) => f.root === r.folder.root)?.name ?? r.folder.name).join(', ');

  /** Titres des dépôts. Deux dossiers d'un même dépôt n'ont qu'une partie. */
  private arrange(): void {
    for (const r of this.repos) {
      r.element.hidden = this.sharing(r)[0] !== r;
      r.head.hidden = !this.several;
      r.body.hidden = r.closed;
      if (!this.several) continue;
      const s = r.status;
      const state = !r.folder.trusted ? 'non approuvé' : !s ? '' : s.repo ? `${s.branch}${s.files.length ? ` · ${s.files.length} modif.` : ''}${s.ahead ? ` ↑${s.ahead}` : ''}${s.behind ? ` ↓${s.behind}` : ''}` : 'sans dépôt';
      r.head.replaceChildren(
        h('button', { class: 'group', title: r.folder.root, ariaExpanded: String(!r.closed), onclick: () => {
          r.closed = !r.closed;
          this.arrange();
          if (!r.closed) void r.refresh();
        } }, icon(r.closed ? 'chevron-right' : 'chevron-down'), h('span', { class: 'repo-name' }, h('span', {}, this.nameOf(r)), h('small', {}, state))),
        ...(s?.repo ? this.buttons(() => r) : []));
    }
  }

  /** Branche à montrer dans la barre d'état ; `name` seulement s'il faut préciser le dépôt. */
  get shown(): { name: string; status: GitStatus } | undefined {
    const r = this.current;
    return r?.status && { name: this.several ? this.nameOf(r) : '', status: r.status };
  }

  private with(path: string, run: (repo: Repo) => Promise<void>): Promise<void> | void {
    const repo = this.of(path);
    if (!repo) return toast('Ce fichier n’est dans aucun dépôt ouvert');
    if (!repo.folder.trusted) return toast('Git est désactivé : ce dossier n’est pas approuvé.', 'error');
    repo.closed = false;
    this.arrange();
    return run(repo);
  }
  showHistory = (path: string) => this.with(path, (r) => r.showHistory(path));
  showCommit = (commit: GitBlameCommit, path: string, line?: number) => this.with(path, (r) => r.showCommit(commit, line));
  openChange = (path: string, line: number) => this.with(path, (r) => r.openChange(path, line));
  switchBranch = () => this.current?.switchBranch();
  search = () => this.shown && this.with(`${this.shown.status.root}/`, (r) => r.searchHistory());
  compare = () => this.shown && this.with(`${this.shown.status.root}/`, (r) => r.pickComparison());
  fetch = () => this.current?.fetch();
  pull = () => this.current?.pull();
  push = () => this.current?.push();
  stash = () => this.current?.stash();
}

/** Un renommage se traite avec son ancien nom. */
const paths = (files: GitFile[]) => files.flatMap((f) => (f.from ? [f.from, f.path] : [f.path]));
