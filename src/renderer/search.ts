import type { SearchHit } from '../shared/types';
import { api, relative } from './context';
import { attempt, h } from './ui';

export class SearchView {
  readonly element: HTMLElement;
  onOpen: (hit: SearchHit) => void = () => {};
  private readonly input = h('input', { type: 'search', placeholder: 'Rechercher dans le projet', ariaLabel: 'Rechercher dans le projet', spellcheck: false });
  private readonly regex = h('input', { type: 'checkbox' });
  private readonly matchCase = h('input', { type: 'checkbox' });
  private readonly results = h('div', { class: 'tree' });
  private readonly summary = h('p', { class: 'hint' });
  private run = 0;

  constructor() {
    this.element = h('section', { class: 'view' },
      h('header', {}, h('h2', {}, 'Recherche')),
      h('form', { class: 'form', onsubmit: (e: Event) => (e.preventDefault(), void this.search()) },
        this.input,
        h('div', { class: 'checks' }, h('label', {}, this.matchCase, 'Respecter la casse'), h('label', {}, this.regex, 'Expression régulière'))),
      this.summary, this.results);
  }

  focus(text?: string): void {
    if (text) this.input.value = text;
    this.input.focus();
    this.input.select();
  }

  private async search(): Promise<void> {
    const run = ++this.run;
    this.summary.textContent = 'Recherche…';
    const hits = await attempt(() => api.search(this.input.value, { regex: this.regex.checked, caseSensitive: this.matchCase.checked }));
    if (run !== this.run) return;
    const groups = Map.groupBy(hits ?? [], (x) => x.path);
    this.summary.textContent = !hits ? '' : hits.length ? `${hits.length}${hits.length >= 2000 ? '+' : ''} ligne(s) dans ${groups.size} fichier(s)` : 'Aucun résultat';
    this.results.replaceChildren(...[...groups].flatMap(([path, list]) => [
      h('div', { class: 'group', title: path }, relative(path)),
      ...list.map((x) => h('div', { class: 'row', tabIndex: 0, onclick: () => this.onOpen(x), onkeydown: (e: KeyboardEvent) => e.key === 'Enter' && this.onOpen(x) },
        h('small', { class: 'line-no' }, String(x.line)), h('span', { class: 'code' }, x.text.trim()))),
    ]));
  }
}
