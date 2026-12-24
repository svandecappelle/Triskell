import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import * as monaco from 'monaco-editor';
import { api, on, relative } from './context';
import { attempt, h, icon, iconButton } from './ui';

type PanelTab = 'problems' | 'terminal' | 'console' | 'output';
const TITLES: Record<PanelTab, string> = { problems: 'Problèmes', terminal: 'Terminal', console: 'Console de débogage', output: 'Sortie' };

interface Term {
  id: number;
  xterm: Terminal;
  fit: FitAddon;
  host: HTMLElement;
}

export class Panel {
  readonly element: HTMLElement;
  onOpenProblem: (path: string, line: number, column: number) => void = () => {};
  onEvaluate: (expression: string) => void = () => {};
  onProblems: (errors: number, warnings: number) => void = () => {};
  private active: PanelTab = 'problems';
  private readonly tabs = h('div', { class: 'panel-tabs', role: 'tablist' });
  private readonly problems = h('div', { class: 'panel-body tree' });
  private readonly terminals = h('div', { class: 'panel-body terminals' });
  private readonly output = h('pre', { class: 'panel-body output' });
  private readonly consoleText = h('div', { class: 'console-text' });
  private readonly console: HTMLElement;
  private terms: Term[] = [];
  private current?: Term;
  private history: string[] = [];
  private counts = '';
  private fontSize = 13;

  constructor() {
    let at = 0;
    const input = h('input', { type: 'text', placeholder: 'Évaluer une expression dans la fonction arrêtée', ariaLabel: 'Évaluer une expression', spellcheck: false });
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
    this.element = h('section', { class: 'panel' }, this.tabs, this.problems, this.terminals, this.console, this.output);
    on('term-data', ({ id, data }) => this.terms.find((t) => t.id === id)?.xterm.write(data));
    on('term-exit', ({ id }) => this.removeTerm(id));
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
    this.terminals.hidden = tab !== 'terminal';
    this.console.hidden = tab !== 'console';
    this.output.hidden = tab !== 'output';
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
      ...(Object.keys(TITLES) as PanelTab[]).map((t) => h('button', {
        class: t === this.active ? 'active' : '', role: 'tab', ariaSelected: String(t === this.active),
        onclick: () => {
          if (t === 'terminal' && !this.terms.length) void attempt(() => this.newTerminal());
          else this.show(t);
        },
      }, TITLES[t] + (t === 'problems' ? this.counts : ''))),
      h('span', { class: 'spacer' }),
      this.active === 'terminal' && this.terms.length > 1 && h('span', { class: 'term-list' }, ...this.terms.map((t, i) => h('button', { class: t === this.current ? 'active' : '', onclick: () => this.select(t) }, String(i + 1)))),
      iconButton('add', 'Nouveau terminal', () => void attempt(() => this.newTerminal())),
      this.active === 'terminal' && this.current && iconButton('trash', 'Fermer ce terminal', () => void api.termKill(this.current!.id)),
      iconButton('chevron-down', 'Masquer le panneau (Ctrl+J)', () => this.toggle()),
    ];
    this.tabs.replaceChildren(...parts.filter((p) => !!p));
  }

  // ---- terminal ----
  async newTerminal(): Promise<Term> {
    const id = await api.termCreate(80, 24);
    const xterm = new Terminal({ fontFamily: "'JetBrains Mono', 'DejaVu Sans Mono', monospace", fontSize: this.fontSize, scrollback: 10_000, theme: termTheme() });
    const fit = new FitAddon();
    xterm.loadAddon(fit);
    const host = h('div', { class: 'term' });
    this.terminals.append(host);
    xterm.open(host);
    // Laisse passer les raccourcis de l'IDE ; copier-coller avec Ctrl+Maj+C / V.
    xterm.attachCustomKeyEventHandler((e) => {
      if (e.type === 'keydown' && e.ctrlKey && e.shiftKey && e.code === 'KeyC') {
        void navigator.clipboard.writeText(xterm.getSelection());
        e.preventDefault();
        return false;
      }
      return !(e.ctrlKey && e.shiftKey) && !(e.ctrlKey && e.key === 'j') && !/^F(5|9|10|11)$/.test(e.key);
    });
    xterm.onData((data) => void api.termWrite(id, data));
    xterm.onResize(({ cols, rows }) => void api.termResize(id, cols, rows));
    const term = { id, xterm, fit, host };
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
    const term = this.current ?? (await this.newTerminal());
    this.select(term);
    // Ctrl+U : efface une éventuelle saisie en attente.
    await api.termWrite(term.id, `\x15${command}\r`);
  }

  private removeTerm(id: number): void {
    const i = this.terms.findIndex((t) => t.id === id);
    if (i < 0) return;
    const [t] = this.terms.splice(i, 1);
    t.xterm.dispose();
    t.host.remove();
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
    this.fit();
  }

  applyTheme(): void {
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
  refreshProblems(): void {
    const S = monaco.MarkerSeverity;
    const markers = monaco.editor.getModelMarkers({}).filter((m) => m.resource.scheme === 'file' && m.severity !== S.Hint).sort((a, b) => b.severity - a.severity || a.resource.path.localeCompare(b.resource.path) || a.startLineNumber - b.startLineNumber);
    const errors = markers.filter((m) => m.severity === S.Error).length;
    const warnings = markers.filter((m) => m.severity === S.Warning).length;
    this.counts = markers.length ? ` (${markers.length})` : '';
    this.onProblems(errors, warnings);
    this.problems.replaceChildren(...(markers.length ? markers.slice(0, 1000).map((m) => {
      const open = () => this.onOpenProblem(m.resource.fsPath, m.startLineNumber, m.startColumn);
      const kind = m.severity === S.Error ? 'error' : m.severity === S.Warning ? 'warning' : 'info';
      return h('div', { class: 'row', tabIndex: 0, title: m.message, onclick: open, onkeydown: (e: KeyboardEvent) => e.key === 'Enter' && open() },
        icon(kind, `m-${kind}`), h('span', {}, m.message.split('\n')[0]), h('small', {}, `${relative(m.resource.fsPath)}:${m.startLineNumber} · ${m.source ?? ''}`));
    }) : [h('p', { class: 'hint' }, 'Aucun problème dans les fichiers ouverts.')]));
    this.renderTabs();
  }
}

function termTheme() {
  const css = getComputedStyle(document.documentElement);
  const v = (n: string) => css.getPropertyValue(n).trim();
  return { background: v('--panel'), foreground: v('--text'), cursor: v('--accent'), selectionBackground: v('--selection'), ...(document.documentElement.dataset.theme === 'light' ? { white: '#5b6270', brightWhite: '#30343d', yellow: '#8a6100', brightYellow: '#8a6100' } : {}) };
}
