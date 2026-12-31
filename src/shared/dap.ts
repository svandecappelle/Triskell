/** Client Debug Adapter Protocol indépendant du transport et de l'interface. */
import type { DebugProtocol as P } from '@vscode/debugprotocol';
import { locale, tr } from './i18n';

/** Ce qui décide d'un arrêt ; vide : toujours. */
export interface BreakpointRule {
  condition?: string;
  /** Passages retenus : « 3 » (le troisième seulement), « >=3 », « %3 » (un sur trois). */
  hitCondition?: string;
  /** Écrit ce message au lieu de s'arrêter ; {expression} y est remplacé par sa valeur. */
  logMessage?: string;
}
export interface Breakpoint extends BreakpointRule {
  line: number;
  verified?: boolean;
}
export type Breakpoints = Map<string, Breakpoint[]>;

/** Seules écritures comprises à la fois par Delve, debugpy et l'adaptateur Perl. */
export const HIT_CONDITION = /^(==|>=|<=|>|<|%)?\s*([1-9]\d*)$/;

/** Règle en quelques mots ; vide pour un point d'arrêt simple. */
export const describeRule = ({ condition, hitCondition, logMessage }: BreakpointRule): string =>
  [condition && tr`si ${condition}`, hitCondition && tr`passage ${hitCondition}`, logMessage && tr`écrit « ${logMessage} »`].filter(Boolean).join(' · ');

export interface ExceptionFilter {
  id: string;
  label: string;
  /** Actif tant que l'utilisateur n'a rien choisi. */
  default: boolean;
}
/** Exceptions sur lesquelles s'arrêter, par langage ; les identifiants sont ceux des adaptateurs. */
export const EXCEPTIONS: Record<string, ExceptionFilter[]> = {
  go: [
    { id: 'unrecovered-panic', label: tr`Panic non rattrapé`, default: true },
    { id: 'runtime-fatal-throw', label: tr`Erreur fatale de Go`, default: true },
  ],
  python: [
    { id: 'raised', label: tr`Toutes, même rattrapées`, default: false },
    { id: 'userUnhandled', label: tr`Non rattrapées par votre code`, default: false },
    { id: 'uncaught', label: tr`Celles qui arrêtent le programme`, default: true },
  ],
  perl: [
    { id: 'die', label: tr`Toutes, même rattrapées`, default: false },
    { id: 'uncaught', label: tr`Celles qui arrêtent le programme`, default: true },
  ],
};
/** Choix de l'utilisateur, par langage ; absent : ceux par défaut. */
export type ChosenExceptions = Map<string, string[]>;
export const chosenExceptions = (chosen: ChosenExceptions, language: string): string[] =>
  chosen.get(language) ?? (EXCEPTIONS[language] ?? []).filter((f) => f.default).map((f) => f.id);
export type DebugState = 'starting' | 'running' | 'stopped' | 'ended';

export interface DebugEvents {
  state(state: DebugState): void;
  stopped(frames: P.StackFrame[], reason: string, text?: string): void;
  output(text: string, category: string): void;
  breakpoints(file: string): void;
}

export class DapClient {
  state: DebugState = 'starting';
  threadId = 0;
  private seq = 0;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  private capabilities: P.Capabilities = {};
  private configured = false;
  private adapter = '';

  constructor(
    private readonly send: (msg: unknown) => void,
    private readonly breakpoints: Breakpoints,
    private readonly events: DebugEvents,
    /** Écrit un chemin de l'adaptateur comme Triskell le fait. */
    private readonly path: (path: string) => string = (p) => p,
    private readonly exceptions: ChosenExceptions = new Map(),
  ) {}

  request<T = any>(command: string, args?: unknown): Promise<T> {
    if (this.state === 'ended') return Promise.reject(new Error(tr`Session de débogage terminée`));
    const seq = ++this.seq;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(seq, { resolve, reject });
      this.send({ seq, type: 'request', command, arguments: args });
    });
  }

  async start(adapterID: string, launch: Record<string, unknown>): Promise<void> {
    this.adapter = adapterID;
    this.capabilities =
      (await this.request<P.Capabilities>('initialize', {
        clientID: 'triskell',
        clientName: 'Triskell',
        adapterID,
        linesStartAt1: true,
        columnsStartAt1: true,
        pathFormat: 'path',
        supportsVariableType: true,
        supportsRunInTerminalRequest: false,
        locale: locale(),
      })) ?? {};
    // La réponse à « launch » n'arrive qu'après configurationDone chez certains adaptateurs.
    await this.request(launch.request === 'attach' ? 'attach' : 'launch', launch);
    if (this.state === 'starting') this.setState('running');
  }

  async receive(msg: any): Promise<void> {
    if (msg.type === 'response') {
      const waiting = this.pending.get(msg.request_seq);
      this.pending.delete(msg.request_seq);
      if (!waiting) return;
      if (msg.success) waiting.resolve(msg.body);
      else waiting.reject(new Error(formatError(msg)));
    } else if (msg.type === 'event') {
      await this.onEvent(msg.event, msg.body ?? {});
    } else if (msg.type === 'request') {
      this.send({ seq: ++this.seq, type: 'response', request_seq: msg.seq, command: msg.command, success: false, message: tr`non pris en charge` });
    }
  }

  private async onEvent(event: string, body: any): Promise<void> {
    switch (event) {
      case 'initialized': {
        for (const file of this.breakpoints.keys()) await this.syncBreakpoints(file, true).catch((e) => this.events.output(tr`Points d’arrêt refusés (${file}) : ${e.message}\n`, 'stderr'));
        this.configured = true;
        await this.syncExceptions().catch(() => {});
        await this.request('configurationDone').catch(() => {});
        break;
      }
      case 'stopped': {
        this.threadId = body.threadId ?? this.threadId;
        if (!this.threadId) this.threadId = (await this.request('threads')).threads[0]?.id ?? 0;
        const { stackFrames } = await this.request<P.StackTraceResponse['body']>('stackTrace', {
          threadId: this.threadId,
          startFrame: 0,
          levels: 100,
        });
        for (const f of stackFrames) if (f.source?.path) f.source.path = this.path(f.source.path);
        this.setState('stopped');
        this.events.stopped(stackFrames, body.reason, body.text ?? body.description);
        break;
      }
      case 'continued':
        this.setState('running');
        break;
      case 'output':
        if (body.category !== 'telemetry') this.events.output(body.output, body.category ?? 'console');
        break;
      case 'breakpoint': {
        // Un adaptateur peut confirmer un point d'arrêt après coup (module chargé tardivement).
        const file = this.path(body.breakpoint?.source?.path ?? '');
        const bp = this.breakpoints.get(file)?.find((b) => b.line === body.breakpoint.line);
        if (bp) {
          bp.verified = body.breakpoint.verified;
          this.events.breakpoints(file);
        }
        break;
      }
      case 'exited':
        this.events.output(tr`Processus terminé (code ${body.exitCode})\n`, 'console');
        break;
      case 'terminated':
        await this.stop();
        break;
    }
  }

  /** Applique le choix des exceptions, aussi en cours de session. */
  async syncExceptions(): Promise<void> {
    if (!this.configured) return;
    const wanted = chosenExceptions(this.exceptions, this.adapter);
    const offered = (this.capabilities.exceptionBreakpointFilters ?? []).map((f) => f.filter);
    await this.request('setExceptionBreakpoints', { filters: offered.filter((f) => wanted.includes(f)) });
  }

  async syncBreakpoints(file: string, initial = false): Promise<void> {
    if (!initial && !this.configured) return;
    const list = this.breakpoints.get(file) ?? [];
    const body = await this.request<P.SetBreakpointsResponse['body']>('setBreakpoints', {
      source: { path: file, name: file.split('/').pop() },
      breakpoints: list.map(({ line, condition, hitCondition, logMessage }) => ({ line, condition, hitCondition, logMessage })),
      lines: list.map((b) => b.line),
    });
    body.breakpoints.forEach((result, i) => {
      const bp = list[i];
      if (!bp) return;
      // Message refusé, par exemple : l'adaptateur dit pourquoi.
      if (!result.verified && result.message && bp.verified !== false) this.events.output(tr`Point d’arrêt ${file.split('/').pop()!}:${bp.line} : ${result.message}\n`, 'stderr');
      bp.verified = result.verified;
      if (result.line) bp.line = result.line;
    });
    this.events.breakpoints(file);
  }

  async resume(command: 'continue' | 'next' | 'stepIn' | 'stepOut'): Promise<void> {
    if (this.state !== 'stopped') return;
    // L'état change avant l'envoi : « stopped » peut précéder la réponse.
    this.setState('running');
    await this.request(command, { threadId: this.threadId });
  }

  pause(): Promise<unknown> {
    return this.request('pause', { threadId: this.threadId || 1 });
  }

  async scopes(frameId: number): Promise<P.Scope[]> {
    return (await this.request('scopes', { frameId })).scopes;
  }

  async variables(variablesReference: number): Promise<P.Variable[]> {
    return (await this.request('variables', { variablesReference })).variables;
  }

  evaluate(expression: string, frameId?: number, context = 'repl'): Promise<P.EvaluateResponse['body']> {
    return this.request('evaluate', { expression, frameId, context });
  }

  async stop(): Promise<void> {
    if (this.state === 'ended') return;
    const bye = this.request('disconnect', { terminateDebuggee: true }).catch(() => {});
    await Promise.race([bye, new Promise((r) => setTimeout(r, 1500))]);
    this.close();
  }

  close(): void {
    if (this.state === 'ended') return;
    this.setState('ended');
    for (const p of this.pending.values()) p.reject(new Error(tr`Session de débogage terminée`));
    this.pending.clear();
  }

  private setState(state: DebugState): void {
    if (this.state === state) return;
    this.state = state;
    this.events.state(state);
  }
}

function formatError(msg: any): string {
  const e = msg.body?.error;
  if (!e?.format) return msg.message ?? tr`Erreur du débogueur`;
  return e.format.replace(/\{(\w+)\}/g, (_: string, k: string) => e.variables?.[k] ?? '');
}
