import type { CoverageReport, FileCoverage, TestEvent, TestItem, TestState } from '../shared/types';
import { api, on, relative, workspace } from './context';
import { attempt, h, icon, iconButton } from './ui';

const ICONS: Record<TestState, string> = { unknown: 'circle-outline', running: 'loading', passed: 'pass', failed: 'error', skipped: 'debug-step-over' };
const NAMES: Record<TestState, string> = { unknown: 'non lancé', running: 'en cours', passed: 'réussi', failed: 'en échec', skipped: 'ignoré' };

export class TestsView {
  readonly element: HTMLElement;
  onOutput: (text: string) => void = () => {};
  onDebug: (item: TestItem) => void = () => {};
  onOpen: (item: TestItem) => void = () => {};
  /** Avant une mesure : les fichiers doivent être enregistrés, sinon les lignes ne correspondraient pas. */
  onBeforeCoverage: () => Promise<void> = async () => {};
  onCoverage: (report?: CoverageReport) => void = () => {};
  onOpenFile: (path: string, line: number) => void = () => {};
  private readonly coverage = h('div', { class: 'coverage', hidden: true });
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
        iconButton('run-all-coverage', 'Lancer tous les tests avec la couverture', () => void this.runAll(true)),
        iconButton('debug-stop', 'Arrêter', () => void api.testStop()),
        iconButton('refresh', 'Rechercher les tests', () => void this.discover())),
      this.summary, this.list, this.coverage);
    on('test-event', (e) => {
      this.results.set(e.id, { ...this.results.get(e.id), ...e });
      this.schedule();
    });
  }

  reset(): void {
    this.items = [];
    this.errors = [];
    this.results.clear();
    this.showCoverage();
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

  async runAll(coverage = false): Promise<void> {
    if (!this.items.length) await this.discover();
    await this.run(this.items, coverage ? 'all' : undefined);
  }

  private async run(items: TestItem[], coverage?: 'some' | 'all'): Promise<void> {
    if (!items.length) return;
    if (coverage) await this.onBeforeCoverage();
    this.busy = true;
    for (const i of items) this.results.delete(i.id);
    this.render();
    const report = await attempt(() => api.testRun(items, coverage));
    // Sans rapport (arrêt, échec), la mesure précédente reste affichée.
    if (report) this.showCoverage(report);
    this.busy = false;
    this.render();
  }

  showCoverage(report?: CoverageReport): void {
    this.onCoverage(report);
    this.coverage.hidden = !report;
    if (!report) return this.coverage.replaceChildren();
    const sum = (key: 'covered' | 'total') => report.files.reduce((n, f) => n + f[key], 0);
    const total = sum('total');
    this.coverage.replaceChildren(
      h('header', {}, h('h2', {}, total ? `Couverture : ${percent(sum('covered'), total)}` : 'Couverture : rien à mesurer'),
        iconButton('close', 'Masquer la couverture', () => this.showCoverage())),
      ...report.errors.map((e) => h('p', { class: 'hint error-text' }, e)),
      h('div', { class: 'scroll' },
        ...report.files.map((f) => this.coverageRow(f)),
        report.unloaded.length > 0 && h('div', { class: 'group', title: 'Absents du pourcentage' }, `Chargés par aucun test (${report.unloaded.length})`),
        ...report.unloaded.slice(0, 500).map((path) => h('div', { class: 'row', tabIndex: 0, title: relative(path), onclick: () => this.onOpenFile(path, 1), onkeydown: (e: KeyboardEvent) => e.key === 'Enter' && this.onOpenFile(path, 1) }, h('span', {}, relative(path))))),
    );
  }

  private coverageRow(f: FileCoverage): HTMLElement {
    const open = () => this.onOpenFile(f.path, f.miss[0] ?? f.partial[0] ?? 1);
    return h('div', { class: 'row', tabIndex: 0, title: `${relative(f.path)}\n${f.covered} instruction(s) sur ${f.total}${f.mtime ? '' : '\nModifié pendant les tests : lignes non affichées'}`, onclick: open, onkeydown: (e: KeyboardEvent) => e.key === 'Enter' && open() },
      h('span', { class: 'path-end' }, relative(f.path)),
      h('meter', { min: 0, max: f.total, value: f.covered, ariaLabel: 'Couverture' }),
      h('small', { class: 'percent' }, percent(f.covered, f.total)));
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
          iconButton('run-coverage', 'Lancer avec la couverture', () => void this.run(children, 'some')),
          iconButton('play', 'Lancer', () => void this.run(children))));
    }));
  }
}

/** Arrondi vers le bas : 100 % veut dire que tout a été lancé. */
const percent = (covered: number, total: number) => `${Math.floor((covered / total) * 100)} %`;
