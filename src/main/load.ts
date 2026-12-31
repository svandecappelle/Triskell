/** Processeur et mémoire de ce processus et de tout ce qu'il a lancé, lus dans /proc, ou demandés à Windows. Sert sur le poste et dans l'agent. */
import type { ChildProcess } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { availableParallelism, freemem, totalmem } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import type { Load, LoadPart } from '../shared/types';
import { lines } from './exec';
import { WINDOWS } from './paths';
import { encoded } from './shells';
import { spawn } from './spawn';
import { tr } from '../shared/i18n';

/** Programme à nommer dans le détail ; ses descendants comptent avec lui. */
export interface Program {
  pid: number;
  label: string;
}
export const TERMINALS = tr`Terminaux et tâches`;
const SSH = tr`Connexion SSH`;
const OTHERS = tr`Git, tests et autres programmes`;
/** Unité des temps de /proc : 100 par seconde sous Linux, quel que soit le processeur. */
const TICKS = 100;

interface Process {
  name: string;
  parent: number;
  /** Secondes de processeur depuis le lancement. */
  cpu: number;
  /** Distingue deux programmes qui ont eu le même numéro. */
  start: string;
}
/** Ce que le système dit de ses processus ; un processus fini n'a pas de réponse. */
interface Source {
  /** Numéros des processus de la machine ; `null` si le système ne les donne pas. */
  list(): Promise<number[] | null>;
  stat(pid: number): Process | null;
  /** Mémoire propre au processus, en octets : les bibliothèques partagées seraient comptées plusieurs fois. */
  memory(pid: number): number;
  command(pid: number): string;
  close(): void;
}

const read = (pid: number, file: string): string => {
  try {
    return readFileSync(`/proc/${pid}/${file}`, 'latin1');
  } catch {
    return ''; // Le programme vient de finir.
  }
};
const proc: Source = {
  async list() {
    try {
      return readdirSync('/proc').filter((n) => /^\d+$/.test(n)).map(Number);
    } catch {
      return null;
    }
  },
  stat(pid) {
    const text = read(pid, 'stat');
    // Le nom, entre parenthèses, peut contenir des espaces et des parenthèses.
    const end = text.lastIndexOf(')');
    if (end < 0) return null;
    const f = text.slice(end + 2).split(' ');
    return { name: text.slice(text.indexOf('(') + 1, end), parent: Number(f[1]), cpu: (Number(f[11]) + Number(f[12])) / TICKS, start: f[19] };
  },
  memory: (pid) => Number(/^RssAnon:\s+(\d+)/m.exec(read(pid, 'status'))?.[1] ?? 0) * 1024,
  command: (pid) => read(pid, 'cmdline'),
  close() {},
};

/** Une liste par ligne reçue. Seul Electron a besoin d'être reconnu à sa ligne de commande : les autres, qui peuvent contenir des secrets, ne sortent pas de PowerShell. */
const QUERY = `[Console]::OutputEncoding = [Text.Encoding]::UTF8
while ($null -ne [Console]::In.ReadLine()) {
  $all = Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId, Name, KernelModeTime, UserModeTime, PrivatePageCount, CreationDate, CommandLine | ForEach-Object {
    ($_.ProcessId, $_.ParentProcessId, (($_.KernelModeTime + $_.UserModeTime) / 10000), $_.PrivatePageCount, $(if ($_.CreationDate) { $_.CreationDate.Ticks } else { 0 }), [int]($_.CommandLine -like '*--type=*'), $_.Name) -join ' '
  }
  [Console]::Out.WriteLine($all -join '|')
}`;

/** « pid parent ms octets début electron nom », séparés par « | ». */
export function parseWindows(line: string): Map<number, Process & { memory: number; electron: boolean }> {
  return new Map(line.split('|').map((p) => /^(\d+) (\d+) ([\d.,]+(?:E[+-]?\d+)?) (\d+) (\d+) ([01]) (.*)$/.exec(p.trim())).filter((m) => !!m).map((m) => [Number(m[1]), {
    parent: Number(m[2]), cpu: Number(m[3].replace(',', '.')) / 1000, memory: Number(m[4]), start: m[5], electron: m[6] === '1', name: m[7].replace(/\.exe$/i, ''),
  }]));
}

/** Un seul PowerShell reste ouvert : le lancer à chaque mesure coûterait plus que tout le reste. */
function windows(): Source {
  let child: ChildProcess | undefined;
  let failures = 0;
  let found: ReturnType<typeof parseWindows> = new Map();
  let waiting: ((next: typeof found | null) => void) | undefined;
  const ask = () => new Promise<typeof found | null>((resolve) => {
    waiting = resolve;
    if (!child) {
      const own = (child = spawn('powershell', ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encoded(QUERY)], { stdio: ['pipe', 'pipe', 'ignore'] }));
      own.stdout!.setEncoding('utf8').on('data', lines((l) => waiting?.(parseWindows(l))));
      own.stdin!.on('error', () => {});
      const ended = () => {
        if (child !== own) return;
        child = undefined;
        failures++;
        waiting?.(null);
      };
      own.on('error', ended).on('exit', ended);
    }
    child.stdin!.write('\n');
  });
  return {
    async list() {
      // PowerShell interdit ou absent : ne pas insister.
      if (failures > 2) return null;
      const next = await Promise.race([ask(), delay(10_000, null)]);
      if (!next?.size) return null;
      found = next;
      return [...found.keys()];
    },
    stat(pid) {
      const p = found.get(pid);
      if (!p) return null;
      // Windows garde le numéro d'un parent disparu, qui peut avoir été redonné à un programme plus récent.
      const parent = found.get(p.parent);
      return parent && BigInt(parent.start) > BigInt(p.start) ? { ...p, parent: 0 } : p;
    },
    memory: (pid) => found.get(pid)?.memory ?? 0,
    command: (pid) => (found.get(pid)?.electron ? '--type=' : ''),
    close: () => void child?.stdin!.end(),
  };
}

export class LoadMeter {
  /** Parent de chaque processus de la machine : seuls les nouveaux sont lus. */
  private readonly parents = new Map<number, number>();
  private before = new Map<string, number>();
  private readonly ended = new Set<number>();
  private last = 0;

  /** `own` : nom de ce processus dans le détail. */
  constructor(private readonly own: string, private readonly source: Source = WINDOWS ? windows() : proc) {}

  close(): void {
    this.source.close();
  }

  /** Le processeur se mesure depuis l'appel précédent ; absent (null) au premier. Rien sur un système qui ne liste pas ses processus. */
  async read(programs: Program[]): Promise<Load | null> {
    const { source } = this;
    const pids = await source.list();
    if (!pids) return null;
    const running = new Set(pids);
    for (const pid of this.parents.keys()) if (!running.has(pid)) this.parents.delete(pid);
    const children = new Map<number, number[]>();
    for (const pid of pids) {
      let parent = this.parents.get(pid);
      if (parent === undefined) {
        const found = source.stat(pid);
        if (!found) continue;
        this.parents.set(pid, (parent = found.parent));
      }
      const list = children.get(parent);
      if (list) list.push(pid);
      else children.set(parent, [pid]);
    }

    const labels = new Map<number, string>();
    for (const { pid, label } of programs) {
      // Un terminal fermé garde son numéro, que le système peut donner à un autre programme.
      if (!running.has(pid)) this.ended.add(pid);
      if (!this.ended.has(pid)) labels.set(pid, label);
    }
    const now = performance.now();
    const elapsed = this.last && (now - this.last) / 1000;
    this.last = now;
    const used = new Map<string, number>();
    const parts = new Map<string, LoadPart>();
    const seen = new Set<number>();
    const visit = (pid: number, above: string | null) => {
      if (seen.has(pid)) return;
      seen.add(pid);
      const stat = source.stat(pid);
      if (!stat) return;
      const label = labels.get(pid) ?? this.group(pid, stat.name, above);
      const key = `${pid} ${stat.start}`;
      used.set(key, stat.cpu);
      const cpu = elapsed ? (Math.max(0, stat.cpu - (this.before.get(key) ?? 0)) / elapsed) * 100 : null;
      const part = parts.get(label) ?? { label, cpu: elapsed ? 0 : null, memory: 0, count: 0 };
      if (cpu !== null) part.cpu! += cpu;
      part.memory += source.memory(pid);
      part.count++;
      parts.set(label, part);
      for (const child of children.get(pid) ?? []) visit(child, label);
    };
    visit(process.pid, null);
    // Sur un serveur, les terminaux ne descendent pas de l'agent mais de la connexion SSH.
    for (const pid of labels.keys()) visit(pid, null);
    this.before = used;

    const list = [...parts.values()].sort((a, b) => b.memory - a.memory);
    return {
      cpu: elapsed ? list.reduce((n, p) => n + p.cpu!, 0) : null,
      memory: list.reduce((n, p) => n + p.memory, 0),
      parts: list,
      cores: availableParallelism(),
      free: freemem(),
      total: totalmem(),
    };
  }

  private group(pid: number, name: string, above: string | null): string {
    if (above === null) return this.own;
    if (above !== this.own) return above;
    // Affichage, carte graphique, réseau : les processus d'Electron.
    if (this.source.command(pid).includes('--type=')) return this.own;
    return name === 'ssh' ? SSH : OTHERS;
  }
}
