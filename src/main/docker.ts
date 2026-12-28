/** Conteneurs Docker de la machine du dossier : état, actions, journaux et terminal. */
import { quote } from '../shared/text';
import type { Container, ContainerAction, ContainerPort, Task } from '../shared/types';
import { exec, type ExecResult } from './exec';
import { basename, slash, WINDOWS } from './paths';

const COMPOSE_DIR = 'com.docker.compose.project.working_dir';
/** Seuls ces champs sortent de Docker : l'environnement d'un conteneur contient souvent des mots de passe. */
const FIELDS = `{"id":{{json .ID}},"name":{{json .Name}},"image":{{json .Config.Image}},"status":{{json .State.Status}},"code":{{json .State.ExitCode}},"started":{{json .State.StartedAt}},"health":{{if .State.Health}}{{json .State.Health.Status}}{{else}}""{{end}},"dir":{{json (index .Config.Labels "${COMPOSE_DIR}")}},"ports":{{json .NetworkSettings.Ports}},"ips":[{{range .NetworkSettings.Networks}}{{json .IPAddress}},{{end}}""]}`;
/** Un moteur bloqué ne doit pas figer la vue. */
const PATIENCE = 15_000;
const TAIL = 1000;

export async function docker(args: string[], signal?: AbortSignal, onStdout?: (text: string) => void): Promise<ExecResult> {
  try {
    return await exec('docker', args, { signal, onStdout });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') throw new Error('Docker est introuvable sur cette machine');
    throw e;
  }
}

/** Dit si un nom de conteneur contient celui d'un des dossiers, en mots entiers. */
export function namedAfter(...roots: string[]): (name: string) => boolean {
  const words = (text: string) => `-${text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-')}-`;
  const folders = roots.map((root) => words(basename(root)));
  return (name) => folders.some((f) => words(name).includes(f));
}

function explain({ stderr }: ExecResult): string {
  const text = stderr.trim();
  if (/permission denied/i.test(text)) return `Votre compte n’a pas accès à Docker sur cette machine : il doit faire partie du groupe « docker ».\n${text}`;
  return text || 'Docker ne répond pas';
}

interface Inspected {
  id: string;
  name: string;
  image: string;
  status: string;
  code: number;
  started: string;
  health: string;
  dir: string;
  ports: Record<string, { HostIp: string; HostPort: string }[] | null> | null;
  ips: string[];
}

/** Ports TCP joignables depuis la machine : par leur port publié, sinon par l'adresse du conteneur. */
function reachable({ ports, ips }: Inspected): ContainerPort[] {
  const ip = ips.find((a) => a);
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

/** Ceux du dossier d'abord, puis ceux qui tournent. */
export async function containers(...roots: string[]): Promise<Container[]> {
  const signal = AbortSignal.timeout(PATIENCE);
  const list = await docker(['ps', '-aq', '--no-trunc'], signal);
  if (list.code) throw new Error(explain(list));
  const ids = list.stdout.split('\n').filter((l) => l);
  if (!ids.length) return [];
  const details = await docker(['container', 'inspect', '--format', FIELDS, ...ids], signal);
  // Un conteneur effacé entre les deux commandes manque, les autres sont là.
  if (details.code && !/no such/i.test(details.stderr)) throw new Error(explain(details));
  const named = namedAfter(...roots);
  return details.stdout.split('\n').filter((l) => l).map((l) => JSON.parse(l) as Inspected).map((c): Container => {
    const name = c.name.replace(/^\//, '');
    return {
      id: c.id, name, image: c.image, status: c.status, code: c.code, health: c.health, started: c.started,
      own: c.dir ? roots.some((root) => slash(c.dir) === root || slash(c.dir).startsWith(`${root}/`)) : named(name),
      ports: reachable(c),
    };
  }).sort((a, b) => Number(b.own) - Number(a.own) || Number(b.status === 'running') - Number(a.status === 'running') || a.name.localeCompare(b.name));
}

/** Un identifiant ne peut pas être pris pour une option, ni par le shell. */
function checked(id: string): string {
  if (!/^[a-f\d]{12,64}$/.test(id)) throw new Error(`Conteneur invalide : ${id}`);
  return id;
}

export async function containerDo(id: string, action: ContainerAction): Promise<void> {
  if (!['start', 'stop', 'restart', 'unpause'].includes(action)) throw new Error(`Action inconnue : ${action}`);
  const r = await docker([action, checked(id)]);
  if (r.code) throw new Error(explain(r));
}

/** Docker remplace le shell de la tâche : il reçoit lui-même Ctrl+C. */
export const dockerTask = (task: Pick<Task, 'name' | 'cwd' | 'container'>, args: string[]): Task =>
  ({ ...task, command: `exec docker ${args.map(quote).join(' ')}`, source: 'settings', ...(WINDOWS && { argv: ['docker', ...args] }) });

/** Suit les journaux. `since` : date de départ, pour reprendre après un redémarrage sans répéter les précédents. */
export function containerLogs(root: string, id: string, times: boolean, since?: string): Task {
  if (since && !/^[\d:.TZ+-]+$/.test(since)) throw new Error(`Date invalide : ${since}`);
  return dockerTask({ name: 'Journaux', cwd: root }, ['logs', '-f', ...(times ? ['-t'] : []), ...(since ? ['--since', since] : ['--tail', String(TAIL)]), checked(id)]);
}

export function containerShell(root: string, id: string, name: string): Task {
  return dockerTask({ name, cwd: root, container: true }, ['exec', '-it', checked(id), 'sh', '-c', 'command -v bash >/dev/null && exec bash; exec sh']);
}
