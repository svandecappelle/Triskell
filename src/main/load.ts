/** Processeur et mémoire de ce processus et de tout ce qu'il a lancé, lus dans /proc. Sert sur le poste et dans l'agent. */
import { readdirSync, readFileSync } from 'node:fs';
import { availableParallelism, freemem, totalmem } from 'node:os';
import type { Load, LoadPart } from '../shared/types';

/** Programme à nommer dans le détail ; ses descendants comptent avec lui. */
export interface Program {
  pid: number;
  label: string;
}
export const TERMINALS = 'Terminaux et tâches';
const SSH = 'Connexion SSH';
const OTHERS = 'Git, tests et autres programmes';
/** Unité des temps de /proc : 100 par seconde sous Linux, quel que soit le processeur. */
const TICKS = 100;

const read = (pid: number, file: string): string => {
  try {
    return readFileSync(`/proc/${pid}/${file}`, 'latin1');
  } catch {
    return ''; // Le programme vient de finir.
  }
};
function parseStat(text: string): { name: string; parent: number; ticks: number; start: string } | null {
  // Le nom, entre parenthèses, peut contenir des espaces et des parenthèses.
  const end = text.lastIndexOf(')');
  if (end < 0) return null;
  const f = text.slice(end + 2).split(' ');
  return { name: text.slice(text.indexOf('(') + 1, end), parent: Number(f[1]), ticks: Number(f[11]) + Number(f[12]), start: f[19] };
}

export class LoadMeter {
  /** Parent de chaque processus de la machine : seuls les nouveaux sont lus. */
  private readonly parents = new Map<number, number>();
  private before = new Map<string, number>();
  private readonly ended = new Set<number>();
  private last = 0;

  /** `own` : nom de ce processus dans le détail. */
  constructor(private readonly own: string) {}

  /** Le processeur se mesure depuis l'appel précédent ; absent (null) au premier. Sans /proc, rien. */
  read(programs: Program[]): Load | null {
    let pids: number[];
    try {
      pids = readdirSync('/proc').filter((n) => /^\d+$/.test(n)).map(Number);
    } catch {
      return null;
    }
    const running = new Set(pids);
    for (const pid of this.parents.keys()) if (!running.has(pid)) this.parents.delete(pid);
    const children = new Map<number, number[]>();
    for (const pid of pids) {
      let parent = this.parents.get(pid);
      if (parent === undefined) {
        const found = parseStat(read(pid, 'stat'));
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
    const ticks = new Map<string, number>();
    const parts = new Map<string, LoadPart>();
    const seen = new Set<number>();
    const visit = (pid: number, above: string | null) => {
      if (seen.has(pid)) return;
      seen.add(pid);
      const stat = parseStat(read(pid, 'stat'));
      if (!stat) return;
      const label = labels.get(pid) ?? this.group(pid, stat.name, above);
      const key = `${pid} ${stat.start}`;
      ticks.set(key, stat.ticks);
      const cpu = elapsed ? (Math.max(0, stat.ticks - (this.before.get(key) ?? 0)) / TICKS / elapsed) * 100 : null;
      const part = parts.get(label) ?? { label, cpu: elapsed ? 0 : null, memory: 0, count: 0 };
      if (cpu !== null) part.cpu! += cpu;
      // Mémoire propre au processus : les bibliothèques partagées seraient comptées plusieurs fois.
      part.memory += Number(/^RssAnon:\s+(\d+)/m.exec(read(pid, 'status'))?.[1] ?? 0) * 1024;
      part.count++;
      parts.set(label, part);
      for (const child of children.get(pid) ?? []) visit(child, label);
    };
    visit(process.pid, null);
    // Sur un serveur, les terminaux ne descendent pas de l'agent mais de la connexion SSH.
    for (const pid of labels.keys()) visit(pid, null);
    this.before = ticks;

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
    if (read(pid, 'cmdline').includes('--type=')) return this.own;
    return name === 'ssh' ? SSH : OTHERS;
  }
}
