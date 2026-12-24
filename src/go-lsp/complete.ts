/** Complétion Go : rassemble ce que `go list` sait du paquet, puis interroge resources/go/complete.go. */
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import type { CompletionItem } from 'vscode-languageserver-protocol';
import { exec } from '../main/exec';
import { goOptions, parseStream, targets, withOverlay } from './check';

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
}

const cacheDir = () => join(process.env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'triskell');

export class Completer {
  private helpers = new Map<string, Promise<string>>();
  private builds = new Map<string, Promise<string>>();
  private packages = new Map<string, Promise<Listed[]>>();

  constructor(private readonly go: string, private readonly source: string, private readonly signal?: AbortSignal) {}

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
    const key = createHash('sha256').update(version).update(readFileSync(this.source)).digest('hex').slice(0, 16);
    const binary = join(cacheDir(), `go-complete-${key}`);
    if (existsSync(binary)) return binary;
    // Plusieurs dossiers ouverts ensemble partagent la même compilation.
    let building = this.builds.get(binary);
    if (!building) {
      building = this.compile(binary, version).finally(() => this.builds.delete(binary));
      this.builds.set(binary, building);
    }
    return building;
  }

  private async compile(binary: string, version: string): Promise<string> {
    mkdirSync(cacheDir(), { recursive: true });
    const temp = `${binary}.${randomUUID()}`;
    const options = goOptions(dirname(this.source), this.signal);
    const toolchain = /^go[\d.]+(rc\d+)?$/.test(version) ? version : 'local';
    const r = await exec(this.go, ['build', '-o', temp, this.source], { ...options, env: { ...options.env, GOTOOLCHAIN: toolchain, GOWORK: 'off', GOFLAGS: '' } });
    if (r.code !== 0) throw new Error(`Complétion Go indisponible : ${r.stderr.trim()}`);
    renameSync(temp, binary);
    return binary;
  }

  /** Un fichier du projet a changé sur le disque. */
  invalidate(): void {
    this.packages.clear();
  }

  private list(dir: string, file: string, open: Map<string, string>): Promise<Listed[]> {
    // Seuls les imports changent la liste des paquets : elle survit au reste de la frappe.
    const imports = [...open].map(([f, t]) => `${f}\n${/^[^]*?(?=^(?:func|type|var|const)\b)/m.exec(t)?.[0] ?? t}`);
    const [target] = targets(dir, [file]);
    const key = JSON.stringify([dir, target, imports]);
    let found = this.packages.get(key);
    if (!found) {
      this.packages.clear();
      found = withOverlay(open, async (overlay) => {
        const r = await exec(this.go, ['list', '-e', '-deps', '-test', '-export', '-overlay', overlay,
          '-json=Dir,ImportPath,ForTest,Export,GoFiles,CgoFiles,TestGoFiles,XTestGoFiles,ImportMap', target], goOptions(dir, this.signal));
        return parseStream(r.stdout) as Listed[];
      });
      this.packages.set(key, found);
      found.catch(() => this.packages.delete(key));
    }
    return found;
  }

  async complete(file: string, offset: number, open: Map<string, string>): Promise<CompletionItem[]> {
    const dir = dirname(file);
    const [helper, listed] = await Promise.all([this.helper(dir), this.list(dir, file, open)]);
    const abs = (p: Listed, names: (string[] | undefined)[]) => names.flatMap((n) => n ?? []).map((f) => join(p.Dir, f));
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
}

/** Position LSP (UTF-16) vers décalage en octets. */
export function byteOffset(text: string, position: { line: number; character: number }): number {
  let start = 0;
  for (let i = 0; i < position.line; i++) start = text.indexOf('\n', start) + 1;
  return Buffer.byteLength(text.slice(0, start + position.character));
}
