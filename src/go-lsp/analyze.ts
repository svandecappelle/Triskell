/** Complétion et navigation Go : rassemble ce que `go list` sait des paquets, puis interroge l'assistant de resources/go. */
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync } from 'node:fs';
import type { CompletionItem, DocumentSymbol, Range, SignatureHelp, TextEdit } from 'vscode-languageserver-protocol';
import { exec } from '../main/exec';
import { cacheDir, dirname, exe, isAbsolute, join, slash } from '../main/paths';
import { diffLines } from '../shared/line-diff';
import { gofmt, goOptions, parseStream, targets, withOverlay } from './check';
import { type Importable, ImportIndex, visible } from './imports';
import { tr } from '../shared/i18n';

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
  Imports?: string[];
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

/** Interface que l'on peut implémenter ; `path` vide : dans le paquet du fichier, ou prédéfinie. */
export interface GoInterface {
  name: string;
  path: string;
  methods: number;
}
export interface Generated {
  file?: string;
  /** Contenu d'un nouveau fichier ; sinon, `edit` change un fichier existant. */
  text?: string;
  edit?: TextEdit;
  line?: number;
  note?: string;
  error?: string;
}
/** Proposées même si le projet ne s'en sert pas encore. */
const USUAL_PACKAGES = ['context', 'database/sql', 'database/sql/driver', 'encoding', 'encoding/json', 'flag', 'fmt', 'io', 'io/fs', 'log/slog', 'net/http', 'sort'];

export class Analyzer {
  private helpers = new Map<string, Promise<string>>();
  private builds = new Map<string, Promise<string>>();
  private packages = new Map<string, Promise<Listed[]>>();
  private readonly index: ImportIndex;

  constructor(private readonly go: string, private readonly sources: string, private readonly signal?: AbortSignal) {
    this.index = new ImportIndex(go, signal);
  }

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
    const binary = join(cacheDir(), exe(`go-assistant-${key}`));
    if (existsSync(binary)) return binary;
    // Plusieurs dossiers ouverts ensemble partagent la même compilation.
    let building = this.builds.get(binary);
    if (!building) {
      building = this.compile(binary, version).finally(() => this.builds.delete(binary));
      this.builds.set(binary, building);
    }
    return building;
  }

  private files = () => readdirSync(this.sources).filter((f) => f.endsWith('.go')).sort().map((f) => join(this.sources, f));

  private async compile(binary: string, version: string): Promise<string> {
    mkdirSync(cacheDir(), { recursive: true });
    const temp = join(cacheDir(), exe(`go-${randomUUID()}`));
    const options = goOptions(this.sources, this.signal);
    const toolchain = /^go[\d.]+(rc\d+)?$/.test(version) ? version : 'local';
    const r = await exec(this.go, ['build', '-o', temp, ...this.files()], { ...options, env: { ...options.env, GOTOOLCHAIN: toolchain, GOWORK: 'off', GOFLAGS: '' } });
    if (r.code !== 0) throw new Error(tr`Analyse Go indisponible : ${r.stderr.trim()}`);
    renameSync(temp, binary);
    return binary;
  }

  /** Un fichier du projet a changé sur le disque. */
  invalidate(): void {
    this.packages.clear();
    this.index.invalidate();
  }

  private list(dir: string, patterns: string[], open: Map<string, string>): Promise<Listed[]> {
    // Seuls les imports changent la liste des paquets : elle survit au reste de la frappe.
    const imports = [...open].map(([f, t]) => `${f}\n${/^[^]*?(?=^(?:func|type|var|const)\b)/m.exec(t)?.[0] ?? t}`);
    const key = JSON.stringify([dir, patterns, imports]);
    let found = this.packages.get(key);
    if (!found) {
      // Une liste par paquet, une pour tout le projet, et quelques-unes pour les imports proposés.
      if (this.packages.size > 10) this.packages.clear();
      found = withOverlay(open, async (overlay) => {
        const r = await exec(this.go, ['list', '-e', '-deps', '-test', '-export', '-overlay', overlay,
          '-json=Dir,ImportPath,ForTest,Export,GoFiles,CgoFiles,TestGoFiles,XTestGoFiles,ImportMap,Imports,IgnoredGoFiles,Module', ...patterns], goOptions(dir, this.signal));
        return (parseStream(r.stdout) as Listed[]).map((p) => ({ ...p, Dir: slash(p.Dir ?? '') }));
      });
      this.packages.set(key, found);
      found.catch(() => this.packages.delete(key));
    }
    return found;
  }

  /** Question sur le paquet d'un fichier ouvert, vu tel qu'il est en cours d'écriture. */
  private async ask<T>(file: string, open: Map<string, string>, question: object, extra: string[] = []): Promise<T> {
    const dir = dirname(file);
    const [helper, listed] = await Promise.all([this.helper(dir), this.list(dir, [...targets(dir, [file]), ...extra], open)]);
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
    const input = JSON.stringify({ File: file, Path: external ? `${self!.ImportPath}_test` : (self?.ImportPath ?? 'main'), Files, Imports: self?.ImportMap ?? {}, Packages, Overlay: Object.fromEntries(open), ...question });
    const r = await exec(helper, [], { input, signal: this.signal });
    if (r.code !== 0) throw new Error(tr`Assistant Go : ${r.stderr.trim().split('\n')[0]}`);
    return JSON.parse(r.stdout);
  }

  async complete(file: string, offset: number, open: Map<string, string>): Promise<CompletionItem[]> {
    const text = open.get(file)!;
    const importable = this.importable(file, open);
    // Après un point, la liste des paquets ne sert que si le nom est inconnu. Ailleurs, elle ne doit pas retarder les autres propositions.
    const ready = () => Promise.race([importable, new Promise<Importable[]>((r) => setTimeout(r, 300, []))]);
    const member = /\.[\p{L}\p{N}_]*$/u.test(Buffer.from(text).subarray(Math.max(0, offset - 200), offset).toString());
    type Found = { items: CompletionItem[]; unresolved?: string };
    const found = await this.ask<Found>(file, open, { Offset: offset, Importable: member ? [] : (await ready()).map(brief) });
    if (!found.unresolved) return found.items;
    const packages = (await this.index.named(await importable, found.unresolved, [])).slice(0, 4);
    if (!packages.length) return found.items;
    const { edits } = await this.edits(file, open, { Add: packages.map((p) => p.Path), Importable: packages.map(brief) });
    // Le fichier est complété comme si l'import y était déjà.
    const lists = await Promise.all(packages.map(async (p, i) => {
      const edit = edits?.[p.Path];
      if (!edit) return [];
      const at = byteOffset(text, edit.range.start);
      const next = apply(text, edit);
      const moved = offset + (at <= offset ? Buffer.byteLength(next) - Buffer.byteLength(text) : 0);
      const { items } = await this.ask<Found>(file, new Map([...open, [file, next]]), { Offset: moved });
      return items.map((it): CompletionItem => ({ ...it, sortText: `${i}${it.sortText}`, labelDetails: { description: p.Path }, additionalTextEdits: [edit] }));
    }));
    return lists.flat();
  }

  async signature(file: string, offset: number, open: Map<string, string>): Promise<SignatureHelp | null> {
    const { signature: s } = await this.ask<{ signature?: { label: string; doc?: string; params: [number, number][]; active: number } }>(file, open, { Action: 'signature', Offset: offset });
    if (!s) return null;
    return {
      activeSignature: 0,
      activeParameter: s.active,
      signatures: [{ label: s.label, documentation: s.doc && { kind: 'markdown', value: s.doc }, parameters: s.params.map((label) => ({ label })) }],
    };
  }

  // ---- imports ----
  /** Prépare la liste des paquets, longue à établir la première fois. */
  async importable(file: string, open: Map<string, string>): Promise<Importable[]> {
    const dir = dirname(file);
    const listed = await this.list(dir, targets(dir, [file]), open).catch(() => []);
    const self = listed.findLast((p) => p.Dir === dir && !p.ForTest && !p.ImportPath.endsWith('.test'));
    return this.index.all(dir, self?.ImportPath ?? '', () => this.everything(dir)).catch(() => []);
  }

  private edits(file: string, open: Map<string, string>, question: { Add?: string[]; Remove?: string[]; Importable?: object[] }) {
    return this.ask<{ edits?: Record<string, TextEdit>; edit?: TextEdit }>(file, open, { Action: 'imports', ...question });
  }

  /** Corrections pour « undefined: nom » suivi de « .membre ». */
  async importFixes(file: string, open: Map<string, string>, name: string, member: string): Promise<{ path: string; edit: TextEdit }[]> {
    const packages = (await this.index.named(await this.importable(file, open), name, member ? [member] : [])).slice(0, 8);
    if (!packages.length) return [];
    const { edits } = await this.edits(file, open, { Add: packages.map((p) => p.Path), Importable: packages.map(brief) });
    return packages.flatMap((p) => (edits?.[p.Path] ? [{ path: p.Path, edit: edits[p.Path] }] : []));
  }

  /** `key` : l'import tel qu'il est écrit, « "os" » ou « nom "chemin" ». */
  async removeImport(file: string, open: Map<string, string>, key: string): Promise<TextEdit | undefined> {
    return (await this.edits(file, open, { Remove: [key] })).edit;
  }

  /** Ajoute les imports manquants et retire les inutiles ; `doubts` : noms que plusieurs paquets portent. */
  async organize(file: string, open: Map<string, string>): Promise<{ edit?: TextEdit; doubts: string[] }> {
    const [need, list] = await Promise.all([
      this.ask<{ unresolved?: { name: string; members: string[] }[]; unused?: string[]; error?: string }>(file, open, { Action: 'organize' }),
      this.importable(file, open),
    ]);
    if (need.error) throw new Error(need.error);
    const add: Importable[] = [];
    const doubts: string[] = [];
    for (const { name, members } of need.unresolved ?? []) {
      const found = await this.index.named(list, name, members);
      const best = found.filter((p) => p.Rank === found[0].Rank);
      if (best.length === 1) add.push(best[0]);
      else if (best.length) doubts.push(`${name} (${best.map((p) => p.Path).join(', ')})`);
    }
    if (!add.length && !need.unused?.length) return { doubts };
    return { edit: (await this.edits(file, open, { Add: add.map((p) => p.Path), Remove: need.unused, Importable: list.map(brief) })).edit, doubts };
  }

  // ---- génération ----
  /** Squelette de test de la fonction sous le curseur. */
  generateTest(file: string, offset: number, open: Map<string, string>): Promise<Generated> {
    return this.ask(file, open, { Action: 'test', Offset: offset });
  }

  /** Interfaces du projet, des paquets importés par le fichier et des paquets courants. */
  async interfaces(file: string, open: Map<string, string>): Promise<GoInterface[]> {
    const dir = dirname(file);
    const own = await this.list(dir, targets(dir, [file]), open);
    const self = own.findLast((p) => p.Dir === dir && !p.ForTest && !p.ImportPath.endsWith('.test'));
    if (!self) return [];
    const whole = self.Module ? await this.everything(dir) : [];
    const project = whole.length ? (await this.list(dir, whole, new Map())).filter((p) => p.Module?.Main && !p.ForTest && !/\.test$|_test$/.test(p.ImportPath)).map((p) => p.ImportPath) : [];
    const imported = (self.Imports ?? []).filter((p) => p !== 'C' && p !== 'unsafe').map((p) => self.ImportMap?.[p] ?? p);
    const paths = [...new Set([...project, ...imported, ...USUAL_PACKAGES])].filter((p) => p !== self.ImportPath && visible(p, self.ImportPath));
    const { interfaces, error } = await this.ask<{ interfaces?: GoInterface[]; error?: string }>(file, open, { Action: 'interfaces', Add: paths }, [...whole, ...USUAL_PACKAGES]);
    if (error) throw new Error(error);
    return interfaces ?? [];
  }

  /** Ajoute au type sous le curseur, ou à `type`, les méthodes qui lui manquent. */
  implement(file: string, target: { offset?: number; type?: string }, wanted: { name: string; path: string }, open: Map<string, string>): Promise<Generated> {
    const path = wanted.path ? [wanted.path] : [];
    return this.ask(file, open, { Action: 'implement', Offset: target.offset ?? 0, Type: target.type, NewName: wanted.name, Add: path }, path);
  }

  /** `root` : dossier ouvert. Références et renommage portent sur tous ses modules, tests compris. */
  async navigate(action: NavigateAction, file: string, offset: number, open: Map<string, string>, root: string, newName?: string): Promise<Answer> {
    const dir = dirname(file);
    const ask = async (request: object): Promise<Answer> => {
      const r = await exec(await this.helper(dir), [], { input: JSON.stringify({ Action: action, File: file, Offset: offset, Root: root, NewName: newName, Overlay: Object.fromEntries(open), ...request }), signal: this.signal });
      if (r.code !== 0) throw new Error(tr`Analyse Go : ${r.stderr.trim().split('\n')[0]}`);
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
    const dirs = r.code === 0 ? r.stdout.split(/\r?\n/).filter(isAbsolute).map(slash) : [];
    return dirs.length ? dirs.map((d) => join(d, '...')) : ['.'];
  }
}

const abs = (p: Listed, names: (string[] | undefined)[]) => names.flatMap((n) => n ?? []).map((f) => join(p.Dir, f));

/** Mise en forme par gofmt, réduite aux lignes qui changent : le curseur et les points d'arrêt restent en place. */
export async function format(go: string, file: string, text: string, signal?: AbortSignal): Promise<TextEdit[]> {
  const r = await exec(gofmt(go), [], { ...goOptions(dirname(file), signal), input: text });
  if (r.code !== 0) throw new Error(r.stderr.replaceAll('<standard input>', tr`ligne`).trim().split('\n')[0]);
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

const brief = ({ Name, Path, Std }: Importable) => ({ Name, Path, Std });

/** Applique une modification à un texte. */
export function apply(text: string, edit: TextEdit): string {
  const bytes = Buffer.from(text);
  return bytes.subarray(0, byteOffset(text, edit.range.start)).toString() + edit.newText + bytes.subarray(byteOffset(text, edit.range.end)).toString();
}

/** Position LSP (UTF-16) vers décalage en octets. */
export function byteOffset(text: string, position: { line: number; character: number }): number {
  let start = 0;
  for (let i = 0; i < position.line; i++) start = text.indexOf('\n', start) + 1;
  return Buffer.byteLength(text.slice(0, start + position.character));
}
