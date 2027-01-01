import type { CallsView } from './calls';
import type { Problem } from './lsp';
import type { FitAddon } from '@xterm/addon-fit';
import type { Terminal } from '@xterm/xterm';
import * as monaco from 'monaco-editor';
import { activeFolder, api, basename, on, pathOf, shownPath, workspace } from './context';
import type { FileLink } from '../shared/file-links';
import type { Task } from '../shared/types';
import { DatabaseView } from './database';
import { DockerView } from './docker';
import { Journal } from './journal';
import { linkFiles, linkWeb } from './terminal-links';
import { attempt, h, icon, iconButton, toast } from './ui';
import { openXterm, termTheme } from './xterm';
import { oneDecimal, tr } from '../shared/i18n';

type PanelTab = 'problems' | 'calls' | 'terminal' | 'console' | 'output' | 'database' | 'docker' | 'journal';
const TITLES: Record<PanelTab, string> = { problems: tr`Problèmes`, calls: tr`Appels`, terminal: 'Terminal', console: tr`Console de débogage`, output: tr`Sortie`, database: 'SQL', docker: 'Docker', journal: tr`Journal` };

interface Term {
  /** Dossier ouvert d'où il part. */
  at: string;
  id: number;
  xterm: Terminal;
  fit: FitAddon;
  host: HTMLElement;
  /** Le terminal d'une tâche reste ouvert quand elle se termine. */
  task?: { task: Task; state: 'running' | 'passed' | 'failed' | 'stopped'; since: number; ended: Promise<void>; end: () => void; code: number; output: string; interrupted?: boolean; watch?: { text: RegExp; found: () => void } };
}
const MAX_OUTPUT = 20 << 20;
const TASK_ICONS = { running: 'sync', passed: 'pass', failed: 'error', stopped: 'circle-slash' };

export class Panel {
  readonly element: HTMLElement;
  onOpenProblem: (path: string, line: number, column: number) => void = () => {};
  onOpenLink: (paths: string[], link: FileLink) => void = () => {};
  onOpenUrl: (url: string) => void = () => {};
  /** Relance les tests de la commande de l'utilisateur, résultats compris. */
  onRerunTests: () => void = () => {};
  onTaskEnd: (task: Task) => void = () => {};
  onBeforeTask: () => Promise<void> = async () => {};
  onEvaluate: (expression: string) => void = () => {};
  /** Problèmes des fichiers fermés. */
  closedProblems: () => Problem[] = () => [];
  onProblems: (errors: number, warnings: number) => void = () => {};
  private active: PanelTab = 'problems';
  private readonly tabs = h('div', { class: 'panel-tabs', role: 'tablist' });
  private readonly problems = h('div', { class: 'panel-body tree' });
  private readonly terminals = h('div', { class: 'panel-body terminals' });
  private readonly output = h('pre', { class: 'panel-body output' });
  readonly database = new DatabaseView();
  readonly docker = new DockerView();
  readonly journal = new Journal();
  private readonly consoleText = h('div', { class: 'console-text' });
  private readonly console: HTMLElement;
  private terms: Term[] = [];
  private current?: Term;
  private history: string[] = [];
  private counts = '';
  private fontSize = 13;

  constructor(readonly calls: CallsView) {
    let at = 0;
    const input = h('input', { type: 'text', placeholder: tr`Évaluer une expression dans la fonction arrêtée`, ariaLabel: tr`Évaluer une expression`, spellcheck: false });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && input.value.trim()) {
        this.history.push(input.value);
        at = this.history.length;
        this.onEvaluate(input.value);
        input.value = '';
      } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault();
        at = Math.max(0, Math.min(this.history.length, at + (e.key === 'ArrowUp' ? -1 : 1)));
        input.value = this.history[at] ?? '';
      }
    });
    this.console = h('div', { class: 'panel-body console' }, this.consoleText, input);
    this.element = h('section', { class: 'panel' }, this.tabs, this.problems, this.calls.element, this.terminals, this.console, this.output, this.database.element, this.docker.element, this.journal.element);
    this.database.onShell = async (server, db) => this.newTerminal(await api.dbShell(server, db));
    this.docker.onShell = async (c) => this.newTerminal(await api.containerShell(c.id, c.name));
    this.docker.onOpenLink = (paths, link) => this.onOpenLink(paths, link);
    this.docker.onOpenUrl = (url) => this.onOpenUrl(url);
    this.journal.onChange = () => this.renderTabs();
    this.calls.onChange = () => {
      if (this.active !== 'calls' || this.calls.used) return this.renderTabs();
      const { hidden } = this.element;
      this.show('problems');
      this.element.hidden = hidden;
    };
    on('term-data', ({ id, data }) => {
      const term = this.terms.find((t) => t.id === id);
      term?.xterm.write(data);
      // Les résultats sont à la fin.
      if (term?.task?.task.source !== 'test') return;
      const run = term.task;
      run.output = (run.output + data).slice(-MAX_OUTPUT);
      if (run.watch?.text.test(run.output.slice(-data.length - 200))) {
        run.watch.found();
        run.watch = undefined;
      }
    });
    on('term-exit', ({ id, code, signal }) => this.exited(id, code, signal));
    new ResizeObserver(() => this.fit()).observe(this.terminals);
    this.show('problems');
    this.refreshProblems();
  }

  get visible(): boolean {
    return !this.element.hidden;
  }

  show(tab: PanelTab): void {
    this.active = tab;
    this.element.hidden = false;
    this.problems.hidden = tab !== 'problems';
    this.calls.element.hidden = tab !== 'calls';
    this.terminals.hidden = tab !== 'terminal';
    this.console.hidden = tab !== 'console';
    this.output.hidden = tab !== 'output';
    this.journal.element.hidden = tab !== 'journal';
    this.database.element.hidden = tab !== 'database';
    this.docker.element.hidden = tab !== 'docker';
    if (tab === 'docker') void this.docker.refresh();
    if (tab === 'database') void this.database.refresh();
    if (tab === 'journal') this.journal.seen();
    this.renderTabs();
    if (tab === 'terminal') {
      this.fit();
      this.current?.xterm.focus();
    }
  }

  toggle(): void {
    if (this.visible) this.element.hidden = true;
    else this.show(this.active);
  }

  private renderTabs(): void {
    const parts: (HTMLElement | false | undefined)[] = [
      ...(Object.keys(TITLES) as PanelTab[]).filter((t) => t !== 'calls' || this.calls.used).map((t) => h('button', {
        class: t === this.active ? 'active' : '', role: 'tab', ariaSelected: String(t === this.active),
        onclick: () => {
          if (t === 'terminal' && !this.terms.length) void attempt(() => this.newTerminal());
          else this.show(t);
        },
      }, TITLES[t] + (t === 'problems' ? this.counts : t === 'journal' && this.journal.unseen ? ` (${this.journal.unseen})` : ''))),
      h('span', { class: 'spacer' }),
      this.active === 'terminal' && (this.terms.length > 1 || this.current?.task) && h('span', { class: 'term-list' }, ...this.terms.map((t, i) => h('button', { class: t === this.current ? 'active' : '', title: t.task?.task.command, onclick: () => this.select(t) },
        t.task && icon(TASK_ICONS[t.task.state], `task-${t.task.state} ${t.task.state === 'running' ? 'codicon-modifier-spin' : ''}`), t.task?.task.name ?? (workspace.folders.length > 1 ? `${i + 1} ${basename(t.at)}` : String(i + 1))))),
      this.active === 'terminal' && this.current?.task && iconButton('debug-restart', tr`Relancer la tâche`, () => (this.current!.task!.task.source === 'test' ? this.onRerunTests() : void attempt(() => this.runTask(this.current!.task!.task)))),
      this.active === 'terminal' && this.current?.task?.state === 'running' && iconButton('debug-stop', tr`Arrêter la tâche`, () => void api.termKill(this.current!.id)),
      this.active === 'calls' && h('span', { class: 'term-list' }, ...([['incoming', tr`Appelée par`, 'call-incoming'], ['outgoing', tr`Appelle`, 'call-outgoing']] as const).map(([d, label, name]) =>
        h('button', { class: d === this.calls.direction ? 'active' : '', ariaPressed: String(d === this.calls.direction), onclick: () => void attempt(() => this.calls.turn(d)) }, icon(name), label))),
      this.active === 'calls' && iconButton('refresh', tr`Actualiser les appels`, () => void attempt(() => this.calls.refresh())),
      this.active === 'calls' && iconButton('clear-all', tr`Fermer la hiérarchie des appels`, () => this.calls.reset()),
      this.active === 'journal' && iconButton('copy', tr`Copier tout le journal`, () => this.journal.copyAll()),
      this.active === 'journal' && iconButton('clear-all', tr`Effacer le journal`, () => this.journal.clear()),
      iconButton('add', tr`Nouveau terminal`, () => void attempt(() => this.newTerminal())),
      this.active === 'terminal' && this.current && iconButton('trash', tr`Fermer ce terminal`, () => this.close(this.current!)),
      iconButton('chevron-down', tr`Masquer le panneau (Ctrl+J)`, () => this.toggle()),
    ];
    this.tabs.replaceChildren(...parts.filter((p) => !!p));
    this.tabs.querySelector('.term-list .active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  // ---- terminal ----
  /** `at` : dossier ouvert où le lancer ; par défaut celui du fichier affiché. */
  async newTerminal(task?: Task, at = activeFolder().root): Promise<Term> {
    const id = await api.termCreate(80, 24, task, at);
    const host = h('div', { class: 'term' });
    this.terminals.append(host);
    const { xterm, fit } = openXterm(host, this.fontSize);
    xterm.onData((data) => void api.termWrite(id, data));
    xterm.onResize(({ cols, rows }) => void api.termResize(id, cols, rows));
    linkWeb(xterm, (url) => this.onOpenUrl(url));
    linkFiles(xterm, (path) => api.termLocate(id, path), (paths, link) => this.onOpenLink(paths, link));
    const term: Term = { id, xterm, fit, host, at };
    if (task) {
      const { promise: ended, resolve: end } = Promise.withResolvers<void>();
      term.task = { task, state: 'running', since: Date.now(), ended, end, code: -1, output: '' };
    }
    this.terms.push(term);
    this.select(term);
    return term;
  }

  private select(term: Term): void {
    this.current = term;
    for (const t of this.terms) t.host.hidden = t !== term;
    this.show('terminal');
  }

  async runInTerminal(command: string): Promise<void> {
    // Le terminal d'une tâche n'a pas de shell pour recevoir la commande.
    const term = [this.current, ...this.terms].find((t) => t && !t.task) ?? (await this.newTerminal());
    this.select(term);
    await api.termWrite(term.id, `${command}\r`);
  }

  /** Une tâche relancée reprend sa place ; si elle tourne encore, elle est d'abord arrêtée. */
  async runTask(task: Task): Promise<void> {
    const previous = this.terms.find((t) => t.task && t.task.task.name === task.name && t.task.task.command === task.command && t.task.task.folder === task.folder);
    if (previous?.task?.state === 'running') {
      this.select(previous);
      if ((await api.confirm(tr`« ${task.name} » est déjà en cours`, tr`La relancer arrête d’abord celle qui tourne.`, [tr`Arrêter et relancer`, tr`Annuler`])) !== 0) return;
      void api.termKill(previous.id);
      const late = new Promise((_, reject) => setTimeout(() => reject(new Error(tr`« ${task.name} » ne s’arrête pas`)), 5000));
      await Promise.race([previous.task.ended, late]);
    }
    await this.onBeforeTask();
    if (previous) this.removeTerm(previous.id);
    await this.newTerminal(task);
  }

  /** Lance la commande de test dans le terminal des tests, toujours le même, et rend ce qu'elle a affiché. `watch` guette un texte. */
  async runTests(task: Task, watch?: { text: RegExp; found: () => void }): Promise<{ output: string; code: number; stopped: boolean }> {
    await this.stopTests();
    const previous = this.terms.find((t) => t.task?.task.source === 'test');
    if (previous) this.removeTerm(previous.id);
    const focused = document.activeElement as HTMLElement | null;
    const { task: run, xterm } = await this.newTerminal(task);
    run!.watch = watch;
    // On voit où la commande tourne, et laquelle ; cette ligne ne compte pas dans sa sortie.
    xterm.write(`\x1b[2m${workspace.remote ? tr`Sur ${workspace.remote}` : tr`Sur ce poste`}${tr` : `}${task.command.replace(/\n/g, '\r\n')}\x1b[0m\r\n`);
    // On continue d'écrire pendant les tests ; un clic suffit pour répondre à une question de la commande.
    if (focused?.closest('.editor-area')) focused.focus();
    await run!.ended;
    return { output: run!.output, code: run!.code, stopped: run!.state === 'stopped' };
  }

  /** Ctrl+C d'abord : un conteneur lancé par la commande s'arrête avec elle. */
  async stopTests(): Promise<void> {
    const term = this.terms.find((t) => t.task?.task.source === 'test' && t.task.state === 'running');
    if (!term) return;
    term.task!.interrupted = true;
    await api.termWrite(term.id, '\x03');
    const timer = setTimeout(() => void api.termKill(term.id), 5000);
    await term.task!.ended;
    clearTimeout(timer);
  }

  private exited(id: number, code: number, signal: number): void {
    const term = this.terms.find((t) => t.id === id);
    if (!term?.task) return this.removeTerm(id);
    const { task, since, end } = term.task;
    const state = signal || term.task.interrupted ? 'stopped' : code ? 'failed' : 'passed';
    term.task.state = state;
    term.task.code = code;
    end();
    this.onTaskEnd(task);
    const time = `${oneDecimal((Date.now() - since) / 1000)} s`;
    const text = { stopped: tr`Arrêtée après ${time}`, failed: tr`Échec (code ${code}) après ${time}`, passed: tr`Terminée en ${time}` }[state];
    // Curseur masqué : plus rien ne lit le clavier.
    term.xterm.write(`\r\n\x1b[0;${{ stopped: 33, failed: 31, passed: 32 }[state]}m${text}\x1b[0m\x1b[?25l`);
    if (term !== this.current || this.active !== 'terminal' || !this.visible) toast(tr`${task.name} : ${text}`, state === 'failed' ? 'error' : 'info');
    this.renderTabs();
  }

  private close(term: Term): void {
    if (term.task?.state === 'running' && term.task.task.container) {
      // Docker laisserait tourner dans le conteneur le shell d'un terminal coupé : Ctrl+C puis Ctrl+D le quittent.
      void api.termWrite(term.id, '\x03');
      setTimeout(() => void api.termWrite(term.id, '\x04'), 200);
      setTimeout(() => void api.termKill(term.id), 1500);
    } else void api.termKill(term.id);
    if (term.task) this.removeTerm(term.id);
  }

  private removeTerm(id: number): void {
    const i = this.terms.findIndex((t) => t.id === id);
    if (i < 0) return;
    const [t] = this.terms.splice(i, 1);
    t.xterm.dispose();
    t.host.remove();
    if (t.task?.state === 'running') {
      t.task.state = 'stopped';
      t.task.end();
    }
    if (t === this.current) {
      this.current = undefined;
      if (this.terms.length) this.select(this.terms[Math.max(0, i - 1)]);
    }
    this.renderTabs();
  }

  closeTerminals(): void {
    for (const t of [...this.terms]) this.removeTerm(t.id);
  }

  private fit(): void {
    if (this.current && this.terminals.clientHeight > 20) this.current.fit.fit();
  }

  setFontSize(size: number): void {
    this.fontSize = size;
    // Le terminal se redimensionne en lignes et colonnes ; le reste du panneau suit par la feuille de style.
    for (const t of this.terms) t.xterm.options.fontSize = size;
    this.docker.setFontSize(size);
    this.database.setFontSize(size);
    this.fit();
  }

  applyTheme(): void {
    this.docker.applyTheme();
    for (const t of this.terms) t.xterm.options.theme = termTheme();
  }

  // ---- console et sortie ----
  log(text: string, category: string): void {
    if (category === 'clear') return this.consoleText.replaceChildren();
    const stick = this.consoleText.scrollTop + this.consoleText.clientHeight >= this.consoleText.scrollHeight - 20;
    this.consoleText.append(h('span', { class: `c-${category}` }, text));
    while (this.consoleText.childElementCount > 5000) this.consoleText.firstChild!.remove();
    if (stick) this.consoleText.scrollTop = this.consoleText.scrollHeight;
  }

  setOutput(text: string, append = false): void {
    this.output.textContent = append ? this.output.textContent + text : text;
    if (append) this.output.scrollTop = this.output.scrollHeight;
  }

  // ---- problèmes ----
  private refreshing?: number;
  /** Un serveur peut signaler des centaines de fichiers d'affilée : un seul affichage pour tous. */
  refreshProblems(): void {
    this.refreshing ??= window.setTimeout(() => {
      this.refreshing = undefined;
      this.showProblems();
    }, 50);
  }

  private showProblems(): void {
    const S = monaco.MarkerSeverity;
    const markers = [...monaco.editor.getModelMarkers({}), ...this.closedProblems()].filter((m) => m.resource.scheme === 'file' && m.severity !== S.Hint).sort((a, b) => b.severity - a.severity || a.resource.path.localeCompare(b.resource.path) || a.startLineNumber - b.startLineNumber);
    const errors = markers.filter((m) => m.severity === S.Error).length;
    const warnings = markers.filter((m) => m.severity === S.Warning).length;
    this.counts = markers.length ? ` (${markers.length})` : '';
    this.onProblems(errors, warnings);
    this.problems.replaceChildren(...(markers.length ? markers.slice(0, 1000).map((m) => {
      const open = () => this.onOpenProblem(pathOf(m.resource), m.startLineNumber, m.startColumn);
      const kind = m.severity === S.Error ? 'error' : m.severity === S.Warning ? 'warning' : 'info';
      return h('div', { class: 'row', tabIndex: 0, title: m.message, onclick: open, onkeydown: (e: KeyboardEvent) => e.key === 'Enter' && open() },
        icon(kind, `m-${kind}`), h('span', {}, m.message.split('\n')[0]), h('small', {}, `${shownPath(pathOf(m.resource))}:${m.startLineNumber} · ${m.source ?? ''}`));
    }) : [h('p', { class: 'hint' }, tr`Aucun problème trouvé.`)]));
    this.renderTabs();
  }
}
