import type { GitFile, GitStatus } from '../shared/types';
import { api, basename, dirname, workspace } from './context';
import type { EditorArea } from './editor';
import { ask, attempt, h, iconButton, pick, toast } from './ui';

const LABELS: Record<string, string> = { M: 'Modifié', A: 'Ajouté', D: 'Supprimé', R: 'Renommé', C: 'Copié', T: 'Type modifié', U: 'Conflit', '?': 'Non suivi' };

export class GitView {
  readonly element: HTMLElement;
  onStatus: (s: GitStatus) => void = () => {};
  private readonly body = h('div', { class: 'scroll' });
  private readonly message = h('textarea', { placeholder: 'Message de commit (Ctrl+Entrée)', ariaLabel: 'Message de commit', rows: 3 });
  private status?: GitStatus;
  private running = false;
  private again = false;

  constructor(private readonly editors: EditorArea) {
    this.message.addEventListener('keydown', (e) => e.key === 'Enter' && e.ctrlKey && void this.commit());
    this.element = h('section', { class: 'view' },
      h('header', {}, h('h2', {}, 'Git'),
        iconButton('git-branch', 'Changer de branche', () => void this.switchBranch()),
        iconButton('arrow-down', 'Récupérer (pull)', () => void this.act(() => api.gitPull(), 'Branche à jour')),
        iconButton('arrow-up', 'Envoyer (push)', () => void this.act(() => api.gitPush(), 'Commits envoyés')),
        iconButton('refresh', 'Actualiser', () => void this.refresh())),
      this.body);
  }

  async refresh(): Promise<void> {
    if (!workspace.trusted) {
      this.body.replaceChildren(h('p', { class: 'hint' }, 'Git est désactivé : ce dossier n’est pas approuvé.'));
      return;
    }
    if (this.running) return void (this.again = true);
    this.running = true;
    this.status = await attempt(() => api.gitStatus());
    this.running = false;
    if (this.again) {
      this.again = false;
      return this.refresh();
    }
    if (!this.status) return;
    this.onStatus(this.status);
    await this.render(this.status);
  }

  private async act(action: () => Promise<unknown>, done?: string): Promise<void> {
    await attempt(async () => {
      await action();
      if (done) toast(done);
    });
    await this.refresh();
  }

  private async render(s: GitStatus): Promise<void> {
    if (!s.repo) {
      this.body.replaceChildren(h('p', { class: 'hint' }, 'Ce dossier n’est pas un dépôt Git.'), h('button', { class: 'primary', onclick: () => void this.act(() => api.gitInit()) }, 'Initialiser un dépôt'));
      return;
    }
    const staged = s.files.filter((f) => f.staged);
    const changes = s.files.filter((f) => !f.staged);
    const log = (await attempt(() => api.gitLog())) ?? [];
    const typing = document.activeElement === this.message;
    this.body.replaceChildren(
      h('div', { class: 'form' }, this.message,
        h('button', { class: 'primary', disabled: !staged.length, onclick: () => void this.commit() }, `Valider ${staged.length} fichier(s)`)),
      this.section('Indexé', staged, iconButton('remove', 'Tout désindexer', () => void this.act(() => api.gitUnstage(staged.map((f) => f.path))))),
      this.section('Modifications', changes, iconButton('add', 'Tout indexer', () => void this.act(() => api.gitStage(changes.map((f) => f.path))))),
      h('div', { class: 'group' }, 'Historique'),
      ...log.map((c) => h('div', { class: 'row static', title: `${c.hash} — ${c.author}, ${c.date}\n${c.subject}` }, h('small', { class: 'line-no' }, c.hash), h('span', {}, c.subject))),
    );
    if (typing) this.message.focus();
  }

  private section(title: string, files: GitFile[], action: HTMLElement): HTMLElement {
    return h('div', {},
      h('div', { class: 'group' }, h('span', {}, `${title} (${files.length})`), files.length > 0 && action),
      ...files.map((f) => h('div', { class: 'row', tabIndex: 0, title: `${LABELS[f.status] ?? f.status} : ${f.path}`, onclick: () => void this.diff(f), onkeydown: (e: KeyboardEvent) => e.key === 'Enter' && void this.diff(f) },
        h('span', { class: `git-status s-${f.status === '?' ? 'new' : f.status}` }, f.status),
        h('span', {}, basename(f.path)), h('small', {}, f.path.includes('/') ? dirname(f.path) : ''),
        h('span', { class: 'row-actions' },
          !f.staged && f.status !== 'U' && iconButton('discard', 'Annuler les modifications', () => void this.discard(f)),
          f.staged ? iconButton('remove', 'Désindexer', () => void this.act(() => api.gitUnstage([f.path]))) : iconButton('add', 'Indexer', () => void this.act(() => api.gitStage([f.path])))))),
    );
  }

  private async diff(f: GitFile): Promise<void> {
    await attempt(async () => {
      const full = `${this.status!.root}/${f.path}`;
      if (f.status === '?' || f.status === 'U') return this.editors.open(full);
      const original = await api.gitOriginal(f.path, f.staged);
      const modified = f.staged ? await api.gitIndexed(f.path) : f.status === 'D' ? '' : (await api.readFile(full)).text;
      this.editors.openDiff(full, `${basename(f.path)} (${f.staged ? 'indexé' : 'modifications'})`, original, modified);
    });
  }

  private async discard(f: GitFile): Promise<void> {
    const untracked = f.status === '?';
    const choice = await api.confirm(
      untracked ? `Mettre « ${f.path} » à la corbeille ?` : `Annuler les modifications de « ${f.path} » ?`,
      untracked ? 'Ce fichier n’est pas suivi par Git.' : 'Cette action est définitive.',
      [untracked ? 'Mettre à la corbeille' : 'Annuler les modifications', 'Garder'],
    );
    if (choice === 0) await this.act(() => api.gitDiscard(f.path, untracked));
  }

  private async commit(): Promise<void> {
    const message = this.message.value.trim();
    if (!message) return toast('Écrivez un message de commit', 'error');
    await attempt(async () => {
      await api.gitCommit(message);
      this.message.value = '';
    });
    await this.refresh();
  }

  async switchBranch(): Promise<void> {
    if (!this.status?.repo) return;
    const branches = (await attempt(() => api.gitBranches())) ?? [];
    const NEW = '\0new';
    const choice = await pick('Changer de branche', [{ label: '+ Nouvelle branche…', value: NEW }, ...branches.map((b) => ({ label: b, value: b, detail: b === this.status!.branch ? 'actuelle' : '' }))]);
    if (!choice) return;
    const name = choice === NEW ? await ask('Nom de la nouvelle branche') : choice;
    if (name) await this.act(() => api.gitCheckout(name, choice === NEW));
  }
}
