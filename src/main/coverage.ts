/** Lignes atteintes par les tests. Go : profil de `go test` ; Python et Perl : mesures de resources/. */
import { existsSync } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import type { CoverageReport, FileCoverage, Language, TestItem } from '../shared/types';
import { isInside } from './files';
import { basename, dirname, join, relative, slash } from './paths';
import { tr } from '../shared/i18n';

const HIT = 3;
const PARTIAL = 2;
const MISS = 1;

/** Réunit ce que rapportent les lancements successifs : une ligne atteinte une fois l'est pour de bon. */
export class Coverage {
  readonly errors = new Set<string>();
  private readonly files = new Map<string, { lines: Map<number, number>; statements?: { covered: number; total: number } }>();

  constructor(private readonly root: string, private readonly started = Date.now()) {}

  private lines(path: string): Map<number, number> {
    if (!this.files.has(path)) this.files.set(path, { lines: new Map() });
    return this.files.get(path)!.lines;
  }

  private mark(path: string, line: number, state: number): void {
    const lines = this.lines(path);
    lines.set(line, Math.max(lines.get(line) ?? 0, state));
  }

  add(path: string, hit: number[], miss: number[]): void {
    this.lines(path);
    for (const l of hit) this.mark(path, l, HIT);
    for (const l of miss) this.mark(path, l, MISS);
  }

  python(files: { path: string; hit: number[]; miss: number[] }[] | null): void {
    if (!files) this.errors.add(tr`Python : un autre outil a pris la place de la mesure, la couverture de ce lancement est écartée`);
    for (const f of files ?? []) this.add(slash(f.path), f.hit, f.miss);
  }

  /** Un fichier par processus Perl. */
  async perl(dir: string): Promise<void> {
    const numbers = (list: string) => list.split(',').filter(Boolean).map(Number);
    for (const name of await readdir(dir)) {
      for (const line of (await readFile(join(dir, name), 'utf8')).split(/\r?\n/).filter(Boolean)) {
        const [name, hit, miss] = line.split('\t');
        const file = slash(name);
        const source = join(this.root, relative(join(this.root, 'blib'), file));
        const path = isInside(join(this.root, 'blib'), file) && existsSync(source) ? source : file;
        if (isInside(this.root, path) && !isTest('perl', relative(this.root, path))) this.add(path, numbers(hit), numbers(miss));
      }
    }
  }

  /** Profil d'un seul paquet : ses fichiers sont tous dans `dir`. */
  async go(dir: string, profile: string): Promise<void> {
    const blocks = Map.groupBy(parseGoProfile(await readFile(profile, 'utf8').catch(() => '')), (b) => b.file);
    for (const [file, list] of blocks) {
      await this.goFile(join(dir, basename(file)), list);
    }
  }

  private async goFile(path: string, list: GoBlock[]): Promise<void> {
    const text = await readFile(path, 'utf8').catch(() => undefined);
    if (text === undefined) return;
    for (const [line, state] of goLines(text, list)) this.mark(path, line, state);
    const count = (all: GoBlock[]) => all.reduce((n, b) => n + b.statements, 0);
    // Comme `go test -cover` : le pourcentage porte sur les instructions, pas sur les lignes.
    if (this.files.has(path)) this.files.get(path)!.statements = { covered: count(list.filter((b) => b.hit)), total: count(list) };
  }

  /**
   * Profils d'une commande de l'utilisateur, qui peuvent couvrir tout le projet et répéter un bloc par paquet testé.
   * `modules` : chemin d'import et dossier de chaque module. `dirs` : hors de ces dossiers, ne garder que les fichiers atteints.
   */
  async goProfiles(texts: string[], modules: { path: string; dir: string }[], dirs?: Set<string>): Promise<void> {
    const merged = new Map<string, GoBlock>();
    for (const b of texts.flatMap(parseGoProfile)) {
      const key = `${b.file}:${b.from}:${b.to}`;
      merged.set(key, { ...b, hit: b.hit || !!merged.get(key)?.hit });
    }
    const longest = [...modules].sort((a, b) => b.path.length - a.path.length);
    for (const [file, list] of Map.groupBy(merged.values(), (b) => b.file)) {
      const module = longest.find((m) => file.startsWith(`${m.path}/`));
      if (!module) continue;
      const path = join(module.dir, file.slice(module.path.length));
      if (!isInside(this.root, path) || (dirs && !dirs.has(dirname(path)) && !list.some((b) => b.hit))) continue;
      await this.goFile(path, list);
    }
  }

  /** `all` : tous les fichiers du projet, si tous ses tests ont été lancés, pour nommer ceux qu'aucun n'a chargés. */
  async report(items: TestItem[], all?: string[]): Promise<CoverageReport> {
    const files: FileCoverage[] = [];
    for (const [path, { lines, statements }] of this.files) {
      if (!lines.size) continue;
      const modified = await stat(path).then((s) => s.mtimeMs, () => 0);
      const of = (state: number) => [...lines].filter(([, s]) => s === state).map(([l]) => l).sort((a, b) => a - b);
      const [hit, partial, miss] = [of(HIT), of(PARTIAL), of(MISS)];
      // Un fichier changé pendant les tests ne correspond plus aux lignes mesurées.
      files.push({ path, mtime: modified > this.started ? 0 : modified, hit, partial, miss, covered: statements?.covered ?? hit.length, total: statements?.total ?? lines.size });
    }
    const ratio = (f: FileCoverage) => f.covered / f.total;
    files.sort((a, b) => ratio(a) - ratio(b) || a.path.localeCompare(b.path));
    return { files, unloaded: await this.unloaded(items, all ?? []), errors: [...this.errors] };
  }

  private async unloaded(items: TestItem[], all: string[]): Promise<string[]> {
    const languages = new Set(items.map((i) => i.language));
    const tested = new Set(items.filter((i) => i.language === 'go').map((i) => i.target));
    const out: string[] = [];
    for (const path of all) {
      const language = sourceLanguage(path);
      if (!language || !languages.has(language) || this.files.has(path) || isTest(language, relative(this.root, path))) continue;
      // Un paquet Go testé est mesuré en entier : ses autres fichiers n'ont pas d'instruction, ou visent une autre plateforme.
      if (language === 'go' && tested.has(dirname(path))) continue;
      const text = await readFile(path, 'utf8').catch(() => '');
      if (language === 'go' ? /^func /m.test(text) : /^\s*[^\s#]/m.test(text)) out.push(path);
    }
    return out.sort();
  }
}

const sourceLanguage = (path: string): Language | undefined => (path.endsWith('.go') ? 'go' : path.endsWith('.py') ? 'python' : /\.p[lm]$/.test(path) ? 'perl' : undefined);

function isTest(language: Language, path: string): boolean {
  if (language === 'go') return path.endsWith('_test.go') || /(^|\/)(vendor|testdata)\//.test(path);
  if (language === 'python') return /(^|\/)(test_[^/]*|[^/]*_test|conftest)\.py$/.test(path) || /(^|\/)(site|dist)-packages\//.test(path);
  return /^(x?t|local|blib)\/|\.t$/.test(path);
}

export interface GoBlock {
  file: string;
  from: [line: number, column: number];
  to: [line: number, column: number];
  statements: number;
  hit: boolean;
}

export function parseGoProfile(text: string): GoBlock[] {
  return [...text.replaceAll('\r', '').matchAll(/^(.+):(\d+)\.(\d+),(\d+)\.(\d+) (\d+) (\d+)$/gm)].map((m) => ({
    file: m[1],
    from: [Number(m[2]), Number(m[3])],
    to: [Number(m[4]), Number(m[5])],
    statements: Number(m[6]),
    hit: m[7] !== '0',
  }));
}

/** Un bloc commence souvent après « { » et finit sur « } » : ces lignes-là ne comptent que si elles portent du code à lui. */
export function goLines(text: string, blocks: GoBlock[]): Map<number, number> {
  // Les colonnes de Go sont en octets.
  const source = text.split('\n').map((l) => Buffer.from(l));
  const lines = new Map<number, number>();
  for (const { from, to, statements, hit } of blocks) {
    if (!statements) continue;
    for (let n = from[0]; n <= to[0]; n++) {
      const code = (source[n - 1] ?? Buffer.alloc(0)).subarray(n === from[0] ? from[1] - 1 : 0, n === to[0] ? to[1] - 1 : undefined).toString();
      if (!/[^\s{}()]/.test(code.replace(/\/\/.*/, ''))) continue;
      const state = hit ? HIT : MISS;
      const before = lines.get(n);
      lines.set(n, before === undefined || before === state ? state : PARTIAL);
    }
  }
  return lines;
}
