/** Paquets qu'un fichier Go pourrait importer : bibliothèque standard, projet et ses dépendances. */
import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { exec } from '../main/exec';
import { cacheDir, join } from '../main/paths';
import { symbolsIn } from '../shared/symbols';
import { goOptions, parseStream } from './check';

export interface Importable {
  Name: string;
  Path: string;
  Std: boolean;
  Dir: string;
  Files: string[];
  /** 0 : bibliothèque standard, 1 : projet, 2 : dépendance. */
  Rank: number;
}

export class ImportIndex {
  private std?: Promise<Importable[]>;
  private modules = new Map<string, { list: Promise<Importable[]>; done?: Importable[]; stale: boolean }>();
  private names = new Map<string, Promise<Set<string>>>();

  constructor(private readonly go: string, private readonly signal?: AbortSignal) {}

  /** La liste connue sert encore, le temps d'en relire une. */
  invalidate(): void {
    for (const m of this.modules.values()) m.stale = true;
    this.names.clear();
  }

  /** `patterns` : tous les paquets du projet. */
  async all(dir: string, self: string, patterns: () => Promise<string[]>): Promise<Importable[]> {
    const key = JSON.stringify(dir);
    let entry = this.modules.get(key);
    if (!entry || entry.stale) {
      const next: { list: Promise<Importable[]>; done?: Importable[]; stale: boolean } = { list: this.read(dir, patterns), done: entry?.done, stale: false };
      next.list.then((l) => (next.done = l), () => this.modules.get(key) === next && this.modules.delete(key));
      this.modules.set(key, (entry = next));
    }
    const std = await (this.std ??= this.standard(dir).catch(() => ((this.std = undefined), [])));
    const list = [...std, ...(entry.done ?? (await entry.list.catch(() => [])))];
    return list.filter((p) => p.Path !== self && visible(p.Path, self));
  }

  /** Elle ne change qu'avec Go : gardée sur le disque, car la dresser lit des milliers de fichiers, soit des dizaines de secondes sur un poste lent. */
  private async standard(dir: string): Promise<Importable[]> {
    const env = await exec(this.go, ['env', 'GOROOT', 'GOVERSION', 'GOOS', 'GOARCH', 'CGO_ENABLED', 'GOFLAGS', 'GOEXPERIMENT'], goOptions(dir, this.signal));
    if (env.code !== 0) return this.list(dir, ['std']);
    const file = join(cacheDir(), `go-std-${createHash('sha256').update(env.stdout).digest('hex').slice(0, 16)}.json`);
    try {
      const known: Importable[] = JSON.parse(await readFile(file, 'utf8'));
      if (known.length && existsSync(known[0].Dir)) return known;
    } catch {
      // Pas encore de liste, ou illisible.
    }
    const list = await this.list(dir, ['std']);
    // Écrite à côté puis renommée : un autre projet peut la lire en même temps.
    const temp = `${file}.${randomUUID()}`;
    if (list.length) await mkdir(cacheDir(), { recursive: true }).then(() => writeFile(temp, JSON.stringify(list))).then(() => rename(temp, file)).catch(() => {});
    return list;
  }

  private async read(dir: string, patterns: () => Promise<string[]>): Promise<Importable[]> {
    const mod = await exec(this.go, ['mod', 'edit', '-json'], goOptions(dir, this.signal));
    const direct = mod.code === 0 ? ((JSON.parse(mod.stdout).Require ?? []) as { Path: string; Indirect?: boolean }[]).filter((r) => !r.Indirect).map((r) => `${r.Path}/...`) : [];
    // Une dépendance absente du poste ne doit pas cacher les autres paquets.
    const [own, others] = await Promise.all([patterns().then((p) => this.list(dir, ['-deps', '-test', ...p])), direct.length ? this.list(dir, direct).catch(() => []) : []]);
    return [...new Map([...others, ...own].filter((p) => !p.Std).map((p) => [p.Path, p])).values()];
  }

  private async list(dir: string, args: string[]): Promise<Importable[]> {
    const r = await exec(this.go, ['list', '-e', '-json=ImportPath,Name,Dir,GoFiles,CgoFiles,Standard,Module', ...args], goOptions(dir, this.signal));
    if (r.code !== 0 && !r.stdout.trim()) throw new Error(r.stderr.trim());
    return parseStream(r.stdout)
      .filter((p) => p.Name && p.Name !== 'main' && !/[ ]|\.test$|_test$/.test(p.ImportPath) && !p.ImportPath.startsWith('vendor/'))
      .map((p) => ({ Name: p.Name, Path: p.ImportPath, Std: !!p.Standard, Dir: p.Dir, Files: [...(p.GoFiles ?? []), ...(p.CgoFiles ?? [])], Rank: p.Standard ? 0 : p.Module?.Main ? 1 : 2 }));
  }

  /** Paquets de ce nom qui exportent tout ce qu'on leur demande, le plus probable d'abord. */
  async named(list: Importable[], name: string, members: string[]): Promise<Importable[]> {
    const found = list.filter((p) => p.Name === name);
    const fits = await Promise.all(found.map(async (p) => {
      const names = await this.exported(p);
      return members.every((m) => names.has(m));
    }));
    return found.filter((_, i) => fits[i]).sort((a, b) => a.Rank - b.Rank || a.Path.length - b.Path.length || a.Path.localeCompare(b.Path));
  }

  private exported(p: Importable): Promise<Set<string>> {
    let names = this.names.get(p.Path);
    if (!names) {
      names = Promise.all(p.Files.map(async (f) => symbolsIn('go', await readFile(join(p.Dir, f), 'utf8').catch(() => '')).filter((s) => !s.container).map((s) => s.name))).then((l) => new Set(l.flat()));
      this.names.set(p.Path, names);
    }
    return names;
  }
}

/** Un paquet « internal » ne s'importe que depuis le dossier qui le contient. */
export function visible(path: string, self: string): boolean {
  const at = `/${path}/`.lastIndexOf('/internal/');
  if (at < 0) return true;
  const parent = path.slice(0, Math.max(0, at - 1));
  return parent !== '' && (self === parent || self.startsWith(`${parent}/`));
}
