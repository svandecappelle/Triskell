import type { TestEvent, TestItem, TestState } from '../shared/types';
import { api, on, relative, workspace } from './context';
import { attempt, h, icon, iconButton } from './ui';

const ICONS: Record<TestState, string> = { unknown: 'circle-outline', running: 'loading', passed: 'pass', failed: 'error', skipped: 'debug-step-over' };
const NAMES: Record<TestState, string> = { unknown: 'non lancé', running: 'en cours', passed: 'réussi', failed: 'en échec', skipped: 'ignoré' };

export class TestsView {
  readonly element: HTMLElement;
  onOutput: (text: string) => void = () => {};
  onDebug: (item: TestItem) => void = () => {};
  onOpen: (item: TestItem) => void = () => {};
  private readonly list = h('div', { class: 'tree' });
  private readonly summary = h('p', { class: 'hint' });
  private items: TestItem[] = [];
  private results = new Map<string, TestEvent>();
  private errors: string[] = [];
  private busy = false;
  private frame = 0;

  constructor() {
    this.element = h('section', { class: 'view' },
      h('header', {}, h('h2', {}, 'Tests'),
        iconButton('run-all', 'Lancer tous les tests', () => void this.runAll()),
        iconButton('debug-stop', 'Arrêter', () => void api.testStop()),
        iconButton('refresh', 'Rechercher les tests', () => void this.discover())),
      this.summary, this.list);
    on('test-event', (e) => {
      this.results.set(e.id, { ...this.results.get(e.id), ...e });
      this.schedule();
    });
  }

  reset(): void {
    this.items = [];
    this.errors = [];
    this.results.clear();
    this.render();
  }

  async discover(): Promise<void> {
    if (!workspace.trusted) return void (this.summary.textContent = 'Tests désactivés : ce dossier n’est pas approuvé.');
    this.summary.textContent = 'Recherche des tests…';
    const found = await attempt(() => api.testDiscover());
    this.items = found?.items ?? [];
    this.errors = found?.errors ?? [];
    this.render();
  }

  async runAll(): Promise<void> {
    if (!this.items.length) await this.discover();
    await this.run(this.items);
  }

  private async run(items: TestItem[]): Promise<void> {
    if (!items.length) return;
    this.busy = true;
    for (const i of items) this.results.delete(i.id);
    this.render();
    await attempt(() => api.testRun(items));
    this.busy = false;
    this.render();
  }

  private schedule(): void {
    this.frame ||= requestAnimationFrame(() => {
      this.frame = 0;
      this.render();
    });
  }

  private render(): void {
    const leaves = this.items.filter((i) => i.name || i.language === 'perl');
    const count = (s: TestState) => leaves.filter((i) => this.results.get(i.id)?.state === s).length;
    this.summary.textContent = !leaves.length ? 'Aucun test trouvé.' : `${count('passed')} réussi(s), ${count('failed')} en échec, ${count('skipped')} ignoré(s) sur ${leaves.length}${this.busy ? ' — en cours' : ''}`;
    if (this.errors.length) this.summary.textContent += `\n${this.errors.join('\n')}`;
    this.list.replaceChildren(...this.items.map((i) => {
      const r = this.results.get(i.id);
      const state = r?.state ?? 'unknown';
      const children = i.name ? [i] : this.items.filter((x) => x.language === i.language && x.target === i.target);
      const show = () => this.onOutput(`${i.name || relative(i.target)} : ${NAMES[state]}\n\n${r?.output ?? ''}`);
      return h('div', { class: `row test ${i.name ? 'nested' : ''}`, tabIndex: 0, title: `${relative(i.target)} ${i.name}\n${NAMES[state]}`, onclick: show, ondblclick: () => this.onOpen(i), onkeydown: (e: KeyboardEvent) => e.key === 'Enter' && show() },
        icon(ICONS[state], `t-${state} ${state === 'running' ? 'codicon-modifier-spin' : ''}`),
        h('span', {}, i.name || relative(i.target) || '.'),
        !!r?.ms && h('small', {}, `${r.ms} ms`),
        h('span', { class: 'row-actions' },
          iconButton('go-to-file', 'Ouvrir', () => this.onOpen(i)),
          iconButton('debug-alt', 'Déboguer', () => this.onDebug(i)),
          iconButton('play', 'Lancer', () => void this.run(children))));
    }));
  }
}
