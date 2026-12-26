/**
 * Connexion à un serveur par le programme ssh du poste : ~/.ssh/config, agent de clés et rebonds fonctionnent comme dans un terminal.
 * Une connexion principale porte l'agent et les terminaux ; l'authentification n'a lieu qu'une fois.
 */
import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { createReadStream, existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { connect, createServer, type Server } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { isAbsolute, join, matchesGlob } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { AGENT_READY } from '../shared/agent';
import { encodeLine, jsonLines } from '../shared/json-lines';
import { configHosts, forwardTarget, sshTarget } from '../shared/remote';
import type { Forward } from '../shared/types';
import { resourcesDir } from './servers';

export interface ConnectUi {
  progress(text: string): void;
  /** Question de ssh : mot de passe, phrase secrète, empreinte du serveur. `null` : abandon. */
  ask(question: string): Promise<string | null>;
}
interface Bundle {
  /** Empreinte de l'agent : une nouvelle version s'installe à côté de l'ancienne. */
  agent: string;
  node: string;
  /** Système du Node.js fourni, comme « uname -sm ». */
  platform: string;
}
const MIN_NODE = 22;
const PING = 60_000;
const COMMON = ['-T', '-o', 'RemoteCommand=none'];

const unpacked = (...p: string[]) => join(__dirname, ...p).replace(/app\.asar(?=\/)/, 'app.asar.unpacked');

/** Le shell de connexion peut être fish ou csh : le script lui arrive sans caractère à interpréter. */
const wrap = (script: string) => `/bin/sh -c 'eval "$(printf %s ${Buffer.from(script).toString('base64')} | base64 -d)"'`;
const DIR = 'umask 077; d="${XDG_CACHE_HOME:-$HOME/.cache}/triskell"; ';

export class RemoteHost {
  onEvent: (event: string, payload: any) => void = () => {};
  onLost: (reason: string) => void = () => {};
  alive = true;
  private agent!: ChildProcess;
  private next = 0;
  private waiting = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  private ping?: NodeJS.Timeout;
  private errors = '';

  private constructor(readonly host: string, private readonly target: string[], private readonly dir: string, private readonly master: ChildProcess) {}

  static async connect(host: string, ui: ConnectUi, signal: AbortSignal): Promise<RemoteHost> {
    const target = sshTarget(host);
    const dir = privateDir();
    const cancel = new AbortController();
    const stop = AbortSignal.any([signal, cancel.signal]);
    const questions = askServer(join(dir, 'ask'), ui, () => cancel.abort());
    let remote: RemoteHost | undefined;
    let master: ChildProcess | undefined;
    try {
      ui.progress(`Connexion à ${host}…`);
      master = spawn('ssh', [
        '-M', '-S', join(dir, 'c'), ...COMMON,
        '-o', 'ControlPersist=no', '-o', 'ConnectTimeout=20', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3',
        // « cat » s'arrête avec l'IDE, même tué brutalement : la connexion ne lui survit pas.
        ...target, wrap('exec cat >/dev/null'),
      ], {
        // Sans terminal de contrôle, ssh pose toutes ses questions par SSH_ASKPASS.
        detached: true,
        stdio: ['pipe', 'ignore', 'pipe'],
        env: {
          ...process.env,
          DISPLAY: process.env.DISPLAY || ':0',
          SSH_ASKPASS: join(resourcesDir(), 'ssh', 'askpass.sh'),
          SSH_ASKPASS_REQUIRE: 'force',
          TRISKELL_ASKPASS_NODE: process.execPath,
          TRISKELL_ASKPASS_SCRIPT: join(__dirname, 'askpass.js'),
          TRISKELL_ASKPASS_SOCKET: join(dir, 'ask'),
        },
      });
      await opened(master, join(dir, 'c'), stop);
      questions.close();
      remote = new RemoteHost(host, target, dir, master);
      await remote.start(ui, stop);
      return remote;
    } catch (e) {
      questions.close();
      if (remote) remote.close();
      else {
        master?.kill();
        rmSync(dir, { recursive: true, force: true });
      }
      if (stop.aborted) throw new Error('Connexion annulée');
      throw e;
    }
  }

  // ---- mise en place ----
  private async start(ui: ConnectUi, signal: AbortSignal): Promise<void> {
    ui.progress('Vérification du serveur…');
    const bundle: Bundle = JSON.parse(readFileSync(unpacked('remote', 'manifest.json'), 'utf8'));
    const probe = await this.run(`${DIR}
mkdir -p "$d" || exit 1
printf '\\n@@os %s\\n' "$(uname -sm)"
[ -f "$d/agent-${bundle.agent}/dist/agent.js" ] && echo '@@agent'
for n in "$(command -v node 2>/dev/null)" "$d/node-${bundle.node}"; do
  if [ -x "$n" ] && "$n" -e 'process.exit(parseInt(process.versions.node) >= ${MIN_NODE} ? 0 : 1)' >/dev/null 2>&1; then printf '@@node %s\\n' "$n"; break; fi
done
exit 0`, signal);
    const system = /^@@os (.*)$/m.exec(probe)?.[1];
    if (!system) throw new Error(`Réponse inattendue du serveur : ${probe.trim().slice(-300) || 'aucune'}`);
    let node = /^@@node (.*)$/m.exec(probe)?.[1];
    if (!node) {
      if (system !== bundle.platform) throw new Error(`Node.js ${MIN_NODE} ou plus récent est nécessaire sur ce serveur (${system}) : Triskell ne fournit que celui de ${bundle.platform}`);
      const out = await this.upload('node.gz', 'Envoi de Node.js', `${DIR}set -e
t=$(mktemp "$d/tmp.XXXXXX"); trap 'rm -f "$t"' EXIT
gzip -dc > "$t"; chmod 700 "$t"
"$t" -v >/dev/null
mv "$t" "$d/node-${bundle.node}"
printf '\\n@@node %s\\n' "$d/node-${bundle.node}"`, ui, signal).catch((e) => {
        throw new Error(`Node.js ne s’installe pas sur ce serveur. Installez-y Node.js ${MIN_NODE} ou plus récent.\n${e.message}`);
      });
      node = /^@@node (.*)$/m.exec(out)![1];
    }
    if (!/^@@agent$/m.test(probe)) {
      await this.upload('agent.tgz', 'Envoi de Triskell', `${DIR}set -e
t=$(mktemp -d "$d/tmp.XXXXXX"); trap 'rm -rf "$t"' EXIT
tar -xzf - -C "$t"
[ -e "$d/agent-${bundle.agent}" ] || mv "$t" "$d/agent-${bundle.agent}"`, ui, signal);
    }
    ui.progress('Démarrage…');
    // Les versions inutilisées depuis un jour, sauf celles d'une autre fenêtre encore ouverte, et les envois interrompus sont effacés.
    this.agent = this.ssh(`${DIR}
touch "$d/agent-${bundle.agent}"
[ ! -e "$d/node-${bundle.node}" ] || touch "$d/node-${bundle.node}"
find "$d" -maxdepth 1 -name 'tmp.*' -mtime +1 -exec rm -rf {} + 2>/dev/null
if p=$(ps -ww -eo args 2>/dev/null); then
  find "$d" -maxdepth 1 \\( -name 'agent-*' -o -name 'node-*' \\) -mtime +0 2>/dev/null | while IFS= read -r f; do
    case "$p" in *"/\${f##*/}"[/\\ ]*) ;; *) rm -rf "$f" ;; esac
  done
fi
exec '${node.replace(/'/g, `'\\''`)}' "$d/agent-${bundle.agent}/dist/agent.js"`, 'pipe');
    await this.listen(signal);
    this.ping = setInterval(() => void this.call('ping').catch(() => {}), PING);
  }

  private listen(signal: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      const { stdout, stdin, stderr } = this.agent;
      let before: string | undefined = '';
      const receive = jsonLines((msg) => {
        if (msg.event) return this.onEvent(msg.event, msg.payload);
        const call = this.waiting.get(msg.id);
        this.waiting.delete(msg.id);
        if (msg.error !== undefined) call?.reject(new Error(msg.error));
        else call?.resolve(msg.result);
      });
      stdout!.setEncoding('utf8').on('data', (d: string) => {
        if (before === undefined) return receive(d);
        before += d;
        const mark = `\n${AGENT_READY}\n`;
        const at = before.indexOf(mark);
        if (at < 0) return;
        const rest = before.slice(at + mark.length);
        before = undefined;
        signal.removeEventListener('abort', abort);
        resolve();
        receive(rest);
      });
      stderr!.setEncoding('utf8').on('data', (d: string) => (this.errors = (this.errors + d).slice(-4000)));
      stdin!.on('error', () => {});
      const abort = () => reject(new Error('Connexion annulée'));
      signal.addEventListener('abort', abort);
      const lost = () => {
        reject(new Error(`L’agent n’a pas démarré sur le serveur : ${this.errors.trim() || 'aucun message'}`));
        this.lost();
      };
      this.agent.on('error', lost).on('close', lost);
      this.master.on('exit', lost);
    });
  }

  /** `BatchMode` : si la connexion principale tombe, ne pas en ouvrir une autre qui redemanderait un mot de passe. */
  private ssh(script: string, stdin: 'pipe' | 'ignore'): ChildProcess {
    return spawn('ssh', ['-S', join(this.dir, 'c'), ...COMMON, '-o', 'ControlMaster=no', '-o', 'BatchMode=yes', '-o', 'ClearAllForwardings=yes', '-o', 'LogLevel=ERROR', ...this.target, wrap(script)], { stdio: [stdin, 'pipe', 'pipe'], detached: true });
  }

  private run(script: string, signal: AbortSignal, feed?: (child: ChildProcess) => Promise<void>): Promise<string> {
    return new Promise((resolve, reject) => {
      const child = this.ssh(script, feed ? 'pipe' : 'ignore');
      let out = '';
      let err = '';
      const abort = () => child.kill();
      signal.addEventListener('abort', abort);
      child.stdout!.setEncoding('utf8').on('data', (d) => (out += d));
      child.stderr!.setEncoding('utf8').on('data', (d) => (err += d));
      child.on('error', reject);
      child.on('close', (code) => {
        signal.removeEventListener('abort', abort);
        if (signal.aborted) reject(new Error('Connexion annulée'));
        else if (code) reject(new Error(lastLines(err) || `Le serveur a répondu par une erreur (code ${code})`));
        else resolve(out);
      });
      // Un envoi coupé fait échouer le script distant, dont le message est plus utile.
      feed?.(child).catch(() => {});
    });
  }

  private upload(file: string, label: string, script: string, ui: ConnectUi, signal: AbortSignal): Promise<string> {
    const path = unpacked('remote', file);
    const total = statSync(path).size;
    let sent = 0;
    let shown = -1;
    const count = new Transform({
      transform(chunk: Buffer, _enc, done) {
        sent += chunk.length;
        const percent = Math.floor((sent / total) * 100);
        if (percent !== shown) ui.progress(`${label} (première connexion seulement) : ${(shown = percent)} % de ${Math.ceil(total / 1e6)} Mo`);
        done(null, chunk);
      },
    });
    return this.run(script, signal, (child) => pipeline(createReadStream(path), count, child.stdin!));
  }

  // ---- usage ----
  call(method: string, ...args: unknown[]): Promise<any> {
    if (!this.alive) return Promise.reject(new Error(`Connexion à ${this.host} perdue`));
    const id = ++this.next;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.agent.stdin!.write(encodeLine({ id, method, args }));
    });
  }

  /** Arguments de ssh pour un terminal qui lance ce script. */
  terminalArgs(script: string): string[] {
    // « -e none » : sinon « ~. » en début de ligne couperait la session.
    return ['-S', join(this.dir, 'c'), '-tt', '-e', 'none', '-o', 'RemoteCommand=none', '-o', 'ControlMaster=no', '-o', 'ClearAllForwardings=yes', '-o', 'LogLevel=ERROR', ...this.target, wrap(`exec /bin/sh '${script.replace(/'/g, `'\\''`)}'`)];
  }

  // ---- redirection de ports ----
  private readonly opening = new Map<string, Promise<Forward>>();
  forwards: Forward[] = [];

  /** Le même numéro de port sur le poste s'il est libre, sinon un autre. */
  forward(text: string, wanted?: number): Promise<Forward> {
    const { target, host, port } = forwardTarget(text);
    const known = this.opening.get(target);
    if (known) return known;
    const open = async () => {
      const local = (await freePort(wanted ?? port)) ?? (await freePort(0))!;
      await this.control('forward', `127.0.0.1:${local}:${host}:${port}`);
      const forward = { target, local };
      this.forwards = [...this.forwards, forward];
      return forward;
    };
    const opening = open();
    this.opening.set(target, opening);
    opening.catch(() => this.opening.delete(target));
    return opening;
  }

  async unforward(target: string): Promise<void> {
    const found = this.forwards.find((f) => f.target === target);
    if (!found) return;
    const { host, port } = forwardTarget(target);
    await this.control('cancel', `127.0.0.1:${found.local}:${host}:${port}`);
    this.forwards = this.forwards.filter((f) => f !== found);
    this.opening.delete(target);
  }

  /** Ordre à la connexion principale. « -F none » : sinon les redirections de ~/.ssh/config seraient demandées ou annulées avec. */
  private control(order: 'forward' | 'cancel', spec: string): Promise<void> {
    if (!this.alive) return Promise.reject(new Error(`Connexion à ${this.host} perdue`));
    return new Promise((resolve, reject) => {
      execFile('ssh', ['-F', 'none', '-S', join(this.dir, 'c'), '-O', order, '-L', spec, ...this.target], { timeout: 15_000 }, (error, _out, err) => {
        if (error) reject(new Error(`La redirection de port a échoué : ${lastLines(err) || error.message}`));
        else resolve();
      });
    });
  }

  private lost(): void {
    if (!this.alive) return;
    this.close();
    this.onLost(lastLines(this.errors));
  }

  close(): void {
    if (!this.alive) return;
    this.alive = false;
    clearInterval(this.ping);
    for (const w of this.waiting.values()) w.reject(new Error(`Connexion à ${this.host} perdue`));
    this.waiting.clear();
    // L'agent voit son entrée se fermer et arrête ce qu'il a lancé.
    this.agent?.stdin?.end();
    this.master.kill();
    rmSync(this.dir, { recursive: true, force: true });
  }
}

/** Ce port s'il est libre sur le poste, en IPv4 comme en IPv6 : un navigateur essaie les deux pour « localhost ». */
async function freePort(wanted: number): Promise<number | undefined> {
  const listen = (host: string) => new Promise<number | string | undefined>((resolve) => {
    const server = createServer().on('error', (e: NodeJS.ErrnoException) => resolve(e.code));
    server.listen(wanted, host, () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });
  const port = await listen('127.0.0.1');
  if (typeof port !== 'number' || (wanted && (await listen('::1')) === 'EADDRINUSE')) return;
  return port;
}

/** ssh accepte toujours la connexion, puis la ferme si rien n'écoute sur le serveur. */
export function answers(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const done = (value: boolean) => {
      clearTimeout(timer);
      socket.destroy();
      resolve(value);
    };
    const timer = setTimeout(() => done(true), 800);
    const socket = connect(port, '127.0.0.1').on('data', () => done(true)).on('end', () => done(false)).on('error', () => done(false));
  });
}

const lastLines = (text: string) => text.trim().split(/\r?\n/).slice(-6).join('\n');

/** Dossier au chemin court : celui d'une prise locale est limité à 108 caractères. */
function privateDir(): string {
  for (const base of [process.env.XDG_RUNTIME_DIR, tmpdir()]) {
    try {
      if (base) return mkdtempSync(join(base, 'triskell-ssh-'));
    } catch {
      // Dossier absent ou protégé : essayer le suivant.
    }
  }
  return mkdtempSync('/tmp/triskell-ssh-');
}

/** La prise de contrôle n'apparaît qu'une fois l'utilisateur authentifié. */
function opened(master: ChildProcess, socket: string, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    let errors = '';
    const poll = setInterval(() => existsSync(socket) && finish(), 50);
    const finish = (error?: Error) => {
      clearInterval(poll);
      signal.removeEventListener('abort', abort);
      if (error) reject(error);
      else resolve();
    };
    const abort = () => finish(new Error('Connexion annulée'));
    signal.addEventListener('abort', abort);
    if (signal.aborted) abort();
    master.stdin!.on('error', () => {});
    master.stderr!.setEncoding('utf8').on('data', (d) => (errors = (errors + d).slice(-4000)));
    master.on('error', (e: NodeJS.ErrnoException) => finish(e.code === 'ENOENT' ? new Error('Le programme ssh est introuvable : installez le paquet openssh-client') : e));
    master.on('close', () => finish(new Error(lastLines(errors) || 'La connexion SSH a échoué')));
  });
}

function askServer(path: string, ui: ConnectUi, cancel: () => void): Server {
  const server = createServer({ allowHalfOpen: true }, (socket) => {
    let text = '';
    socket.on('error', () => {});
    socket.setEncoding('utf8').on('data', (d) => (text += d));
    socket.on('end', async () => {
      const { question, notice } = JSON.parse(text) as { question: string; notice: boolean };
      if (notice) return ui.progress(question.trim());
      const answer = await ui.ask(question.trim());
      socket.end(JSON.stringify(answer));
      if (answer === null) cancel();
    });
  });
  server.on('error', () => {});
  server.listen(path);
  return server;
}

/** Hôtes de ~/.ssh/config et des fichiers qu'il inclut. */
export async function knownHosts(): Promise<string[]> {
  const base = join(homedir(), '.ssh');
  const found = new Set<string>();
  const seen = new Set<string>();
  const read = async (path: string): Promise<void> => {
    if (seen.has(path) || seen.size > 100) return;
    seen.add(path);
    const text = await readFile(path, 'utf8').catch(() => '');
    const { hosts, includes } = configHosts(text);
    for (const h of hosts) if (isTarget(h)) found.add(h);
    for (const pattern of includes) {
      const full = pattern.startsWith('~/') ? join(homedir(), pattern.slice(2)) : isAbsolute(pattern) ? pattern : join(base, pattern);
      // Comme ssh, sans « ** » : les motifs ne portent en pratique que sur le nom du fichier.
      const dir = full.slice(0, full.lastIndexOf('/'));
      const names = /[*?[]/.test(full) ? (await readdir(dir).catch(() => [])).map((n) => join(dir, n)).filter((p) => matchesGlob(p, full)) : [full];
      for (const n of names.sort()) await read(n);
    }
  };
  await read(join(base, 'config'));
  return [...found];
}
function isTarget(host: string): boolean {
  try {
    return !!sshTarget(host);
  } catch {
    return false;
  }
}
