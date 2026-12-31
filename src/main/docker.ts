/** Conteneurs Docker ou Podman de la machine du dossier : état, actions, journaux et terminal. */
import { quote, splitArgs } from '../shared/text';
import type { Container, ContainerAction, ContainerPort, Task } from '../shared/types';
import { exec, type ExecResult } from './exec';
import { basename, slash, WINDOWS } from './paths';
import { which } from './which';
import { tr } from '../shared/i18n';

const COMPOSE_DIR = 'com.docker.compose.project.working_dir';
/**
 * Seuls ces champs sortent du moteur : l'environnement d'un conteneur contient souvent des mots de passe.
 * L'état et les réseaux sont pris entiers : selon sa version, Podman ne nomme pas la santé comme Docker, et refuserait tout le modèle.
 */
const FIELDS = `{"id":{{json .ID}},"name":{{json .Name}},"image":{{json .Config.Image}},"state":{{json .State}},"dir":{{json (index .Config.Labels "${COMPOSE_DIR}")}},"ports":{{json .NetworkSettings.Ports}},"networks":{{json .NetworkSettings.Networks}}}`;
/** Un moteur bloqué ne doit pas figer la vue. */
const PATIENCE = 15_000;
const TAIL = 1000;

/** Programme qui gère les conteneurs, et son nom pour les messages. */
export interface Engine {
  argv: string[];
  name: 'Docker' | 'Podman';
  /** Choisi par Triskell, faute de réglage. */
  auto: boolean;
}

/** Commande d'un réglage : un texte, ou la liste de ses mots. Elle est lancée sans shell. */
export function commandWords(value: unknown, key: string): string[] {
  const words = typeof value === 'string' ? splitArgs(value) : value;
  if (!Array.isArray(words) || !words.every((w) => typeof w === 'string')) throw new Error(tr`Réglages : « ${key} » doit être une commande, ou la liste de ses mots`);
  return words;
}

/** `setting` : réglage « containers ». Vide : Docker, ou Podman s'il est seul installé. */
export function engine(setting: unknown): Engine {
  const words = commandWords(setting, 'containers');
  const argv = words.length ? words : [!which('docker') && which('podman') ? 'podman' : 'docker'];
  return { argv, name: argv.some((w) => /podman/i.test(basename(slash(w)))) ? 'Podman' : 'Docker', auto: !words.length };
}

export async function docker({ argv: [program, ...first], auto }: Engine, args: string[], signal?: AbortSignal, onStdout?: (text: string) => void): Promise<ExecResult> {
  try {
    return await exec(program, [...first, ...args], { signal, onStdout });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') throw new Error(auto ? tr`Ni Docker ni Podman ne sont installés sur cette machine` : tr`« ${program} », demandé par le réglage « containers », est introuvable sur cette machine`);
    throw e;
  }
}

/** Dit si un nom de conteneur contient celui d'un des dossiers, en mots entiers. */
export function namedAfter(...roots: string[]): (name: string) => boolean {
  const words = (text: string) => `-${text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-')}-`;
  const folders = roots.map((root) => words(basename(root)));
  return (name) => folders.some((f) => words(name).includes(f));
}

function explain({ name }: Engine, { stderr }: ExecResult): string {
  const text = stderr.trim();
  if (name === 'Docker' && /permission denied/i.test(text)) return tr`Votre compte n’a pas accès à Docker sur cette machine : il doit faire partie du groupe « docker ».\n${text}`;
  return text || tr`${name} ne répond pas`;
}

interface Health {
  Status?: string;
}
interface Inspected {
  id: string;
  name: string;
  image: string;
  /** Podman 3 dit « Healthcheck ». */
  state: { Status: string; ExitCode: number; StartedAt: string; Health?: Health | null; Healthcheck?: Health | null };
  dir: string;
  ports: Record<string, { HostIp: string; HostPort: string }[] | null> | null;
  networks: Record<string, { IPAddress?: string } | null> | null;
}

/** Ports TCP joignables depuis la machine : par leur port publié, sinon par l'adresse du conteneur. */
function reachable({ ports, networks }: Inspected): ContainerPort[] {
  const ip = Object.values(networks ?? {}).find((n) => n?.IPAddress)?.IPAddress;
  return Object.entries(ports ?? {}).flatMap(([name, bindings]): ContainerPort[] => {
    const [port, protocol] = name.split('/');
    if (protocol !== 'tcp') return [];
    const published = bindings?.find((b) => b.HostPort && !b.HostIp.includes(':')) ?? bindings?.find((b) => b.HostPort);
    if (published) {
      const { HostIp: host, HostPort } = published;
      return [{ port: Number(port), published: true, target: /^(|0\.0\.0\.0|127\.0\.0\.1|::1?)$/.test(host) ? HostPort : `${host.includes(':') ? `[${host}]` : host}:${HostPort}` }];
    }
    return ip ? [{ port: Number(port), published: false, target: `${ip}:${port}` }] : [];
  }).sort((a, b) => a.port - b.port);
}

/** Détail des conteneurs ; `running` : seulement ceux qui tournent. */
export async function inspect(engine: Engine, running = false): Promise<Inspected[]> {
  const signal = AbortSignal.timeout(PATIENCE);
  const list = await docker(engine, ['ps', running ? '-q' : '-aq', '--no-trunc'], signal);
  if (list.code) throw new Error(explain(engine, list));
  const ids = list.stdout.split('\n').filter((l) => l);
  if (!ids.length) return [];
  const details = await docker(engine, ['container', 'inspect', '--format', FIELDS, ...ids], signal);
  // Un conteneur effacé entre les deux commandes manque, les autres sont là.
  if (details.code && !/no such/i.test(details.stderr)) throw new Error(explain(engine, details));
  return details.stdout.split('\n').filter((l) => l).map((l) => JSON.parse(l) as Inspected).map((c) => ({ ...c, name: c.name.replace(/^\//, '') }));
}

/** Ceux du dossier d'abord, puis ceux qui tournent. */
export async function containers(engine: Engine, ...roots: string[]): Promise<Container[]> {
  const named = namedAfter(...roots);
  return (await inspect(engine)).map((c): Container => ({
    id: c.id, name: c.name, image: c.image, status: c.state.Status, code: c.state.ExitCode, health: (c.state.Health ?? c.state.Healthcheck)?.Status ?? '', started: c.state.StartedAt,
    own: c.dir ? roots.some((root) => slash(c.dir) === root || slash(c.dir).startsWith(`${root}/`)) : named(c.name),
    ports: reachable(c),
  })).sort((a, b) => Number(b.own) - Number(a.own) || Number(b.status === 'running') - Number(a.status === 'running') || a.name.localeCompare(b.name));
}

/** Un identifiant ne peut pas être pris pour une option, ni par le shell. */
function checked(id: string): string {
  if (!/^[a-f\d]{12,64}$/.test(id)) throw new Error(tr`Conteneur invalide : ${id}`);
  return id;
}

export async function containerDo(engine: Engine, id: string, action: ContainerAction): Promise<void> {
  if (!['start', 'stop', 'restart', 'unpause'].includes(action)) throw new Error(tr`Action inconnue : ${action}`);
  const r = await docker(engine, [action, checked(id)]);
  if (r.code) throw new Error(explain(engine, r));
}

/** Le programme remplace le shell de la tâche : il reçoit lui-même Ctrl+C. */
export const programTask = (task: Pick<Task, 'name' | 'cwd' | 'container'>, argv: string[]): Task =>
  ({ ...task, command: `exec ${argv.map(quote).join(' ')}`, source: 'settings', ...(WINDOWS && { argv }) });

/** Suit les journaux. `since` : date de départ, pour reprendre après un redémarrage sans répéter les précédents. */
export function containerLogs(engine: Engine, root: string, id: string, times: boolean, since?: string): Task {
  if (since && !/^[\d:.TZ+-]+$/.test(since)) throw new Error(tr`Date invalide : ${since}`);
  return programTask({ name: tr`Journaux`, cwd: root }, [...engine.argv, 'logs', '-f', ...(times ? ['-t'] : []), ...(since ? ['--since', since] : ['--tail', String(TAIL)]), checked(id)]);
}

export function containerShell(engine: Engine, root: string, id: string, name: string): Task {
  return programTask({ name, cwd: root, container: true }, [...engine.argv, 'exec', '-it', checked(id), 'sh', '-c', 'command -v bash >/dev/null && exec bash; exec sh']);
}
