/** Complétion et navigation Go : rassemble ce que `go list` sait des paquets, puis interroge l'assistant de resources/go. */
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, globSync, mkdirSync, readFileSync, renameSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import type { CompletionItem, DocumentSymbol, Range, TextEdit } from 'vscode-languageserver-protocol';
import { exec } from '../main/exec';
import { diffLines } from '../shared/line-diff';
import { gofmt, goOptions, parseStream, targets, withOverlay } from './check';

interface Listed {
  Dir: string;
  ImportPath: string;
  ForTest?: string;
  Export?: string;
  GoFiles?: string[];
  CgoFiles?: string[];
  TestGoFiles?: string[];
  XTestGoFiles?: string[];
  ImportMap?: Record<string, string>;
  IgnoredGoFiles?: string[];
  Module?: { Main?: boolean };
}
export type NavigateAction = 'definition' | 'references' | 'rename' | 'hover' | 'symbols';
export interface Answer {
  locations?: { file: string; range: Range; decl?: boolean }[];
  hover?: string;
  symbols?: DocumentSymbol[];
  warnings?: string[];
  error?: string;
}

const cacheDir = () => join(process.env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'triskell');

export class Analyzer {
  private helpers = new Map<string, Promise<string>>();
  private builds = new Map<string, Promise<string>>();
  private packages = new Map<string, Promise<Listed[]>>();

  constructor(private readonly go: string, private readonly sources: string, private readonly signal?: AbortSignal) {}

  /** Compile l'assistant une fois par version de Go : le format des paquets compilés en dépend. */
  helper(dir: string): Promise<string> {
    let found = this.helpers.get(dir);
    if (!found) {
      found = this.build(dir);
      this.helpers.set(dir, found);
      found.catch(() => this.helpers.delete(dir));
    }
    return found;
  }

  private async build(dir: string): Promise<string> {
    const version = (await exec(this.go, ['env', 'GOVERSION'], goOptions(dir, this.signal))).stdout.trim();
    const key = createHash('sha256').update(version).update(this.files().map((f) => readFileSync(f, 'utf8')).join('\0')).digest('hex').slice(0, 16);
    const binary = join(cacheDir(), `go-assistant-${key}`);
    if (existsSync(binary)) return binary;
    // Plusieurs dossiers ouverts ensemble partagent la même compilation.
    let building = this.builds.get(binary);
    if (!building) {
      building = this.compile(binary, version).finally(() => this.builds.delete(binary));
      this.builds.set(binary, building);
    }
    return building;
  }

  private files = () => globSync(join(this.sources, '*.go')).sort();

  private async compile(binary: string, version: string): Promise<string> {
    mkdirSync(cacheDir(), { recursive: true });
    const temp = `${binary}.${randomUUID()}`;
    const options = goOptions(this.sources, this.signal);
    const toolchain = /^go[\d.]+(rc\d+)?$/.test(version) ? version : 'local';
    const r = await exec(this.go, ['build', '-o', temp, ...this.files()], { ...options, env: { ...options.env, GOTOOLCHAIN: toolchain, GOWORK: 'off', GOFLAGS: '' } });
    if (r.code !== 0) throw new Error(`Analyse Go indisponible : ${r.stderr.trim()}`);
    renameSync(temp, binary);
    return binary;
  }

  /** Un fichier du projet a changé sur le disque. */
  invalidate(): void {
    this.packages.clear();
  }

  private list(dir: string, patterns: string[], open: Map<string, string>): Promise<Listed[]> {
    // Seuls les imports changent la liste des paquets : elle survit au reste de la frappe.
    const imports = [...open].map(([f, t]) => `${f}\n${/^[^]*?(?=^(?:func|type|var|const)\b)/m.exec(t)?.[0] ?? t}`);
    const key = JSON.stringify([dir, patterns, imports]);
    let found = this.packages.get(key);
    if (!found) {
      // Une liste par paquet et une pour tout le projet suffisent.
      if (this.packages.size > 3) this.packages.clear();
      found = withOverlay(open, async (overlay) => {
        const r = await exec(this.go, ['list', '-e', '-deps', '-test', '-export', '-overlay', overlay,
          '-json=Dir,ImportPath,ForTest,Export,GoFiles,CgoFiles,TestGoFiles,XTestGoFiles,ImportMap,IgnoredGoFiles,Module', ...patterns], goOptions(dir, this.signal));
        return parseStream(r.stdout) as Listed[];
      });
      this.packages.set(key, found);
      found.catch(() => this.packages.delete(key));
    }
    return found;
  }

  async complete(file: string, offset: number, open: Map<string, string>): Promise<CompletionItem[]> {
    const dir = dirname(file);
    const [helper, listed] = await Promise.all([this.helper(dir), this.list(dir, targets(dir, [file]), open)]);
    const self = listed.findLast((p) => p.Dir === dir && !p.ForTest && !p.ImportPath.endsWith('.test'));
    const external = !!self?.XTestGoFiles?.includes(file.slice(dir.length + 1));
    const Files = !self ? [] : external ? abs(self, [self.XTestGoFiles]) : abs(self, [self.GoFiles, self.CgoFiles, file.endsWith('_test.go') ? self.TestGoFiles : []]);
    if (!Files.includes(file)) Files.push(file);
    const Packages = Object.fromEntries(listed.map((p) => [p.ImportPath, {
      // Le paquet testé expose aussi les déclarations de ses fichiers _test.go internes.
      Export: external && p === self ? '' : (p.Export ?? ''),
      Files: abs(p, [p.GoFiles, p.CgoFiles, external && p === self ? p.TestGoFiles : []]),
      ImportMap: p.ImportMap,
    }]));
    const input = JSON.stringify({ File: file, Offset: offset, Path: external ? `${self!.ImportPath}_test` : (self?.ImportPath ?? 'main'), Files, Imports: self?.ImportMap ?? {}, Packages, Overlay: Object.fromEntries(open) });
    const r = await exec(helper, [], { input, signal: this.signal });
    if (r.code !== 0) throw new Error(`Complétion Go : ${r.stderr.trim().split('\n')[0]}`);
    return JSON.parse(r.stdout);
  }

  /** `root` : dossier ouvert. Références et renommage portent sur tous ses modules, tests compris. */
  async navigate(action: NavigateAction, file: string, offset: number, open: Map<string, string>, root: string, newName?: string): Promise<Answer> {
    const dir = dirname(file);
    const ask = async (request: object): Promise<Answer> => {
      const r = await exec(await this.helper(dir), [], { input: JSON.stringify({ Action: action, File: file, Offset: offset, Root: root, NewName: newName, Overlay: Object.fromEntries(open), ...request }), signal: this.signal });
      if (r.code !== 0) throw new Error(`Analyse Go : ${r.stderr.trim().split('\n')[0]}`);
      return JSON.parse(r.stdout);
    };
    if (action === 'symbols') return ask({});

    const whole = (action === 'references' || action === 'rename') && file.startsWith(`${root}/`);
    let listed = await this.list(dir, whole ? await this.everything(dir) : ['.'], open);
    const holds = (p: Listed) => !p.ImportPath.endsWith('.test') && abs(p, [p.GoFiles, p.CgoFiles]).includes(file);
    // Hors module, ou écarté par une contrainte de compilation : le fichier est analysé seul.
    if (!listed.some(holds)) listed = await this.list(dir, [file], open);
    const own = listed.filter(holds);
    const project = (p: Listed) => (!!p.Module?.Main || own.includes(p)) && !p.ImportPath.endsWith('.test');
    const roots = whole ? listed.filter(project) : own;
    return ask({
      Roots: (roots.length ? roots : own).map((p) => p.ImportPath),
      Imports: own[0]?.ImportMap ?? {},
      Ignored: whole ? [...new Set(listed.filter(project).flatMap((p) => abs(p, [p.IgnoredGoFiles])))] : [],
      Packages: Object.fromEntries(listed.map((p) => [p.ImportPath, { Export: p.Export ?? '', Files: abs(p, [p.GoFiles, p.CgoFiles]), ImportMap: p.ImportMap, Source: project(p) }])),
    });
  }

  /** Tous les paquets du module, ou des modules réunis par go.work. */
  private async everything(dir: string): Promise<string[]> {
    const r = await exec(this.go, ['list', '-m', '-f', '{{if .Main}}{{.Dir}}{{end}}'], goOptions(dir, this.signal));
    const dirs = r.code === 0 ? r.stdout.split('\n').filter((d) => d.startsWith('/')) : [];
    return dirs.length ? dirs.map((d) => join(d, '...')) : ['.'];
  }
}

const abs = (p: Listed, names: (string[] | undefined)[]) => names.flatMap((n) => n ?? []).map((f) => join(p.Dir, f));

/** Mise en forme par gofmt, réduite aux lignes qui changent : le curseur et les points d'arrêt restent en place. */
export async function format(go: string, file: string, text: string, signal?: AbortSignal): Promise<TextEdit[]> {
  const r = await exec(gofmt(go), [], { ...goOptions(dirname(file), signal), input: text });
  if (r.code !== 0) throw new Error(r.stderr.replaceAll('<standard input>', 'ligne').trim().split('\n')[0]);
  const before = text.split(/\r?\n/);
  const after = r.stdout.split('\n');
  return diffLines(before, after).map((c) => {
    const lines = after.slice(c.start, c.start + c.count);
    // En fin de texte, la dernière ligne n'a pas de retour : on part de la fin de la ligne précédente.
    if (c.oldStart + c.oldCount === before.length && c.oldStart > 0) {
      const line = c.oldStart - 1;
      return { range: { start: { line, character: before[line].length }, end: { line: before.length - 1, character: before.at(-1)!.length } }, newText: lines.map((l) => `\n${l}`).join('') };
    }
    if (c.oldCount === before.length) return { range: { start: { line: 0, character: 0 }, end: { line: before.length - 1, character: before.at(-1)!.length } }, newText: lines.join('\n') };
    return { range: { start: { line: c.oldStart, character: 0 }, end: { line: c.oldStart + c.oldCount, character: 0 } }, newText: lines.map((l) => `${l}\n`).join('') };
  });
}

/** Position LSP (UTF-16) vers décalage en octets. */
export function byteOffset(text: string, position: { line: number; character: number }): number {
  let start = 0;
  for (let i = 0; i < position.line; i++) start = text.indexOf('\n', start) + 1;
  return Buffer.byteLength(text.slice(0, start + position.character));
}
