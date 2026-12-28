/** Recherche et remplacement dans le projet. */
import { expand, type FileHits, fingerprint, type Hit, replaceHits, type SearchOptions } from '../shared/search';
import { api, shownPath } from './context';
import type { EditorArea } from './editor';
import { attempt, cleanError, h, iconButton, toast } from './ui';

interface Change {
  path: string;
  before: string;
  after: string;
}
const MAX_UNDO = 20;

export class SearchView {
  readonly element: HTMLElement;
  onOpen: (path: string, hit: Hit) => void = () => {};
  private readonly input = h('input', { type: 'search', placeholder: 'Rechercher dans le projet', ariaLabel: 'Rechercher dans le projet', spellcheck: false });
  private readonly replacement = h('input', { type: 'text', placeholder: 'Remplacer par', ariaLabel: 'Remplacer par', spellcheck: false, oninput: () => this.render() });
  private readonly files = h('input', { type: 'text', placeholder: 'Fichiers : *.go, !*_test.go, src/', ariaLabel: 'Fichiers à inclure ou à exclure', spellcheck: false });
  private readonly regex = h('input', { type: 'checkbox' });
  private readonly matchCase = h('input', { type: 'checkbox' });
  private readonly wholeWord = h('input', { type: 'checkbox' });
  private readonly ignored = h('input', { type: 'checkbox' });
  private readonly replaceAll = h('button', { type: 'button', class: 'primary', onclick: () => void this.confirmAll() });
  private readonly undoButton = h('button', { type: 'button', onclick: () => void this.undo() }, 'Annuler le dernier');
  private readonly replaceBar = h('div', { class: 'replace-bar' }, this.replaceAll, this.undoButton);
  private readonly results = h('div', { class: 'tree' });
  private readonly summary = h('p', { class: 'hint', role: 'status' });
  private run = 0;
  private found: FileHits[] = [];
  private truncated = false;
  /** Le mode de la recherche affichée, même si la case a changé depuis. */
  private isRegex = false;
  private replacing = false;
  private busy = false;
  private history: Change[][] = [];

  constructor(private readonly editors: EditorArea) {
    this.element = h('section', { class: 'view search' },
      h('header', {}, h('h2', {}, 'Recherche'), iconButton('replace-all', 'Afficher ou masquer le remplacement', () => this.setReplacing(!this.replacing))),
      h('form', { class: 'form', onsubmit: (e: Event) => (e.preventDefault(), void this.search()) },
        this.input, this.replacement, this.files,
        h('div', { class: 'checks' },
          h('label', {}, this.matchCase, 'Respecter la casse'), h('label', {}, this.wholeWord, 'Mot entier'), h('label', {}, this.regex, 'Expression régulière'), h('label', {}, this.ignored, 'Fichiers ignorés par Git')),
        // Entrée dans un champ lance la recherche, jamais un remplacement.
        h('button', { type: 'submit', hidden: true }), this.replaceBar),
      this.summary, this.results);
    this.setReplacing(false);
  }

  focus(text?: string, replacing = this.replacing): void {
    if (text) this.input.value = text;
    this.setReplacing(replacing);
    this.input.focus();
    this.input.select();
  }

  /** Changement de dossier. */
  reset(): void {
    this.run++;
    this.found = [];
    this.history = [];
    this.summary.textContent = '';
    this.render();
  }

  private setReplacing(on: boolean): void {
    this.replacing = on;
    this.replacement.hidden = this.replaceBar.hidden = !on;
    this.render();
  }

  private async search(): Promise<void> {
    const run = ++this.run;
    this.summary.textContent = 'Recherche…';
    const options: SearchOptions = { regex: this.regex.checked, caseSensitive: this.matchCase.checked, wholeWord: this.wholeWord.checked, files: this.files.value, ignored: this.ignored.checked };
    const result = await attempt(() => api.search(this.input.value, options, this.editors.unsaved()));
    if (run !== this.run) return;
    this.found = result?.files ?? [];
    this.truncated = !!result?.truncated;
    this.isRegex = options.regex;
    this.summarize(result ? undefined : '');
    this.render();
  }

  private summarize(text?: string): void {
    const count = this.count();
    this.summary.textContent = text ?? (count ? `${count}${this.truncated ? '+' : ''} occurrence(s) dans ${this.found.length} fichier(s)${this.truncated ? '. Liste incomplète : précisez la recherche.' : ''}` : 'Aucun résultat');
  }
  private count = () => this.found.reduce((n, f) => n + f.hits.length, 0);

  private render(): void {
    const count = this.count();
    this.replaceAll.textContent = `Tout remplacer (${count})`;
    this.replaceAll.disabled = !count || this.truncated || this.busy;
    this.replaceAll.title = this.truncated ? 'Trop d’occurrences pour toutes les vérifier : précisez la recherche' : '';
    this.undoButton.disabled = !this.history.length || this.busy;
    this.results.replaceChildren(...this.found.flatMap((file) => [
      h('div', { class: 'row search-file', title: file.path }, h('span', {}, shownPath(file.path)), h('small', {}, String(file.hits.length)), this.actions(file, file.hits, 'dans ce fichier')),
      ...file.hits.map((hit) => h('div', {
        class: 'row search-hit', tabIndex: 0,
        onclick: () => this.onOpen(file.path, hit),
        onkeydown: (e: KeyboardEvent) => e.key === 'Enter' && e.target === e.currentTarget && this.onOpen(file.path, hit),
      },
        h('small', { class: 'line-no' }, String(hit.line)),
        h('span', { class: 'code' }, hit.before, ...(this.replacing ? [h('del', {}, hit.match), h('ins', {}, expand(hit, this.replacement.value, this.isRegex).replaceAll('\n', '↵'))] : [h('mark', {}, hit.match)]), hit.after),
        this.actions(file, [hit], ''))),
    ]));
  }

  private actions(file: FileHits, hits: Hit[], where: string): HTMLElement {
    const label = (verb: string) => `${verb} ${where}`.trim();
    return h('span', { class: 'row-actions' },
      this.replacing && iconButton('replace', label('Remplacer'), () => void this.replace([[file, new Set(hits)]])),
      iconButton('close', label('Écarter'), () => {
        file.hits = file.hits.filter((x) => !hits.includes(x));
        this.found = this.found.filter((f) => f.hits.length);
        this.summarize();
        this.render();
      }));
  }

  private async confirmAll(): Promise<void> {
    const count = this.count();
    const template = this.replacement.value;
    const choice = await api.confirm(`Remplacer ${count} occurrence(s) dans ${this.found.length} fichier(s) ?`,
      `${template ? `Nouveau texte : « ${template} ».` : 'Le texte trouvé sera supprimé.'}\n\nLes fichiers sont enregistrés aussitôt, sauf ceux que vous êtes en train de modifier.`, ['Remplacer', 'Annuler']);
    if (choice === 0) await this.replace(this.found.map((f) => [f, new Set(f.hits)]));
  }

  private async replace(work: [FileHits, Set<Hit>][]): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    this.render();
    const template = this.replacement.value;
    const regex = this.isRegex;
    const changes: Change[] = [];
    const failures: string[] = [];
    let count = 0;
    try {
      for (const [file, chosen] of work) {
        try {
          let next!: ReturnType<typeof replaceHits>;
          const before = await this.rewrite(file.path, (text) => {
            if (fingerprint(text) !== file.hash) throw new Error('modifié depuis la recherche');
            next = replaceHits(text, file.hits, chosen, template, regex);
            return next;
          });
          changes.push({ path: file.path, before, after: next.text });
          count += chosen.size;
          file.hits = next.rest;
          file.hash = fingerprint(next.text);
        } catch (e) {
          failures.push(`${shownPath(file.path)} : ${reason(e)}`);
        }
      }
    } finally {
      this.busy = false;
    }
    if (changes.length) this.history = [...this.history, changes].slice(-MAX_UNDO);
    this.found = this.found.filter((f) => f.hits.length);
    this.summarize(`${count} remplacement(s) dans ${changes.length} fichier(s)${this.count() ? ` ; reste ${this.count()} occurrence(s)` : ''}`);
    this.render();
    this.report(failures, 'non remplacé(s). Relancez la recherche');
  }

  private async undo(): Promise<void> {
    if (this.busy) return;
    const changes = this.history.pop();
    if (!changes) return;
    this.busy = true;
    this.render();
    const failures: string[] = [];
    try {
      for (const { path, before, after } of changes) {
        await this.rewrite(path, (text) => {
          if (text !== after) throw new Error('modifié depuis le remplacement');
          return { text: before, edits: [{ start: 0, end: text.length, text: before }] };
        }).catch((e) => failures.push(`${shownPath(path)} : ${reason(e)}`));
      }
    } finally {
      this.busy = false;
    }
    await this.search();
    this.report(failures, 'non rétabli(s)');
  }

  /** Transforme un fichier : dans l'éditeur s'il y est en cours de modification, sinon sur le disque. Rend l'ancien texte. */
  private async rewrite(path: string, change: (text: string) => { text: string; edits: { start: number; end: number; text: string }[] }): Promise<string> {
    const disk = Object.hasOwn(this.editors.unsaved(), path) ? undefined : await api.readFile(path);
    // L'utilisateur a pu taper pendant la lecture.
    const unsaved = this.editors.unsaved();
    if (Object.hasOwn(unsaved, path)) {
      const text = unsaved[path];
      this.editors.edit(path, change(text).edits);
      return text;
    }
    const { text, mtime } = disk ?? (await api.readFile(path));
    const next = change(text).text;
    if (next !== text) {
      await api.writeFile(path, next, mtime);
      await this.editors.externalChange([path]);
    }
    return text;
  }

  private report(failures: string[], what: string): void {
    if (failures.length) toast(`${failures.length} fichier(s) ${what} :\n${failures.slice(0, 5).join('\n')}${failures.length > 5 ? '\n…' : ''}`, 'error');
  }
}

const reason = (e: unknown) => (cleanError(e).includes('CONFLICT') ? 'modifié entre-temps' : cleanError(e));
