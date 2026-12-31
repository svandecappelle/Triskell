/** Adaptateur DAP pour Perl, bâti sur `perl -d` : aucun module CPAN requis. */
import type { ChildProcess } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { join, tmpdir, WINDOWS } from '../main/paths';
import { spawn, stopTree } from '../main/spawn';
import helper from './helper.pl';
import { EXCEPTIONS, type Breakpoint, HIT_CONDITION } from '../shared/dap';
import { tr } from '../shared/i18n';

const PROMPT = / {2}DB<+\d+>+ $/;
const quote = (s: string) => `'${s.replace(/[\\']/g, '\\$&').replace(/\r?\n/g, ' ')}'`;

/** Découpe « i vaut {$i} » en textes et expressions ; les accolades d'une expression vont par paires. */
function messageParts(message: string): { text?: string; expression?: string }[] {
  const parts: { text?: string; expression?: string }[] = [];
  let text = '';
  for (let i = 0; i < message.length; i++) {
    if (message[i] !== '{') {
      text += message[i];
      continue;
    }
    let end = i;
    for (let depth = 0; end < message.length; end++) {
      if (message[end] === '{') depth++;
      else if (message[end] === '}' && !--depth) break;
    }
    const expression = message.slice(i + 1, end).trim();
    if (end === message.length || !expression) {
      text += message[i];
      continue;
    }
    if (text) parts.push({ text });
    text = '';
    parts.push({ expression });
    i = end;
  }
  if (text) parts.push({ text });
  return parts;
}

/** Expression Perl, vraie s'il faut s'arrêter ; vide : toujours. La condition est lue d'abord : seuls les passages où elle est vraie comptent. */
function rule({ condition, hitCondition, logMessage }: Breakpoint): string {
  const tests: string[] = [];
  if (condition) tests.push(hitCondition || logMessage ? `(do { ${condition} })` : condition);
  const [, op, count] = HIT_CONDITION.exec(hitCondition ?? '') ?? [];
  if (count) tests.push(`Triskell::DB::hit(${quote(op ?? '==')}, ${count}, ${quote(condition ?? '')})`);
  if (logMessage) {
    // Chaque expression à part : une seule erreur n'efface pas le message.
    const parts = messageParts(logMessage).map((p) => (p.expression ? `Triskell::DB::shown([eval ${quote(p.expression)}], $@)` : quote(p.text!)));
    tests.push(`Triskell::DB::note(${parts.join(', ')})`);
  }
  return tests.join(' && ');
}

export class PerlAdapter {
  private seq = 0;
  private child?: ChildProcess;
  private server?: Server;
  private socket?: Socket;
  private buffer = '';
  private dir = '';
  private waiting?: (text: string) => void;
  private queue: Promise<unknown> = Promise.resolve();
  private stopped = false;
  private ended = false;
  private wanted = new Map<string, Breakpoint[]>();
  private dirty = new Set<string>();
  /** Exceptions à transmettre au prochain arrêt. */
  private exceptions?: string;
  /** Message de l'exception qui vient d'arrêter le programme. */
  private died?: string;
  private configured!: () => void;
  private readonly configurationDone = new Promise<void>((r) => (this.configured = r));
  private pausing = false;

  constructor(private readonly send: (msg: unknown) => void) {}

  async receive(msg: any): Promise<void> {
    if (msg.type !== 'request') return;
    const respond = (success: boolean, body?: unknown, message?: string) =>
      this.send({ seq: ++this.seq, type: 'response', request_seq: msg.seq, command: msg.command, success, body, message });
    try {
      const fn = (this.commands as Record<string, (a: any) => unknown>)[msg.command];
      if (!fn) throw new Error(tr`Commande non prise en charge : ${msg.command}`);
      const body: any = await fn(msg.arguments ?? {});
      const after = body?.after;
      respond(true, after ? undefined : body);
      after?.();
    } catch (e) {
      respond(false, undefined, e instanceof Error ? e.message : String(e));
    }
  }

  private event(event: string, body?: unknown): void {
    this.send({ seq: ++this.seq, type: 'event', event, body });
  }

  private readonly commands = {
    initialize: () => ({
      supportsConfigurationDoneRequest: true, supportsConditionalBreakpoints: true, supportsHitConditionalBreakpoints: true, supportsLogPoints: true, supportsEvaluateForHovers: true,
      exceptionBreakpointFilters: EXCEPTIONS.perl.map((f) => ({ filter: f.id, label: f.label, default: f.default })),
    }),
    launch: (a: any) => this.launch(a),
    setBreakpoints: (a: any) => this.setBreakpoints(a),
    setExceptionBreakpoints: async (a: any) => {
      this.exceptions = ['die', 'uncaught'].find((f) => a.filters?.includes(f)) ?? '';
      if (this.stopped) await this.sendExceptions();
      return {};
    },
    configurationDone: () => this.configured(),
    threads: () => ({ threads: [{ id: 1, name: 'main' }] }),
    stackTrace: async () => {
      const frames = await this.query('Triskell::DB::stack()');
      return {
        totalFrames: frames.length,
        stackFrames: frames.map((f: any, i: number) => ({
          id: i + 1,
          name: f.name,
          line: f.line,
          column: 1,
          source: { path: f.file, name: f.file.split('/').pop() },
          // « croak » : l'erreur est chez l'appelant.
          presentationHint: /\/Carp(\/Heavy)?\.pm$/.test(f.file) ? 'subtle' : undefined,
        })),
      };
    },
    scopes: (a: any) => ({
      scopes: [
        { name: tr`Variables lexicales`, variablesReference: a.frameId, expensive: false },
        { name: tr`Globales`, variablesReference: 999, expensive: true },
      ],
    }),
    variables: async (a: any) => ({ variables: await this.variables(a.variablesReference) }),
    evaluate: (a: any) => this.evaluate(a),
    continue: () => this.resume('c'),
    next: () => this.resume('n'),
    stepIn: () => this.resume('s'),
    stepOut: () => this.resume('r'),
    pause: () => {
      // perl -d ne s'interrompt que par un signal, que Windows n'a pas.
      if (WINDOWS) throw new Error(tr`Pause impossible en Perl sous Windows : posez un point d’arrêt, il sera pris en compte au prochain arrêt`);
      this.pausing = true;
      this.child?.kill('SIGINT');
    },
    disconnect: () => this.dispose(),
    terminate: () => this.dispose(),
  };

  private async launch(a: any): Promise<any> {
    this.dir = mkdtempSync(join(tmpdir(), 'triskell-perl-'));
    const helperPath = join(this.dir, 'helper.pl');
    writeFileSync(helperPath, helper);
    this.server = createServer((socket) => {
      this.server?.close();
      this.socket = socket;
      socket.setEncoding('utf8');
      socket.on('data', (d: string) => this.onData(d));
      socket.on('error', () => {});
    });
    await new Promise<void>((resolve) => this.server!.listen(0, '127.0.0.1', resolve));
    const { port } = this.server.address() as { port: number };
    const includes = (a.includePaths ?? []).map((p: string) => `-I${p}`);
    const ready = this.nextPrompt();
    const child = spawn(a.perl ?? 'perl', ['-d', ...includes, a.program, ...(a.args ?? [])], {
      cwd: a.cwd,
      env: { ...process.env, ...a.env, TRISKELL_HELPER: helperPath, PERLDB_OPTS: `RemotePort=127.0.0.1:${port} inhibit_exit=0 ReadLine=0` },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this.child = child;
    let errors = '';
    child.stdout!.setEncoding('utf8').on('data', (output) => this.event('output', { category: 'stdout', output }));
    child.stderr!.setEncoding('utf8').on('data', (output) => {
      errors += output;
      this.event('output', { category: 'stderr', output });
    });
    const failed = new Promise<never>((_, reject) => {
      child.on('error', (e) => reject(new Error(tr`Impossible de lancer Perl : ${e.message}`)));
      child.on('close', (code) => {
        reject(new Error(errors.trim() || tr`Le programme s’est arrêté au démarrage`));
        this.finish(code);
      });
    });
    failed.catch(() => {});
    await Promise.race([ready, failed]);
    this.stopped = true;
const loaded = await this.command(`print {$DB::OUT} do($ENV{TRISKELL_HELPER}) ? "\\x01ok\\x02" : "${tr`Erreur : `}$@ $!"`);
    if (!loaded.includes('\x01ok')) throw new Error(tr`Débogueur Perl indisponible. ${loaded.trim()}`);
    this.event('initialized');
    await this.configurationDone;
    return {
      after: async () => {
        if (a.stopOnEntry || (await this.atBreakpoint())) this.announce('entry');
        else this.go('c');
      },
    };
  }

  /** perl -d s'arrête avant la première instruction : un point d'arrêt posé là serait sinon manqué. */
  private async atBreakpoint(): Promise<boolean> {
    const [top] = await this.query('Triskell::DB::stack()');
    const found = (this.wanted.get(top.file) ?? []).find((b) => b.line === top.line);
    if (!found) return false;
    const test = rule(found);
    // Une condition illisible n'arrête pas, comme ailleurs dans le programme.
    return !test || (await this.query(`Triskell::DB::reply(Triskell::DB::num((${test}) ? 1 : 0))`).catch(() => 0)) === 1;
  }

  private onData(data: string): void {
    this.buffer += data;
    this.buffer = this.buffer.replace(/\x03([^\x02]*)\x02/g, (_, json) => {
      const { path, lines = [], log, died } = JSON.parse(json);
      if (log !== undefined) this.event('output', { category: 'console', output: `${log}\n` });
      if (died !== undefined) this.died = died;
      for (const line of lines) this.event('breakpoint', { reason: 'changed', breakpoint: { verified: true, line, source: { path } } });
      return '';
    });
    if (!PROMPT.test(this.buffer)) return;
    const text = this.buffer.replace(PROMPT, '');
    this.buffer = '';
    const done = this.waiting;
    this.waiting = undefined;
    done?.(text);
  }

  private nextPrompt(): Promise<string> {
    return new Promise((resolve) => (this.waiting = resolve));
  }

  /** Envoie une commande au débogueur arrêté et attend l'invite suivante. */
  private command(line: string): Promise<string> {
    const run = this.queue.then(() => {
      if (this.ended) throw new Error(tr`Programme terminé`);
      if (!this.stopped) throw new Error(tr`Le programme est en cours d’exécution`);
      const answer = this.nextPrompt();
      this.socket!.write(`${line}\n`);
      return answer;
    });
    this.queue = run.catch(() => {});
    return run;
  }

  private async query(call: string): Promise<any> {
    const text = await this.command(call);
    const match = /\x01([^\x02]*)\x02/.exec(text);
    if (!match) throw new Error(text.trim().split('\n')[0].replace(/ at \(eval \d+\).*/, '') || tr`Pas de réponse de Perl`);
    return JSON.parse(match[1]);
  }

  private resume(command: string): { after: () => void } {
    if (!this.stopped) throw new Error(tr`Le programme est déjà en cours d’exécution`);
    return { after: () => this.go(command) };
  }

  private go(command: string): void {
    this.queue = this.queue.then(async () => {
      if (this.ended) return;
      this.stopped = false;
      const answer = this.nextPrompt();
      this.socket!.write(`${command}\n`);
      void answer.then(async () => {
        if (this.ended) return;
        this.stopped = true;
        for (const file of [...this.dirty]) await this.sendBreakpoints(file).catch(() => {});
        await this.sendExceptions().catch(() => {});
        this.announce(this.died !== undefined ? 'exception' : this.pausing ? 'pause' : command === 'c' ? 'breakpoint' : 'step', this.died);
        this.died = undefined;
        this.pausing = false;
      });
    });
  }

  private announce(reason: string, text?: string): void {
    this.event('stopped', { reason, text, threadId: 1, allThreadsStopped: true });
  }

  private async setBreakpoints(a: any): Promise<unknown> {
    const file = a.source.path;
    this.wanted.set(file, a.breakpoints ?? []);
    if (!this.stopped) {
      // perl5db n'écoute qu'à l'arrêt : appliqué au prochain arrêt.
      this.dirty.add(file);
      return { breakpoints: a.breakpoints.map((b: any) => ({ verified: false, line: b.line, message: tr`Actif au prochain arrêt` })) };
    }
    const lines = await this.sendBreakpoints(file);
    return { breakpoints: a.breakpoints.map((b: any, i: number) => ({ verified: lines[i] > 0, line: lines[i] || b.line })) };
  }

  private async sendExceptions(): Promise<void> {
    const { exceptions } = this;
    if (exceptions === undefined) return;
    this.exceptions = undefined;
    await this.query(`Triskell::DB::exceptions(${quote(exceptions)})`);
  }

  private async sendBreakpoints(file: string): Promise<number[]> {
    this.dirty.delete(file);
    const list = this.wanted.get(file) ?? [];
    const args = list.map((b) => `[${b.line},${quote(rule(b))}]`);
    const lines: number[] = await this.query(`Triskell::DB::set(${[quote(file), ...args].join(',')})`);
    list.forEach((b, i) => (b.line = lines[i] || b.line));
    return lines;
  }

  private async variables(ref: number): Promise<any[]> {
    if (ref === 999) return this.query('Triskell::DB::globals()');
    if (ref >= 1000) return this.query(`Triskell::DB::vars(${ref})`);
    const result = await this.query(`Triskell::DB::scope(${ref - 1})`);
    if (Array.isArray(result)) return result;
    if (ref !== 1) return [];
    return this.anonymousScope(result);
  }

  private async anonymousScope(at: { file: string; line: number }): Promise<any[]> {
    let source: string;
    try {
      source = readFileSync(at.file, 'utf8');
    } catch {
      return [];
    }
    const names = new Set<string>();
    for (const m of source.split('\n').slice(0, at.line).join('\n').matchAll(/\b(?:my|our|state)\s*(\([^)]*\)|[$@%]\w+)/g))
      for (const n of m[1].matchAll(/[$@%][A-Za-z_]\w*/g)) names.add(n[0]);
    if (!names.size) return [];
    const args = [...names].sort().map((n) => `${quote(n)},scalar(Triskell::DB::lexical(\\${n},${quote(n)}))`);
    return this.query(`Triskell::DB::given(${args.join(',')})`);
  }

  private async evaluate(a: any): Promise<unknown> {
    if ((a.frameId ?? 1) !== 1) throw new Error(tr`Perl n’évalue des expressions que dans la fonction en haut de la pile`);
    const expression = String(a.expression).replace(/\r?\n/g, ' ').trim();
    const v = await this.query(`$Triskell::DB::r = [ do { ${expression} } ]; Triskell::DB::result($Triskell::DB::r)`);
    return { result: v.value, type: v.type, variablesReference: v.variablesReference };
  }

  private finish(code: number | null): void {
    if (this.ended) return;
    this.ended = true;
    this.waiting?.('');
    this.waiting = undefined;
    this.cleanup();
    this.event('exited', { exitCode: code ?? -1 });
    this.event('terminated');
  }

  private cleanup(): void {
    this.server?.close();
    this.socket?.destroy();
    if (this.dir) rmSync(this.dir, { recursive: true, force: true });
    this.dir = '';
  }

  dispose(): void {
    this.ended = true;
    if (this.child) stopTree(this.child, 'SIGKILL');
    this.cleanup();
  }
}
