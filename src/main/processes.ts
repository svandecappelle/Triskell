/** Serveurs de langage et adaptateurs de débogage : transport vers l'interface. */
import type { ChildProcess } from 'node:child_process';
import { rm } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { connect, type Socket } from 'node:net';
import { encodeMessage, MessageDecoder } from '../shared/framing';
import { WINDOWS } from './paths';
import { spawn, stopTree } from './spawn';
import { tr } from '../shared/i18n';

export interface ProcSpec {
  command: string;
  args: string[];
  cwd: string;
  env?: NodeJS.ProcessEnv;
  /** Delve annonce une adresse TCP au lieu de parler sur stdio. */
  tcp?: RegExp;
  /** Dossier effacé à la fin du programme. */
  temp?: string;
}
type Emit = (event: 'proc-message' | 'proc-log' | 'proc-exit', payload: any) => void;

/** Delve arrêté pendant qu'il compile laisse « go build » continuer, et écrire son résultat. */
async function clean(group: number, dir: string): Promise<void> {
  try {
    if (!WINDOWS) process.kill(-group, 'SIGTERM');
  } catch {
    // Plus personne : le cas normal.
  }
  await rm(dir, { recursive: true, force: true }).catch(() => {});
  await delay(500);
  await rm(dir, { recursive: true, force: true }).catch(() => {});
}

export class Processes {
  private next = 0;
  private live = new Map<number, { label?: string; child?: ChildProcess; write: (b: Buffer) => void; socket?: Socket }>();

  constructor(private readonly emit: Emit) {}

  /** `label` : nom montré dans la charge. */
  async start(spec: ProcSpec, label = tr`Débogueur`): Promise<number> {
    const id = ++this.next;
    const child = spawn(spec.command, spec.args, { cwd: spec.cwd, env: { ...process.env, ...spec.env }, stdio: 'pipe', detached: !!spec.temp });
    const decoder = new MessageDecoder((msg) => this.emit('proc-message', { id, msg }));
    const log = (d: Buffer | string) => this.emit('proc-log', { id, text: d.toString() });
    child.stdin!.on('error', () => {});
    child.stderr!.on('data', log);
    child.on('exit', (code) => {
      const entry = this.live.get(id);
      this.live.delete(id);
      entry?.socket?.destroy();
      if (spec.temp) void clean(child.pid!, spec.temp);
      this.emit('proc-exit', { id, code });
    });
    await new Promise<void>((resolve, reject) => {
      child.once('spawn', resolve);
      child.once('error', reject);
    });
    if (!spec.tcp) {
      child.stdout!.on('data', (d: Buffer) => decoder.push(d));
      this.live.set(id, { label, child, write: (b) => child.stdin!.write(b) });
      return id;
    }
    const socket = await this.connectTo(child, spec.tcp, log);
    socket.on('data', (d: Buffer) => decoder.push(d));
    socket.on('error', () => {});
    this.live.set(id, { label, child, socket, write: (b) => socket.write(b) });
    return id;
  }

  /** Débogueur déjà lancé, par exemple dans un conteneur, qui écoute sur cette machine. */
  async attach(port: number): Promise<number> {
    const id = ++this.next;
    const decoder = new MessageDecoder((msg) => this.emit('proc-message', { id, msg }));
    const socket = await new Promise<Socket>((resolve, reject) => {
      const s = connect(port, '127.0.0.1', () => resolve(s));
      s.once('error', reject);
    });
    socket.on('error', () => {});
    socket.on('data', (d: Buffer) => decoder.push(d));
    socket.on('close', () => {
      this.live.delete(id);
      this.emit('proc-exit', { id, code: null });
    });
    this.live.set(id, { socket, write: (b) => socket.write(b) });
    return id;
  }

  private connectTo(child: ChildProcess, pattern: RegExp, log: (d: Buffer) => void): Promise<Socket> {
    return new Promise((resolve, reject) => {
      let text = '';
      const timer = setTimeout(() => fail(tr`Le débogueur ne répond pas`), 15_000);
      const fail = (m: string) => {
        clearTimeout(timer);
        stopTree(child);
        reject(new Error(m));
      };
      child.once('exit', () => fail(text.trim() || tr`Le débogueur s’est arrêté`));
      let found = false;
      child.stdout!.on('data', (d: Buffer) => {
        if (found) return log(d);
        text += d;
        const m = pattern.exec(text);
        if (!m) return;
        found = true;
        clearTimeout(timer);
        const socket = connect(Number(m[2]), m[1]);
        socket.once('connect', () => resolve(socket));
        socket.once('error', (e) => fail(e.message));
      });
    });
  }

  /** Programmes en cours. */
  list(): { pid: number; label: string }[] {
    return [...this.live.values()].flatMap(({ child, label }) => (child?.pid ? [{ pid: child.pid, label: label! }] : []));
  }

  send(id: number, msg: unknown): void {
    this.live.get(id)?.write(encodeMessage(msg));
  }

  stop(id: number): void {
    const entry = this.live.get(id);
    if (!entry) return;
    const { child, socket } = entry;
    if (!child) return void socket?.destroy();
    // Windows n'a pas de demande d'arrêt : un serveur de langage finit quand son entrée se ferme, et efface alors ses fichiers temporaires.
    if (WINDOWS && !socket) child.stdin!.end();
    else stopTree(child);
    const timer = setTimeout(() => stopTree(child, 'SIGKILL'), WINDOWS ? 1500 : 3000);
    child.once('exit', () => clearTimeout(timer));
  }

  stopAll(): void {
    for (const id of [...this.live.keys()]) this.stop(id);
  }
}
