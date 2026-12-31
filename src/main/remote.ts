/**
 * Connexion à un serveur par le programme ssh du poste : ~/.ssh/config, agent de clés et rebonds fonctionnent comme dans un terminal.
 * Une connexion principale porte l'agent et les terminaux ; l'authentification n'a lieu qu'une fois.
 * Le ssh de Windows ne sait pas partager une connexion : l'agent, chaque terminal et chaque port redirigé y ont la leur, et les réponses déjà données resservent.
 */
import type { ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createReadStream, existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { connect, createServer, type Server } from 'node:net';
import { Transform, type Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { AGENT_READY } from '../shared/agent';
import { encodeLine, jsonLines } from '../shared/json-lines';
import { configHosts, forwardTarget, sshTarget } from '../shared/remote';
import type { Forward } from '../shared/types';
import { exec, lines } from './exec';
import { homedir, isAbsolute, join, matchesGlob, slash, tmpdir, WINDOWS } from './paths';
import { spawn } from './spawn';
import { resourcesDir } from './servers';
import { locale, tr } from '../shared/i18n';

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
const PATIENT = ['-o', 'ConnectTimeout=20', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3'];
/** Un ~/.ssh/config qui demande le partage ferait échouer le ssh de Windows. */
const SEPARATE = [...PATIENT, '-o', 'ControlMaster=no', '-o', 'ControlPath=none'];
/** Connexion partagée (ControlMaster). La variable permet d'essayer ailleurs le mode de Windows. */
const shared = () => !WINDOWS && !process.env.TRISKELL_SSH_SEPARATE;

const unpacked = (...p: string[]) => join(__dirname, ...p).replace(/app\.asar(?=\/)/, 'app.asar.unpacked');

/** Le shell de connexion peut être fish ou csh : le script lui arrive sans caractère à interpréter. */
const wrap = (script: string) => `/bin/sh -c 'eval "$(printf %s ${Buffer.from(script).toString('base64')} | base64 -d)"'`;
const DIR = 'umask 077; d="${XDG_CACHE_HOME:-$HOME/.cache}/triskell"; ';

/** Ce que le serveur a déjà : son système, l'agent, un Node.js. */
const probe = (bundle: Bundle) => `mkdir -p "$d" || exit 1
printf '\\n@@os %s\\n' "$(uname -sm)"
[ -f "$d/agent-${bundle.agent}/dist/agent.js" ] && echo '@@agent'
for n in "$(command -v node 2>/dev/null)" "$d/node-${bundle.node}"; do
  if [ -x "$n" ] && "$n" -e 'process.exit(parseInt(process.versions.node) >= ${MIN_NODE} ? 0 : 1)' >/dev/null 2>&1; then printf '@@node %s\\n' "$n"; break; fi
done`;
function readProbe(text: string, bundle: Bundle): { node?: string; agent: boolean } {
  const system = /^@@os (.*)$/m.exec(text)?.[1];
  if (!system) throw new Error(tr`Réponse inattendue du serveur : ${text.trim().slice(-300) || tr`aucune`}`);
  const node = /^@@node (.*)$/m.exec(text)?.[1];
  if (!node && (!bundle.node || system !== bundle.platform)) {
    throw new Error(tr`Node.js ${MIN_NODE} ou plus récent est nécessaire sur ce serveur (${system})${bundle.node ? tr` : Triskell ne fournit que celui de ${bundle.platform}` : ''}`);
  }
  return { node, agent: /^@@agent$/m.test(text) };
}
/** Installation à partir de ce que lit `source` ; rien n'est gardé d'un envoi coupé. */
const installNode = (bundle: Bundle, source = '') => [
  't=$(mktemp "$d/tmp.XXXXXX")', `trap 'rm -f "$t"' EXIT`, `${source}gzip -dc > "$t"`, 'chmod 700 "$t"', '"$t" -v >/dev/null',
  `mv "$t" "$d/node-${bundle.node}"`, `printf '\\n@@node %s\\n' "$d/node-${bundle.node}"`,
].join(' && ');
const installAgent = (bundle: Bundle, source = '') => [
  't=$(mktemp -d "$d/tmp.XXXXXX")', `trap 'rm -rf "$t"' EXIT`, `${source}tar -xzf - -C "$t"`, `{ [ -e "$d/agent-${bundle.agent}" ] || mv "$t" "$d/agent-${bundle.agent}"; }`,
].join(' && ');
const noNode = (e: Error) => new Error(tr`Node.js ne s’installe pas sur ce serveur. Installez-y Node.js ${MIN_NODE} ou plus récent.\n${e.message}`);
/** Efface les anciennes versions, puis laisse la place à l'agent. `node` : son chemin, déjà protégé pour le shell. */
const launch = (bundle: Bundle, node: string) => `touch "$d/agent-${bundle.agent}"
[ ! -e "$d/node-${bundle.node}" ] || touch "$d/node-${bundle.node}"
find "$d" -maxdepth 1 -name 'tmp.*' -mtime +1 -exec rm -rf {} + 2>/dev/null
if p=$(ps -ww -eo args 2>/dev/null); then
  find "$d" -maxdepth 1 \\( -name 'agent-*' -o -name 'node-*' \\) -mtime +0 2>/dev/null | while IFS= read -r f; do
    case "$p" in *"/\${f##*/}"[/\\ ]*) ;; *) rm -rf "$f" ;; esac
  done
fi
export TRISKELL_LANG=${locale()}
exec ${node} "$d/agent-${bundle.agent}/dist/agent.js"`;

export class RemoteHost {
  onEvent: (event: string, payload: any) => void = () => {};
  onLost: (reason: string) => void = () => {};
  alive = true;
  private agent!: ChildProcess;
  private next = 0;
  private waiting = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  private ping?: NodeJS.Timeout;
  private errors = '';

  private constructor(readonly host: string, private readonly target: string[], private readonly dir: string, private readonly questions: Questions, private readonly master?: ChildProcess) {}

  static async connect(host: string, ui: ConnectUi, signal: AbortSignal): Promise<RemoteHost> {
    const target = sshTarget(host);
    const dir = privateDir();
    const cancel = new AbortController();
    const stop = AbortSignal.any([signal, cancel.signal]);
    const questions = new Questions(WINDOWS ? `\\\\.\\pipe\\triskell-${randomUUID()}` : join(dir, 'ask'), ui, () => cancel.abort());
    let remote: RemoteHost | undefined;
    let master: ChildProcess | undefined;
    try {
      ui.progress(tr`Connexion à ${host}…`);
      if (!shared()) {
        remote = new RemoteHost(host, target, dir, questions);
        await remote.startSeparate(ui, stop);
        return remote;
      }
      master = spawn('ssh', [
        '-M', '-S', join(dir, 'c'), ...COMMON,
        '-o', 'ControlPersist=no', ...PATIENT,
        // « cat » s'arrête avec l'IDE, même tué brutalement : la connexion ne lui survit pas.
        ...target, wrap('exec cat >/dev/null'),
      ], {
        // Sans terminal de contrôle, ssh pose toutes ses questions par SSH_ASKPASS.
        detached: true,
        stdio: ['pipe', 'ignore', 'pipe'],
        env: { ...process.env, ...questions.env() },
      });
      await opened(master, join(dir, 'c'), stop);
      questions.close();
      remote = new RemoteHost(host, target, dir, questions, master);
      await remote.start(ui, stop);
      return remote;
    } catch (e) {
      questions.close();
      if (remote) remote.close();
      else {
        master?.kill();
        rmSync(dir, { recursive: true, force: true });
      }
      if (stop.aborted) throw new Error(tr`Connexion annulée`);
      throw e;
    }
  }

  // ---- mise en place ----
  private async start(ui: ConnectUi, signal: AbortSignal): Promise<void> {
    ui.progress(tr`Vérification du serveur…`);
    const bundle = readBundle();
    let { node, agent } = readProbe(await this.run(`${DIR}\n${probe(bundle)}\nexit 0`, signal), bundle);
    if (!node) {
      const out = await this.upload('node.gz', tr`Envoi de Node.js`, `${DIR}${installNode(bundle)}`, ui, signal).catch((e) => {
        throw noNode(e);
      });
      node = /^@@node (.*)$/m.exec(out)![1];
    }
    if (!agent) await this.upload('agent.tgz', tr`Envoi de Triskell`, `${DIR}${installAgent(bundle)}`, ui, signal);
    ui.progress(tr`Démarrage…`);
    // Les versions inutilisées depuis un jour, sauf celles d'une autre fenêtre encore ouverte, et les envois interrompus sont effacés.
    this.agent = this.ssh(`${DIR}\n${launch(bundle, `'${node.replace(/'/g, `'\\''`)}'`)}`, 'pipe');
    await this.listen(signal);
    this.ping = setInterval(() => void this.call('ping').catch(() => {}), PING);
  }

  /** Tout passe par une seule connexion, celle de l'agent : le serveur lit les ordres un à un, chacun suivi de ses octets. */
  private async startSeparate(ui: ConnectUi, signal: AbortSignal): Promise<void> {
    const bundle = readBundle();
    this.agent = this.ssh(`${DIR}
${probe(bundle)}
echo '@@pret'
while IFS=' ' read -r order size; do
  case "$order" in
    node) (${installNode(bundle, 'head -c "$size" | ')}) && n="$d/node-${bundle.node}" || exit 1 ;;
    agent) (${installAgent(bundle, 'head -c "$size" | ')}) || exit 1 ;;
    start) ${launch(bundle, '"$n"')} ;;
  esac
  echo '@@pret'
done`, 'pipe');
    const { stdout, stderr, stdin } = this.agent;
    stdout!.setEncoding('utf8');
    stderr!.setEncoding('utf8');
    stdin!.on('error', () => {});
    /** Réponse à un ordre : tout ce qui précède « @@pret ». */
    const answer = () => new Promise<string>((resolve, reject) => {
      let out = '';
      let err = '';
      const onOut = (d: string) => {
        out += d;
        if (/^@@pret$/m.test(out)) finish();
      };
      const onErr = (d: string) => (err = (err + d).slice(-4000));
      const onClose = () => finish(new Error(lastLines(err) || tr`La connexion SSH a échoué`));
      const onError = (e: NodeJS.ErrnoException) => finish(e.code === 'ENOENT' ? new Error(NO_SSH) : e);
      const onAbort = () => finish(new Error(tr`Connexion annulée`));
      const finish = (error?: Error) => {
        stdout!.off('data', onOut);
        stderr!.off('data', onErr);
        this.agent.off('close', onClose).off('error', onError);
        signal.removeEventListener('abort', onAbort);
        if (error) reject(error);
        else resolve(out);
      };
      stdout!.on('data', onOut);
      stderr!.on('data', onErr);
      this.agent.on('close', onClose).on('error', onError);
      signal.addEventListener('abort', onAbort);
      if (signal.aborted) onAbort();
    });
    const send = async (order: string, file: string, label: string) => {
      const done = answer();
      done.catch(() => {});
      stdin!.write(`${order} ${statSync(unpacked('remote', file)).size}\n`);
      // Un envoi coupé fait échouer le script distant, dont le message est plus utile.
      await feed(file, label, ui, stdin!, false).catch(() => {});
      await done;
    };
    const { node, agent } = readProbe(await answer(), bundle);
    this.questions.settled();
    if (!node) await send('node', 'node.gz', tr`Envoi de Node.js`).catch((e) => {
      throw signal.aborted ? e : noNode(e);
    });
    if (!agent) await send('agent', 'agent.tgz', tr`Envoi de Triskell`);
    ui.progress(tr`Démarrage…`);
    const listening = this.listen(signal);
    stdin!.write('start\n');
    await listening;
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
      const abort = () => reject(new Error(tr`Connexion annulée`));
      signal.addEventListener('abort', abort);
      const lost = () => {
        reject(new Error(tr`L’agent n’a pas démarré sur le serveur : ${this.errors.trim() || tr`aucun message`}`));
        this.lost();
      };
      this.agent.on('error', lost).on('close', lost);
      this.master?.on('exit', lost);
    });
  }

  /** `BatchMode` : si la connexion principale tombe, ne pas en ouvrir une autre qui redemanderait un mot de passe. */
  private ssh(script: string, stdin: 'pipe' | 'ignore', more = ['-o', 'ClearAllForwardings=yes']): ChildProcess {
    if (!shared()) return spawn('ssh', [...COMMON, ...SEPARATE, ...more, ...this.target, wrap(script)], { stdio: [stdin, 'pipe', 'pipe'], detached: true, env: { ...process.env, ...this.askEnv() } });
    return spawn('ssh', ['-S', join(this.dir, 'c'), ...COMMON, '-o', 'ControlMaster=no', '-o', 'BatchMode=yes', '-o', 'ClearAllForwardings=yes', '-o', 'LogLevel=ERROR', ...this.target, wrap(script)], { stdio: [stdin, 'pipe', 'pipe'], detached: true });
  }

  /** Variables qui font poser à Triskell les questions de ssh ; rien quand la connexion principale est déjà ouverte. */
  askEnv = (): Record<string, string> => (shared() ? {} : this.questions.env());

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
        if (signal.aborted) reject(new Error(tr`Connexion annulée`));
        else if (code) reject(new Error(lastLines(err) || tr`Le serveur a répondu par une erreur (code ${code})`));
        else resolve(out);
      });
      // Un envoi coupé fait échouer le script distant, dont le message est plus utile.
      feed?.(child).catch(() => {});
    });
  }

  private upload(file: string, label: string, script: string, ui: ConnectUi, signal: AbortSignal): Promise<string> {
    return this.run(script, signal, (child) => feed(file, label, ui, child.stdin!, true));
  }

  // ---- usage ----
  call(method: string, ...args: unknown[]): Promise<any> {
    if (!this.alive) return Promise.reject(new Error(tr`Connexion à ${this.host} perdue`));
    const id = ++this.next;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.agent.stdin!.write(encodeLine({ id, method, args }));
    });
  }

  /** Arguments de ssh pour un terminal qui lance ce script. */
  terminalArgs(script: string): string[] {
    // « -e none » : sinon « ~. » en début de ligne couperait la session.
    return [...(shared() ? ['-S', join(this.dir, 'c'), '-o', 'ControlMaster=no'] : SEPARATE), '-tt', '-e', 'none', '-o', 'RemoteCommand=none', '-o', 'ClearAllForwardings=yes', '-o', 'LogLevel=ERROR', ...this.target, wrap(`exec /bin/sh '${script.replace(/'/g, `'\\''`)}'`)];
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
      const spec = `127.0.0.1:${local}:${host}:${port}`;
      await (shared() ? this.control('forward', spec) : this.tunnel(target, local, spec));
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
    if (shared()) await this.control('cancel', `127.0.0.1:${found.local}:${host}:${port}`);
    this.tunnels.get(target)?.kill();
    this.tunnels.delete(target);
    this.forwards = this.forwards.filter((f) => f !== found);
    this.opening.delete(target);
  }

  /** Ordre à la connexion principale. « -F none » : sinon les redirections de ~/.ssh/config seraient demandées ou annulées avec. */
  private control(order: 'forward' | 'cancel', spec: string): Promise<void> {
    if (!this.alive) return Promise.reject(new Error(tr`Connexion à ${this.host} perdue`));
    return exec('ssh', ['-F', 'none', '-S', join(this.dir, 'c'), '-O', order, '-L', spec, ...this.target], { signal: AbortSignal.timeout(15_000) }).then((r) => {
      if (r.code) throw new Error(tr`La redirection de port a échoué : ${lastLines(r.stderr) || tr`code ${r.code}`}`);
    });
  }

  private readonly tunnels = new Map<string, ChildProcess>();
  /** Connexion réservée à un port. « cat » s'arrête avec l'IDE, et elle avec lui. */
  private async tunnel(target: string, local: number, spec: string): Promise<void> {
    if (!this.alive) throw new Error(tr`Connexion à ${this.host} perdue`);
    const child = this.ssh("echo '@@pret'; exec cat >/dev/null", 'pipe', ['-L', spec]);
    this.tunnels.set(target, child);
    let err = '';
    child.stdin!.on('error', () => {});
    child.stderr!.setEncoding('utf8').on('data', (d) => (err = (err + d).slice(-4000)));
    const fail = () => {
      child.kill();
      this.tunnels.delete(target);
      return new Error(tr`La redirection de port a échoué : ${lastLines(err) || tr`ssh s’est arrêté`}`);
    };
    let out = '';
    await new Promise<void>((resolve, reject) => {
      child.stdout!.setEncoding('utf8').on('data', (d) => /^@@pret$/m.test((out += d)) && resolve());
      child.on('error', reject).on('close', () => {
        reject(fail());
        // Tombée plus tard : à rouvrir à la prochaine demande.
        this.forwards = this.forwards.filter((f) => f.target !== target);
        this.opening.delete(target);
      });
    });
    // ssh ouvre la session même s'il n'a pas pu prendre le port.
    if ((await freePort(local)) !== undefined) throw fail();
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
    for (const w of this.waiting.values()) w.reject(new Error(tr`Connexion à ${this.host} perdue`));
    this.waiting.clear();
    // L'agent voit son entrée se fermer et arrête ce qu'il a lancé.
    this.agent?.stdin?.end();
    (this.master ?? this.agent)?.kill();
    for (const t of this.tunnels.values()) t.kill();
    this.questions.close();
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

const NO_SSH = WINDOWS
  ? tr`Le programme ssh est introuvable : ajoutez « Client OpenSSH » dans Paramètres > Système > Fonctionnalités facultatives`
  : tr`Le programme ssh est introuvable : installez le paquet openssh-client`;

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
    const abort = () => finish(new Error(tr`Connexion annulée`));
    signal.addEventListener('abort', abort);
    if (signal.aborted) abort();
    master.stdin!.on('error', () => {});
    master.stderr!.setEncoding('utf8').on('data', (d) => (errors = (errors + d).slice(-4000)));
    master.on('error', (e: NodeJS.ErrnoException) => finish(e.code === 'ENOENT' ? new Error(NO_SSH) : e));
    master.on('close', () => finish(new Error(lastLines(errors) || tr`La connexion SSH a échoué`)));
  });
}

/** Questions de ssh (mot de passe, empreinte…), reçues par une prise locale privée ; l'IDE les pose. */
class Questions {
  private readonly server: Server;
  /** Réponses acceptées, gardées en mémoire le temps de la connexion : avec le ssh de Windows, chaque terminal les redemande. */
  private readonly known = new Map<string, string>();
  private readonly given = new Map<string, string>();
  /** Questions déjà posées par chaque ssh : posée deux fois, la réponse était mauvaise. */
  private readonly asked = new Set<string>();

  constructor(private readonly path: string, ui: ConnectUi, cancel: () => void) {
    this.server = createServer((socket) => {
      socket.on('error', () => {});
      socket.setEncoding('utf8').on('data', lines(async (text) => {
        const { question, notice, turn } = JSON.parse(text) as { question: string; notice: boolean; turn: string };
        if (notice) return ui.progress(question.trim());
        const first = !this.asked.has(`${turn} ${question}`);
        this.asked.add(`${turn} ${question}`);
        const known = first ? this.known.get(question) : undefined;
        const answer = known ?? (await ui.ask(question.trim()));
        // Un code à usage unique ne resservira pas.
        if (answer !== null && !/\b(?:code|otp|token|one-time|passcode)\b/i.test(question)) this.given.set(question, answer);
        socket.end(JSON.stringify(answer));
        if (answer === null) cancel();
      }));
    });
    this.server.on('error', () => {});
    this.server.listen(path);
  }

  /** La connexion est ouverte : les réponses données étaient les bonnes. */
  settled(): void {
    for (const [q, a] of this.given) this.known.set(q, a);
  }

  env(): Record<string, string> {
    const common = { DISPLAY: process.env.DISPLAY || ':0', SSH_ASKPASS_REQUIRE: 'force', TRISKELL_ASKPASS_SOCKET: this.path, TRISKELL_ASKPASS_TURN: randomUUID() };
    if (shared()) return { ...common, SSH_ASKPASS: join(resourcesDir(), 'ssh', 'askpass.sh'), TRISKELL_ASKPASS_NODE: process.execPath, TRISKELL_ASKPASS_SCRIPT: join(__dirname, 'askpass.js') };
    // ssh ne lance qu'un exécutable, sans argument, et Windows couperait à la première ligne une question passée à un .bat :
    // Triskell est lancé comme un Node.js ordinaire, et le script chargé par NODE_OPTIONS lit la question.
    return { ...common, SSH_ASKPASS: process.execPath, ELECTRON_RUN_AS_NODE: '1', NODE_OPTIONS: `--require "${slash(join(__dirname, 'askpass.js'))}"`, TRISKELL_ASKPASS_LOADED: '1' };
  }

  close(): void {
    this.server.close();
    this.known.clear();
    this.given.clear();
  }
}

function readBundle(): Bundle {
  return JSON.parse(readFileSync(unpacked('remote', 'manifest.json'), 'utf8'));
}

/** Envoie un fichier en annonçant sa progression. */
function feed(file: string, label: string, ui: ConnectUi, to: Writable, end: boolean): Promise<void> {
  const path = unpacked('remote', file);
  const total = statSync(path).size;
  let sent = 0;
  let shown = -1;
  const count = new Transform({
    transform(chunk: Buffer, _enc, done) {
      sent += chunk.length;
      const percent = Math.floor((sent / total) * 100);
      if (percent !== shown) ui.progress(tr`${label} (première connexion seulement) : ${(shown = percent)} % de ${Math.ceil(total / 1e6)} Mo`);
      done(null, chunk);
    },
  });
  return pipeline(createReadStream(path), count, to, { end });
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
      const full = pattern.startsWith('~/') ? join(homedir(), pattern.slice(2)) : isAbsolute(pattern) ? slash(pattern) : join(base, pattern);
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
