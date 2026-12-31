import type { DebugProtocol as P } from '@vscode/debugprotocol';
import { chosenExceptions, DapClient, type DebugState, describeRule, EXCEPTIONS } from '../shared/dap';
import { testCommand } from '../shared/test-command';
import { splitArgs } from '../shared/text';
import type { LaunchConfig, Task, TestItem } from '../shared/types';
import { activeFolder, api, basename, folderOf, languageOf, named, on, onWindows, pathInFolder, settingsOf, trustedFolders, withSlashes, workspace } from './context';
import type { EditorArea } from './editor';
import { attempt, cleanError, h, icon, iconButton, toast } from './ui';
import { tr } from '../shared/i18n';

const STATES: Record<DebugState, string> = { starting: tr`Démarrage…`, running: tr`En cours d’exécution`, stopped: tr`Arrêté`, ended: tr`Terminé` };

/** Annoncé par Delve quand il attend un client. */
const LISTENING = /API server listening at: /;

export class DebugView {
  readonly element: HTMLElement;
  onOutput: (text: string, category: string) => void = () => {};
  onState: (state: DebugState | null) => void = () => {};
  /** Commande de test des réglages, qui lance Delve dans un terminal ; `found` : il attend. */
  onCommand: (task: Task, watch: { text: RegExp; found: () => void }) => Promise<{ stopped: boolean }> = async () => ({ stopped: true });
  onStopCommand: () => Promise<void> = async () => {};
  /** Commande lancée, débogueur pas encore joint. */
  private preparing?: object;
  /** La commande qui porte la session tourne encore. */
  private command?: { running: boolean };
  private readonly config = h('select', { ariaLabel: tr`Configuration de lancement` });
  private launches: { at: string; config: LaunchConfig }[] = [];
  private readonly args = h('input', { type: 'text', placeholder: tr`Arguments du programme`, ariaLabel: tr`Arguments du programme`, spellcheck: false });
  private readonly controls = h('div', { class: 'debug-controls' });
  private readonly body = h('div', { class: 'scroll' });
  private session?: { client: DapClient; id: number; language: string };
  /** Langage dont la vue montre les exceptions. */
  private shownLanguage?: string;
  private early: { id: number; msg: any }[] = [];
  private frames: P.StackFrame[] = [];
  private frameId?: number;
  private expanded = new Set<string>([tr`Variables lexicales`, 'Locals', 'Arguments']);
  private watches: string[] = [];
  private stopInfo = '';
  private renderId = 0;

  constructor(private readonly editors: EditorArea) {
    this.element = h('section', { class: 'view' },
      h('header', {}, h('h2', {}, tr`Débogage`)),
      h('div', { class: 'form' }, this.config, this.args),
      this.controls, this.body);
    on('proc-message', (m) => {
      if (this.session?.id === m.id) void this.session.client.receive(m.msg).catch((e) => toast(cleanError(e), 'error'));
      else if (!this.session) this.early.push(m);
    });
    on('proc-log', ({ id, text }) => this.session?.id === id && this.onOutput(text, 'stderr'));
    on('proc-exit', ({ id }) => this.session?.id === id && this.session.client.close());
    editors.onBreakpoints = (path) => {
      const s = this.session;
      if (s) void s.client.syncBreakpoints(path).catch(() => {});
      void this.render();
    };
    this.config.addEventListener('change', () => this.languageChanged());
    void this.render();
  }

  get state(): DebugState | null {
    return this.session?.client.state ?? (this.preparing ? 'starting' : null);
  }

  applySettings(): void {
    const old = this.launches[Number(this.config.value || NaN)];
    const folders = trustedFolders();
    this.launches = (folders.length ? folders : workspace.folders.slice(0, 1)).flatMap(({ root }) => settingsOf(root).launch.map((config) => ({ at: root, config })));
    this.config.replaceChildren(h('option', { value: '' }, tr`Fichier actif`), ...this.launches.map(({ at, config }, i) => h('option', { value: String(i) }, named(at, config.name))));
    const same = this.launches.findIndex(({ at, config }) => old && at === old.at && config.name === old.config.name);
    this.config.value = same < 0 ? '' : String(same);
    this.languageChanged();
  }

  /** Langage de la session, sinon celui que lancerait F5. */
  private get language(): string | undefined {
    if (this.session) return this.session.language;
    if (this.config.value !== '') return this.launches[Number(this.config.value)]?.config.language;
    const { path } = this.editors;
    return (path && languageOf(path)) || undefined;
  }
  /** Un autre fichier est affiché, ou une autre configuration choisie. */
  languageChanged(): void {
    if (this.language !== this.shownLanguage) void this.render();
  }

  /** Ce que lancent F5 et Ctrl+F5, et le projet `at` où le faire. */
  currentConfig(): { at: string; config: LaunchConfig } | null {
    if (this.config.value !== '') return this.launches[Number(this.config.value)];
    const path = this.editors.path;
    const language = path && languageOf(path);
    if (!path || !language) {
      toast(tr`Ouvrez un fichier Go, Python ou Perl`, 'error');
      return null;
    }
    return { at: activeFolder().root, config: { name: basename(path), language, program: path, args: splitArgs(this.args.value) } };
  }

  /** F5 : démarre, ou reprend l'exécution. */
  async startOrContinue(): Promise<void> {
    if (this.session) return void (await attempt(() => this.session!.client.resume('continue')));
    const current = this.currentConfig();
    if (current) await this.launch(current.config, current.at);
  }

  async debugTest(item: TestItem): Promise<void> {
    const at = (folderOf(item.target) ?? workspace.folders[0]).root;
    if (testCommand(settingsOf(at), item.language, !!workspace.remote, 'debug')) return this.debugCommand(item, at);
    const test = item.language === 'go' ? (item.name ? `^${item.name}$` : '') : item.name ? `${pathInFolder(item.target)}::${item.name}` : '';
    await this.launch({ name: item.name || basename(item.target), language: item.language, program: item.target, test }, at);
  }

  /** La commande de l'utilisateur lance Delve, souvent dans un conteneur ; on s'y joint dès qu'il écoute. */
  private async debugCommand(item: TestItem, at: string): Promise<void> {
    if (this.session || this.preparing) return toast(tr`Une session de débogage est déjà en cours`, 'error');
    const turn = (this.preparing = {});
    this.onOutput('', 'clear');
    this.early = [];
    this.onState('starting');
    void this.render();
    await attempt(async () => {
      try {
        await this.editors.saveAll(true);
        const { task, port } = await api.testTask([item], false, 'debug', at);
        if (this.preparing !== turn) return;
        const { promise: ready, resolve, reject } = Promise.withResolvers<boolean>();
        const command: { running: boolean } = { running: true };
        this.command = command;
        void this.onCommand(task, { text: LISTENING, found: () => resolve(true) }).then(({ stopped }) => {
          command.running = false;
          if (stopped) resolve(false);
          else reject(new Error(tr`La commande a fini sans que Delve attende de connexion : voir le terminal`));
        }, (e) => {
          command.running = false;
          reject(e);
        });
        if (!(await ready) || this.preparing !== turn) return;
        const plan = await api.debugAttach(port!, item.target, at);
        if (this.preparing !== turn) return void api.procStop(plan.id);
        this.preparing = undefined;
        await this.connect(plan);
      } catch (e) {
        if (this.preparing === turn && this.command?.running) void this.onStopCommand();
        throw e;
      } finally {
        if (this.preparing === turn) {
          this.preparing = undefined;
          this.onState(null);
          void this.render();
        }
      }
    });
  }

  private async launch(request: Parameters<typeof api.debugStart>[0], at: string): Promise<void> {
    if (this.session || this.preparing) return toast(tr`Une session de débogage est déjà en cours`, 'error');
    await this.editors.saveAll(true);
    this.onOutput('', 'clear');
    this.early = [];
    await attempt(async () => {
      const plan = await api.debugStart(request, at);
      this.onState('starting');
      await this.connect(plan);
    });
  }

  private async connect({ id, adapter, launch }: Awaited<ReturnType<typeof api.debugStart>>): Promise<void> {
    const client = new DapClient((msg) => void api.procSend(id, msg), this.editors.breakpoints, {
      state: (state) => this.stateChanged(state),
      stopped: (frames, reason, text) => void this.stopped(frames, reason, text),
      output: (text, category) => this.onOutput(text, category),
      breakpoints: () => {
        this.editors.renderBreakpoints();
        void this.render();
      },
    }, onWindows() ? withSlashes : undefined, this.editors.exceptions);
    this.session = { client, id, language: adapter };
    void this.render();
    for (const m of this.early.splice(0)) if (m.id === id) void client.receive(m.msg);
    try {
      await client.start(adapter, launch);
    } catch (e) {
      if ((client.state as DebugState) !== 'ended') await client.stop();
      throw e;
    }
  }

  private stateChanged(state: DebugState): void {
    if (state !== 'stopped') {
      void this.editors.showStopped(undefined);
      this.frames = [];
      this.stopInfo = '';
    }
    if (state === 'ended') {
      const id = this.session?.id;
      this.session = undefined;
      if (id) void api.procStop(id);
      // Delve finit avec la session, et la commande avec lui ; sinon on l'arrête.
      const { command } = this;
      this.command = undefined;
      if (command) setTimeout(() => command.running && void this.onStopCommand(), 5000);
      for (const list of this.editors.breakpoints.values()) for (const b of list) b.verified = undefined;
      this.editors.renderBreakpoints();
      this.onState(null);
    } else this.onState(state);
    void this.render();
  }

  private async stopped(frames: P.StackFrame[], reason: string, text?: string): Promise<void> {
    this.frames = frames;
    this.stopInfo = reason === 'exception' ? tr`Exception : ${text ?? ''}` : '';
    const top = frames.find((f) => f.source?.path && !f.source.sourceReference && f.presentationHint !== 'subtle') ?? frames[0];
    if (top) await this.selectFrame(top);
  }

  private async selectFrame(frame: P.StackFrame): Promise<void> {
    this.frameId = frame.id;
    const path = frame.source?.path;
    if (path) await attempt(() => this.editors.showStopped({ path, line: frame.line }));
    await this.render();
  }

  step(command: 'next' | 'stepIn' | 'stepOut'): void {
    void attempt(() => this.session?.client.resume(command));
  }
  async stop(): Promise<void> {
    if (this.preparing) {
      this.preparing = undefined;
      this.onState(null);
      void this.render();
      return this.onStopCommand();
    }
    await this.session?.client.stop();
  }

  async evaluate(expression: string): Promise<void> {
    this.onOutput(`› ${expression}\n`, 'input');
    if (!this.session) return this.onOutput(tr`Aucune session de débogage\n`, 'stderr');
    try {
      const r = await this.session.client.evaluate(expression, this.frameId);
      if (r.result) this.onOutput(`${r.result}\n`, 'result');
      void this.render();
    } catch (e) {
      this.onOutput(`${cleanError(e)}\n`, 'stderr');
    }
  }

  private async render(): Promise<void> {
    const run = ++this.renderId;
    const client = this.session?.client;
    const state = this.state;
    const button = (name: string, title: string, enabled: boolean, action: () => void) => {
      const b = iconButton(name, title, action);
      b.disabled = !enabled;
      return b;
    };
    const halted = state === 'stopped';
    this.controls.replaceChildren(
      client
        ? button(halted ? 'debug-continue' : 'debug-pause', halted ? tr`Continuer (F5)` : 'Pause', halted || state === 'running', () => void (halted ? this.startOrContinue() : attempt(() => client.pause())))
        : button('debug-start', tr`Déboguer (F5)`, !state, () => void this.startOrContinue()),
      button('debug-step-over', tr`Pas à pas principal (F10)`, halted, () => this.step('next')),
      button('debug-step-into', tr`Entrer (F11)`, halted, () => this.step('stepIn')),
      button('debug-step-out', tr`Sortir (Maj+F11)`, halted, () => this.step('stepOut')),
      button('debug-stop', tr`Arrêter (Maj+F5)`, !!state, () => void this.stop()),
      h('span', { class: 'hint' }, state ? STATES[state] : ''),
    );

    const parts: HTMLElement[] = [];
    if (this.stopInfo) parts.push(h('p', { class: 'hint error-text' }, this.stopInfo));
    if (halted && client && this.frameId !== undefined) {
      const scopes = (await client.scopes(this.frameId).catch(() => [])) ?? [];
      if (run !== this.renderId) return;
      const holder = h('div', {}, h('div', { class: 'group' }, 'Variables'));
      for (const s of scopes) holder.append(this.variable(client, { name: s.name, value: '', variablesReference: s.variablesReference }, s.name, 0));
      parts.push(holder, await this.watchSection(client));
      if (run !== this.renderId) return;
      parts.push(h('div', {}, h('div', { class: 'group' }, tr`Pile d’appels`), ...this.frames.map((f) =>
        h('div', { class: `row ${f.id === this.frameId ? 'selected' : ''}`, tabIndex: 0, onclick: () => void this.selectFrame(f), onkeydown: (e: KeyboardEvent) => e.key === 'Enter' && void this.selectFrame(f) },
          h('span', {}, f.name), h('small', {}, f.source?.path ? `${basename(f.source.path)}:${f.line}` : '')))));
    } else parts.push(await this.watchSection());
    if (run !== this.renderId) return;
    const all = [...this.editors.breakpoints].flatMap(([path, list]) => list.map((b) => ({ path, ...b })));
    parts.push(h('div', {}, h('div', { class: 'group' }, tr`Points d’arrêt`),
      ...(all.length ? all.map((b) => h('div', { class: 'row', tabIndex: 0, onclick: () => void attempt(() => this.editors.open(b.path, { line: b.line })) },
        icon(b.logMessage ? 'comment' : 'circle-filled', 't-failed'), h('span', {}, `${basename(b.path)}:${b.line}`), h('small', { title: describeRule(b) }, describeRule(b)))) : [h('p', { class: 'hint' }, tr`Cliquez dans la marge ou appuyez sur F9.`)])));
    parts.push(...this.exceptionSection());
    this.body.replaceChildren(...parts);
  }

  /** Sur quelles exceptions s'arrêter ; le choix vaut aussitôt, et pour les lancements suivants. */
  private exceptionSection(): HTMLElement[] {
    const language = (this.shownLanguage = this.language);
    const filters = language ? EXCEPTIONS[language] : undefined;
    if (!language || !filters) return [];
    const chosen = chosenExceptions(this.editors.exceptions, language);
    return [h('div', {}, h('div', { class: 'group' }, tr`S’arrêter sur les exceptions`), ...filters.map((f) => {
      const box = h('input', { type: 'checkbox', checked: chosen.includes(f.id), onchange: () => {
        const now = chosenExceptions(this.editors.exceptions, language);
        this.editors.exceptions.set(language, box.checked ? [...now, f.id] : now.filter((id) => id !== f.id));
        this.editors.onSession();
        void attempt(() => this.session?.client.syncExceptions());
      } });
      return h('label', { class: 'exception' }, box, f.label);
    }))];
  }

  private async watchSection(client?: DapClient): Promise<HTMLElement> {
    const rows = await Promise.all(this.watches.map(async (expression, i) => {
      let v: { value: string; variablesReference: number } = { value: '', variablesReference: 0 };
      if (client) {
        try {
          const r = await client.evaluate(expression, this.frameId, 'watch');
          v = { value: r.result, variablesReference: r.variablesReference };
        } catch (e) {
          v.value = cleanError(e);
        }
      }
      const el = client ? this.variable(client, { name: expression, ...v }, `watch:${expression}`, 0) : h('div', {}, h('div', { class: 'row' }, h('span', {}, expression)));
      el.firstElementChild!.append(h('span', { class: 'row-actions' }, iconButton('close', tr`Retirer`, () => (this.watches.splice(i, 1), void this.render()))));
      return el;
    }));
    const input = h('input', { type: 'text', placeholder: tr`Ajouter une expression`, ariaLabel: tr`Ajouter une expression à surveiller`, spellcheck: false, onkeydown: (e: KeyboardEvent) => {
      if (e.key !== 'Enter' || !input.value.trim()) return;
      this.watches.push(input.value.trim());
      void this.render();
    } });
    return h('div', {}, h('div', { class: 'group' }, tr`Expressions surveillées`), ...rows, h('div', { class: 'form' }, input));
  }

  /** Nœud repliable ; `key` conserve l'ouverture d'un arrêt à l'autre. */
  private variable(client: DapClient, v: P.Variable, key: string, depth: number): HTMLElement {
    const kids = h('div', {});
    const arrow = icon('blank');
    let loaded = false;
    const update = async () => {
      const open = this.expanded.has(key);
      arrow.className = `codicon codicon-${v.variablesReference ? (open ? 'chevron-down' : 'chevron-right') : 'blank'}`;
      kids.hidden = !open;
      if (!open || loaded || !v.variablesReference) return;
      loaded = true;
      const list = await client.variables(v.variablesReference).catch(() => []);
      kids.replaceChildren(...list.map((c) => this.variable(client, c, `${key}/${c.name}`, depth + 1)));
    };
    const toggle = () => {
      if (!this.expanded.delete(key)) this.expanded.add(key);
      void update();
    };
    void update();
    return h('div', {},
      h('div', { class: 'row variable', tabIndex: 0, title: v.type ? `${v.name} (${v.type})\n${v.value}` : v.name, style: `padding-left:${8 + depth * 14}px`, onclick: toggle, onkeydown: (e: KeyboardEvent) => e.key === 'Enter' && toggle() },
        arrow, h('span', { class: 'var-name' }, v.name), h('span', { class: 'var-value' }, v.value)),
      kids);
  }
}
