import { runnerName } from '../shared/test-setup';
import type { CoverageReport, FileCoverage, Language, TestEvent, TestItem, TestState, Task } from '../shared/types';
import { commandResults, readTestOutput, testCommand } from '../shared/test-command';
import { activeFolder, api, folderOf, named, on, settingsOf, shownPath, trustedFolders, workspace } from './context';
import { LANGUAGES, openTestSetup } from './test-setup';
import { attempt, cleanError, h, icon, iconButton, pick, toast } from './ui';
import { tr } from '../shared/i18n';

export const ICONS: Record<TestState, string> = { unknown: 'circle-outline', running: 'loading', passed: 'pass', failed: 'error', skipped: 'debug-step-over' };
export const NAMES: Record<TestState, string> = { unknown: tr`non lancé`, running: tr`en cours`, passed: tr`réussi`, failed: tr`en échec`, skipped: tr`ignoré` };

export class TestsView {
  readonly element: HTMLElement;
  onOutput: (text: string) => void = () => {};
  onDebug: (item: TestItem) => void = () => {};
  onOpen: (item: TestItem) => void = () => {};
  /** Un résultat a changé. */
  onResults: () => void = () => {};
  /** Les tests lisent les fichiers du disque : ce qui est à l'écran doit y être. */
  onBeforeRun: () => Promise<void> = async () => {};
  /** Commande de test des réglages : la lancer dans un terminal, ou l'arrêter. */
  onCommand: (task: Task) => Promise<{ output: string; code: number; stopped: boolean }> = async () => ({ output: '', code: -1, stopped: true });
  onStopCommand: () => Promise<void> = async () => {};
  onCoverage: (report?: CoverageReport) => void = () => {};
  onOpenFile: (path: string, line: number) => void = () => {};
  private readonly coverage = h('div', { class: 'coverage', hidden: true });
  private readonly list = h('div', { class: 'tree' });
  private readonly failedButton = iconButton('debug-rerun', tr`Relancer les tests en échec`, () => void this.runFailed());
  private readonly summary = h('p', { class: 'hint' });
  /** Ce que lancera chaque bouton : script ou lanceur intégré. */
  private readonly runners = h('div', { class: 'runners' });
  /** Relit les réglages écrits par l'assistant. */
  onSettings: () => Promise<unknown> = async () => {};
  private items: TestItem[] = [];
  private results = new Map<string, TestEvent>();
  private errors: string[] = [];
  /** Lancements en cours : un nouveau arrête le précédent, qui finit après lui. */
  private busy = 0;
  private frame = 0;
  /** Change à chaque lancement ou arrêt : les commandes qui restaient à lancer sont abandonnées. */
  private turn = 0;
  /** Relance ce que montre le terminal des tests. */
  again: () => void = () => {};

  constructor() {
    this.element = h('section', { class: 'view' },
      h('header', {}, h('h2', {}, 'Tests'),
        iconButton('run-all', tr`Lancer tous les tests`, () => void this.runAll()),
        this.failedButton,
        iconButton('run-all-coverage', tr`Lancer tous les tests avec la couverture`, () => void this.runAll(true)),
        iconButton('debug-stop', tr`Arrêter`, () => void this.stop()),
        iconButton('settings-gear', tr`Configurer les commandes de test`, () => void this.configure()),
        iconButton('refresh', tr`Rechercher les tests`, () => void this.discover())),
      this.summary, this.runners, this.list, this.coverage);
    on('test-event', (e) => {
      this.results.set(e.id, { ...this.results.get(e.id), ...e });
      this.schedule();
    });
  }

  reset(): void {
    this.items = [];
    this.errors = [];
    // Un lancement encore en cours écrit dans l'ancienne liste.
    this.results = new Map();
    this.turn++;
    this.showCoverage();
    this.render();
  }

  async discover(): Promise<void> {
    const folders = trustedFolders();
    if (!folders.length) return void (this.summary.textContent = tr`Tests désactivés : ce dossier n’est pas approuvé.`);
    this.summary.textContent = tr`Recherche des tests…`;
    const found = await Promise.all(folders.map(({ root }) => api.testDiscover(root).then(({ items, errors }) => ({ items, errors: errors.map((e) => named(root, e)) }), (e) => {
      // Dossier retiré entre-temps : plus rien à en dire.
      if (folderOf(root)) toast(named(root, cleanError(e)), 'error');
      return { items: [], errors: [] };
    })));
    this.items = found.flatMap((f) => f.items).filter((i) => folderOf(i.target));
    this.errors = found.flatMap((f) => f.errors);
    this.render();
  }

  /** `at` : le projet à configurer ; demandé s'il y en a plusieurs. */
  async configure(language?: Language, at?: string): Promise<void> {
    const folders = trustedFolders();
    if (!folders.length) return toast(tr`Ce dossier n’est pas approuvé`);
    at ??= folders.length === 1 ? folders[0].root : ((await pick(tr`Commandes de test : quel projet ?`, folders.map((f) => ({ label: f.name, value: f.root, icon: 'root-folder' })), { selected: activeFolder().root })) ?? undefined);
    if (!at) return;
    const present = [...new Set(this.items.filter((i) => rootOf(i) === at).map((i) => i.language))];
    const all = present.length ? present : (Object.keys(LANGUAGES) as Language[]);
    await openTestSetup(at, language ? [language, ...all.filter((l) => l !== language)] : all, async () => {
      await this.onSettings();
      // Une commande pour Python change la façon de chercher ses tests.
      void this.discover();
    });
  }

  /** Un dossier a été ajouté ou retiré. */
  foldersChanged(): void {
    this.items = this.items.filter((i) => folderOf(i.target));
    this.errors = [];
    if (!this.element.hidden) void this.discover();
    // Cherchés au prochain affichage : sinon « tout lancer » oublierait le nouveau dossier.
    else this.items = [];
    this.render();
  }

  /** Les réglages ont changé. */
  refresh(): void {
    this.render();
  }

  private showRunners(): void {
    const remote = !!workspace.remote;
    this.runners.replaceChildren(...[...Map.groupBy(this.items, (i) => `${rootOf(i)}\0${i.language}`).values()].map(([first]) => {
      const { language: l } = first;
      const at = rootOf(first);
      const [run, debug, coverage] = (['run', 'debug', 'coverage'] as const).map((p) => runnerName(settingsOf(at), l, remote, p));
      const text = run === debug && run === coverage ? run : tr`${run} ; débogage : ${debug} ; couverture : ${coverage}`;
      return h('button', { title: tr`Configurer les commandes de test`, onclick: () => void this.configure(l, at) },
        h('strong', {}, tr`${named(at, LANGUAGES[l])} : `), text);
    }));
  }

  async runAll(coverage = false): Promise<void> {
    if (!this.items.length) await this.discover();
    await this.run(this.items, coverage ? 'all' : undefined, true);
  }

  /** Tests en échec ; un paquet ou un fichier entier si aucun de ses tests n'est en cause, par exemple s'il ne compile pas. */
  private failed(): TestItem[] {
    const outcome = this.outcomes();
    const bad = this.items.filter((i) => outcome(i)?.state === 'failed');
    return bad.filter((i) => i.name || !bad.some((x) => x.name && x.language === i.language && x.target === i.target));
  }

  async runFailed(): Promise<void> {
    if (!this.items.length) await this.discover();
    const items = this.failed();
    if (!items.length) return toast(tr`Aucun test en échec`);
    const { results } = this;
    const before = new Map(results);
    const complete = await this.run(items);
    if (results !== this.results) return;
    // Arrêtée avant d'arriver à un test, la relance ne dit rien de lui : il reste en échec.
    const reached = this.outcomes();
    const known = (state?: TestState) => !!state && state !== 'unknown';
    const byTest = Map.groupBy(before.keys(), testOf);
    for (const i of items) {
      if (complete && known(reached(i)?.state)) continue;
      // Les cas d'un test paramétré ont chacun leur résultat.
      for (const id of byTest.get(i.id) ?? []) if (!known(results.get(id)?.state)) results.set(id, before.get(id)!);
    }
    const outcome = this.outcomes();
    // Le paquet ou le fichier n'a pas été relancé en entier : son résultat se déduit de ses tests.
    for (const whole of this.items) {
      const own = items.filter((i) => i.name && i.language === whole.language && i.target === whole.target);
      if (whole.name || !own.length || !before.has(whole.id)) continue;
      const states = this.items.filter((i) => i.name && i.language === whole.language && i.target === whole.target).map((i) => outcome(i)?.state);
      if (states.includes('failed')) continue;
      if (states.every((s) => s === 'passed' || s === 'skipped')) results.set(whole.id, { id: whole.id, state: 'passed', output: tr`Les tests en échec ont été relancés et réussissent.` });
      else results.delete(whole.id);
    }
    this.render();
  }

  private async stop(): Promise<void> {
    this.turn++;
    await Promise.all([api.testStop(), this.onStopCommand()]);
  }
  rerun = () => this.again();

  private command = (item: TestItem, coverage?: string) => testCommand(settingsOf(item.target), item.language, !!workspace.remote, coverage ? 'coverage' : 'run');
  private usesCommand = (item: TestItem, coverage?: string) => !!this.command(item, coverage);

  /** Faux si le lancement a été arrêté ou remplacé. */
  private async run(items: TestItem[], coverage?: 'some' | 'all', every = false): Promise<boolean> {
    if (!items.length) return true;
    this.again = () => void this.run(items, coverage, every);
    await this.onBeforeRun();
    const turn = ++this.turn;
    this.busy++;
    for (const id of [...this.results.keys()]) if (items.some((i) => covers(i, id))) this.results.delete(id);
    this.render();
    const own = items.filter((i) => this.usesCommand(i, coverage));
    const others = items.filter((i) => !own.includes(i));
    await attempt(() => this.onStopCommand());
    const byFolder = (list: TestItem[]) => [...Map.groupBy(list, rootOf)];
    // Un lancement ne remplace que celui du même projet : arrêter aussi les autres.
    if (!others.length || workspace.folders.length > 1) void api.testStop();
    const reports: CoverageReport[] = [];
    // Un projet à la fois : leurs tests peuvent partager une base ou un port.
    for (const [root, list] of byFolder(others)) {
      if (turn !== this.turn) break;
      const report = await attempt(() => api.testRun(list, coverage, root));
      if (report) reports.push(report);
    }
    for (const [root, list] of byFolder(own)) {
      if (turn !== this.turn) break;
      const report = await attempt(() => this.runCommands(root, list, every, turn, coverage));
      if (report) reports.push(report);
    }
    // Sans rapport (arrêt, échec), la mesure précédente reste affichée.
    if (reports.length && turn === this.turn) {
      this.showCoverage({ files: reports.flatMap((r) => r.files), unloaded: reports.flatMap((r) => r.unloaded), errors: reports.flatMap((r) => r.errors) });
    }
    this.busy--;
    this.render();
    return turn === this.turn;
  }

  private async runCommands(root: string, items: TestItem[], every: boolean, turn: number, coverage?: 'some' | 'all'): Promise<CoverageReport | undefined> {
    const profiles: string[] = [];
    let complete = false;
    try {
      complete = await this.runGroups(root, items, every, turn, coverage, profiles);
    } finally {
      // Même arrêtée : les fichiers temporaires sont effacés à la lecture.
      const report = profiles.length ? await attempt(() => api.testCoverage(profiles, items, coverage === 'all', root)) : undefined;
      if (complete && report) return report;
    }
  }

  private async runGroups(root: string, items: TestItem[], every: boolean, turn: number, coverage: string | undefined, profiles: string[]): Promise<boolean> {
    const { results } = this;
    const inOne = (i: TestItem) => every && !!this.command(i, coverage)?.all;
    const whole = new Set(items.filter((i) => !i.name).map((i) => i.target));
    // Go sait lancer plusieurs tests nommés d'un coup ; ailleurs, un test par commande.
    const key = (i: TestItem) => (inOne(i) ? i.language : i.language === 'go' || whole.has(i.target) ? `${i.language}\0${i.target}` : i.id);
    for (const group of Map.groupBy(items, key).values()) {
      if (turn !== this.turn) return false;
      // Le paquet ou le fichier entier passe avant ses tests : c'est lui qui est lancé.
      const { task, targets, profile } = await api.testTask([...group].sort((a, b) => Number(!!a.name) - Number(!!b.name)), inOne(group[0]), coverage ? 'coverage' : 'run', root);
      if (profile) profiles.push(profile);
      if (turn !== this.turn) return false;
      for (const { id } of group) results.set(id, { id, state: 'running' });
      this.render();
      const { output, code, stopped } = await this.onCommand(task);
      const read = readTestOutput(group[0].language, output);
      const found = commandResults(group, read, output, stopped ? 0 : code, (t) => targets[t] ?? targets[t.replace(/^\.\//, '')]);
      for (const { id } of group) results.delete(id);
      // Arrêtée, la commande n'a montré que les tests déjà finis.
      for (const e of found) if (!stopped || read.tests.some((t) => e.id.endsWith(`\0${t.name}`))) results.set(e.id, e);
      if (!stopped && !read.recognized) toast(tr`Aucun résultat de test reconnu dans la sortie de « ${task.command} »`, 'error');
      this.render();
      if (stopped) return false;
    }
    return true;
  }

  /** Lance depuis l'éditeur : un échec montre sa sortie, puisque la vue Tests peut être fermée. */
  async runFromCode(item: TestItem, coverage?: 'some'): Promise<void> {
    await this.run([item], coverage);
    // La commande de l'utilisateur a déjà son terminal sous les yeux.
    if (this.result(item).state === 'failed' && !this.usesCommand(item, coverage)) this.showOutput(item);
    // Un test tout juste écrit rejoint la liste.
    if (this.items.length && !this.items.some((i) => covers(item, i.id))) await this.discover();
  }

  /** Dernier résultat de chaque test de la liste, cas compris : ceux-ci manquent à une liste lue dans le source. */
  private outcomes(): (item: TestItem) => { state: TestState; ms?: number } | undefined {
    const cases = new Set([...this.results.keys()].filter((id) => testOf(id) !== id).map(testOf));
    return (item) => (cases.has(item.id) ? this.result(item) : this.results.get(item.id));
  }

  /** Dernier résultat ; celui d'une classe ou d'un test paramétré réunit ses cas. */
  result(item: TestItem): { state: TestState; ms?: number; output: string } {
    const own = this.results.get(item.id);
    const cases = item.name ? [...this.results.values()].filter((r) => r.id !== item.id && covers(item, r.id)) : [];
    if (!cases.length) return { state: own?.state ?? 'unknown', ms: own?.ms, output: own?.output ?? '' };
    const state = (['running', 'failed', 'passed', 'skipped'] as const).find((s) => cases.some((c) => c.state === s)) ?? 'unknown';
    return {
      state,
      ms: cases.reduce((n, c) => n + (c.ms ?? 0), 0),
      output: cases.map((c) => tr`${c.id.split('\0')[2]} : ${NAMES[c.state]}\n${c.output ?? ''}`).join('\n'),
    };
  }

  showOutput(item: TestItem): void {
    const { state, output } = this.result(item);
    this.onOutput(tr`${item.name || shownPath(item.target)} : ${NAMES[state]}\n\n${output}`);
  }

  showCoverage(report?: CoverageReport): void {
    this.onCoverage(report);
    this.coverage.hidden = !report;
    if (!report) return this.coverage.replaceChildren();
    const sum = (key: 'covered' | 'total') => report.files.reduce((n, f) => n + f[key], 0);
    const total = sum('total');
    this.coverage.replaceChildren(
      h('header', {}, h('h2', {}, total ? tr`Couverture : ${percent(sum('covered'), total)}` : tr`Couverture : rien à mesurer`),
        iconButton('close', tr`Masquer la couverture`, () => this.showCoverage())),
      ...report.errors.map((e) => h('p', { class: 'hint error-text' }, e)),
      h('div', { class: 'scroll' },
        ...report.files.map((f) => this.coverageRow(f)),
        report.unloaded.length > 0 && h('div', { class: 'group', title: tr`Absents du pourcentage` }, tr`Chargés par aucun test (${report.unloaded.length})`),
        ...report.unloaded.slice(0, 500).map((path) => h('div', { class: 'row', tabIndex: 0, title: shownPath(path), onclick: () => this.onOpenFile(path, 1), onkeydown: (e: KeyboardEvent) => e.key === 'Enter' && this.onOpenFile(path, 1) }, h('span', {}, shownPath(path))))),
    );
  }

  private coverageRow(f: FileCoverage): HTMLElement {
    const open = () => this.onOpenFile(f.path, f.miss[0] ?? f.partial[0] ?? 1);
    return h('div', { class: 'row', tabIndex: 0, title: tr`${shownPath(f.path)}\n${f.covered} instruction(s) sur ${f.total}${f.mtime ? '' : tr`\nModifié pendant les tests : lignes non affichées`}`, onclick: open, onkeydown: (e: KeyboardEvent) => e.key === 'Enter' && open() },
      h('span', { class: 'path-end' }, shownPath(f.path)),
      h('meter', { min: 0, max: f.total, value: f.covered, ariaLabel: tr`Couverture` }),
      h('small', { class: 'percent' }, percent(f.covered, f.total)));
  }

  private schedule(): void {
    this.frame ||= requestAnimationFrame(() => {
      this.frame = 0;
      this.render();
    });
  }

  private render(): void {
    this.onResults();
    this.failedButton.disabled = !this.failed().length;
    this.showRunners();
    const leaves = this.items.filter((i) => i.name || i.language === 'perl');
    const outcome = this.outcomes();
    const states = leaves.map((i) => outcome(i)?.state);
    const count = (s: TestState) => states.filter((x) => x === s).length;
    this.summary.textContent = !leaves.length ? tr`Aucun test trouvé.` : tr`${count('passed')} réussi(s), ${count('failed')} en échec, ${count('skipped')} ignoré(s) sur ${leaves.length}${this.busy ? tr` — en cours` : ''}`;
    if (this.errors.length) this.summary.textContent += `\n${this.errors.join('\n')}`;
    this.list.replaceChildren(...this.items.map((i) => {
      const r = outcome(i);
      const state = r?.state ?? 'unknown';
      const children = i.name ? [i] : this.items.filter((x) => x.language === i.language && x.target === i.target);
      const show = () => this.showOutput(i);
      return h('div', { class: `row test ${i.name ? 'nested' : ''}`, tabIndex: 0, title: `${shownPath(i.target)} ${i.name}\n${NAMES[state]}`, onclick: show, ondblclick: () => this.onOpen(i), onkeydown: (e: KeyboardEvent) => e.key === 'Enter' && show() },
        icon(ICONS[state], `t-${state} ${state === 'running' ? 'codicon-modifier-spin' : ''}`),
        h('span', {}, i.name || shownPath(i.target) || '.'),
        !!r?.ms && h('small', {}, `${r.ms} ms`),
        h('span', { class: 'row-actions' },
          iconButton('go-to-file', tr`Ouvrir`, () => this.onOpen(i)),
          iconButton('debug-alt', tr`Déboguer`, () => this.onDebug(i)),
          iconButton('run-coverage', tr`Lancer avec la couverture`, () => void this.run(children, 'some')),
          iconButton('play', tr`Lancer`, () => void this.run(children))));
    }));
  }
}

/** `id` désigne ce test, un de ses cas, ou un test de ce fichier, de ce paquet ou de cette classe. */
const covers = (item: TestItem, id: string) => id === item.id || (item.name ? id.startsWith(`${item.id}[`) || id.startsWith(`${item.id}::`) : id.startsWith(item.id));

/** Test d'un cas paramétré ; l'identifiant lui-même sinon. */
const testOf = (id: string) => /^([^\0]*\0[^\0]*\0[^\0[]+)\[/.exec(id)?.[1] ?? id;

/** Arrondi vers le bas : 100 % veut dire que tout a été lancé. */
const percent = (covered: number, total: number) => tr`${Math.floor((covered / total) * 100)} %`;

/** Projet d'un test. */
const rootOf = (item: TestItem) => (folderOf(item.target) ?? workspace.folders[0]).root;
