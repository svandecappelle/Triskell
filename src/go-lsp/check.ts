/** Erreurs Go obtenues du seul outil `go` : syntaxe, références introuvables, types, imports. */
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import type { Diagnostic } from 'vscode-languageserver-protocol';
import { exec, type ExecResult } from '../main/exec';
import { walk } from '../main/files';
import { basename, dirname, exe, join, native, relative, resolve, slash, tmpdir } from '../main/paths';
import { tr } from '../shared/i18n';

export interface GoError {
  file: string;
  line: number;
  column: number;
  message: string;
}

/** « fichier:ligne:colonne: message », suivi de lignes indentées. Les autres lignes sont ignorées. */
export function parseErrors(text: string, dir: string): GoError[] {
  const out: GoError[] = [];
  for (const line of text.split('\n')) {
    const m = /^(.+?\.go):(\d+)(?::(\d+))?: (.+)$/.exec(line);
    if (m) out.push({ file: resolve(dir, m[1]), line: Number(m[2]), column: Number(m[3] ?? 1), message: m[4] });
    else if (out.length && /^\s+\S/.test(line)) out[out.length - 1].message += `\n${line.trim()}`;
  }
  return out;
}

/** Go compte les colonnes en octets, LSP en unités UTF-16. */
export function toDiagnostic(e: GoError, text: string): Diagnostic {
  const lines = text.split('\n');
  const line = Math.min(Math.max(e.line, 1), lines.length) - 1;
  const source = lines[line].replace(/\r$/, '');
  const start = Buffer.from(source).subarray(0, Math.max(e.column, 1) - 1).toString().length;
  const rest = source.slice(start);
  // « undefined: fmt.Printn » pointe sur Printn ou sur fmt : on souligne l'expression entière.
  const word = /^"[^"]*"|^[\p{L}\p{N}_]+(?:\.[\p{L}\p{N}_]+)*/u.exec(rest)?.[0].length ?? 1;
  return { range: { start: { line, character: start }, end: { line, character: start + word } }, message: e.message, severity: 1, source: 'go' };
}

export const inModule = (dir: string): boolean => existsSync(join(dir, 'go.mod')) || (dirname(dir) !== dir && inModule(dirname(dir)));

/** Objets JSON mis bout à bout par `go list -json`. */
export function parseStream(text: string): any[] {
  const body = text.trim();
  // Les objets imbriqués sont indentés : « }\n{ » ne sépare que ceux du premier niveau.
  return body ? JSON.parse(`[${body.replaceAll('}\n{', '},{')}]`) : [];
}

/** GOPROXY=off : l'analyse ne télécharge rien et ne reste pas bloquée sur un proxy muet. */
export const goOptions = (dir: string, signal?: AbortSignal) => ({ cwd: dir, env: { PWD: dir, GOPROXY: 'off' } as NodeJS.ProcessEnv, signal });

/** Hors module, chaque fichier est un programme indépendant. */
export const targets = (dir: string, files: string[]) => (inModule(dir) || process.env.GO111MODULE === 'off' ? ['.'] : files.map((f) => basename(f)));

/** Présente à `go` le texte non enregistré, par des copies temporaires. */
export async function withOverlay<T>(open: Map<string, string>, use: (overlay: string, replace: Record<string, string>) => Promise<T>): Promise<T> {
  const temp = mkdtempSync(join(tmpdir(), 'triskell-go-'));
  try {
    const Replace: Record<string, string> = {};
    [...open].forEach(([file, text], i) => writeFileSync((Replace[file] = join(temp, `${i}.go`)), text));
    const overlay = join(temp, 'overlay.json');
    writeFileSync(overlay, JSON.stringify({ Replace }));
    return await use(overlay, Replace);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

/** Le compilateur cite les copies temporaires, en chemin absolu ou relatif, avec les séparateurs du système. */
const originals = (replace: Record<string, string>, dir: string) => {
  const parent = dirname(dir);
  return (text: string) => Object.entries(replace).reduce((all, [file, copy]) => {
    // Dans un dossier à la racine du disque, `go` abrège « C:\Temp » en « ..Temp ».
    const short = parent.endsWith('/') && copy.startsWith(parent) ? `..${copy.slice(parent.length)}` : copy;
    return [copy, short, relative(dir, copy)].flatMap((n) => [n, native(n)]).reduce((t, name, i) => t.replaceAll(name, i < 4 ? file : relative(dir, file)), all);
  }, text);
};

/** gofmt voisin de `go`, ou du programme vers lequel ce lien mène (/usr/bin/go), ou celui du PATH. */
export function gofmt(go: string): string {
  const beside = (path: string) => join(dirname(path), exe('gofmt'));
  if (existsSync(beside(go))) return beside(go);
  try {
    const real = beside(slash(realpathSync(go)));
    if (existsSync(real)) return real;
  } catch {
    // `go` a disparu : son lancement l'expliquera.
  }
  return 'gofmt';
}

/** Réponse de `go` quand un module cité dans go.mod manque sur la machine : GOPROXY=off vient de goOptions, pas de l'utilisateur. */
const NOT_DOWNLOADED = /(?:module lookup|checksum database lookup) disabled by GOPROXY=off/;
export const MISSING_MODULE = tr`Module pas encore téléchargé : lancez la commande « Go : télécharger les dépendances »`;

/** Erreurs placées dans un fichier, et celles qui concernent tout le paquet ou le module. */
function readErrors(results: ExecResult[], original: (text: string) => string, dir: string, onMissing?: () => void) {
  const errors: GoError[] = [];
  const general = new Set<string>();
  const clear = (text: string) => {
    if (!NOT_DOWNLOADED.test(text)) return text;
    onMissing?.();
    return MISSING_MODULE;
  };
  for (const r of results) {
    if (r.code !== 0 && !r.stdout.trim()) general.add(clear(original(r.stderr).trim()));
    for (const p of parseStream(r.stdout)) {
      for (const e of [p.Error, ...(p.DepsErrors ?? [])]) {
        if (!e) continue;
        const text = clear(e.Err);
        const found = parseErrors(original(e.Pos ? `${e.Pos}: ${text}` : text), dir);
        if (found.length) errors.push(...found);
        else general.add(original(text).trim());
      }
    }
  }
  return { errors, general };
}

/**
 * Vérifie tous les paquets des modules du dossier ouvert, tests compris.
 * Rend les diagnostics par fichier ; ce qui n'a pas de place précise va au go.mod.
 * `onMissing` : des modules restent à télécharger.
 */
export async function checkProject(go: string, root: string, open: Map<string, string>, signal?: AbortSignal, onMissing?: () => void): Promise<Map<string, Diagnostic[]>> {
  const modules: string[] = [];
  for await (const f of walk(root)) if (basename(f) === 'go.mod') modules.push(dirname(f));
  // Dossier ouvert à l'intérieur d'un module.
  if (!modules.includes(root) && inModule(root)) modules.unshift(root);
  const out = new Map<string, Map<string, Diagnostic>>();
  const add = (file: string, d: Diagnostic) => {
    if (!out.has(file)) out.set(file, new Map());
    out.get(file)!.set(`${d.range.start.line}:${d.range.start.character}:${d.message}`, d);
  };
  await withOverlay(open, async (overlay, Replace) => {
    for (const dir of modules) {
      const original = originals(Replace, dir);
      const r = await exec(go, ['list', '-e', '-test', '-export', '-gcflags=-e', '-overlay', overlay, '-json=Error,DepsErrors', './...'], goOptions(dir, signal));
      if (signal?.aborted) return;
      const { errors, general } = readErrors([r], original, dir, onMissing);
      const texts = new Map<string, string>();
      for (const e of errors) {
        if (!e.file.startsWith(`${root}/`)) continue;
        if (!texts.has(e.file)) texts.set(e.file, open.get(e.file) ?? (await readFile(e.file, 'utf8').catch(() => '')));
        add(e.file, toDiagnostic(e, texts.get(e.file)!));
      }
      const mod = join(dir, 'go.mod');
      for (const message of general) if (message && !/matched no packages/.test(message)) add(mod, { ...toDiagnostic({ file: mod, line: 1, column: 1, message }, 'module'), severity: 2 });
    }
  });
  return new Map([...out].map(([f, d]) => [f, [...d.values()]]));
}

/**
 * Vérifie le paquet d'un dossier, tests compris, avec le texte non enregistré des fichiers ouverts.
 * Rend les diagnostics de chaque fichier ouvert de ce dossier.
 */
export async function checkPackage(go: string, dir: string, open: Map<string, string>, signal?: AbortSignal): Promise<Map<string, Diagnostic[]>> {
  const mine = [...open].filter(([f]) => dirname(f) === dir);
  return withOverlay(open, async (overlay, Replace) => {
    const options = goOptions(dir, signal);
    const list = Promise.all(targets(dir, mine.map(([f]) => f)).map((t) =>
      exec(go, ['list', '-e', '-test', '-export', '-gcflags=-e', '-overlay', overlay, '-json=Error,DepsErrors', t], options)));
    // Un import introuvable empêche la compilation : gofmt garde la main sur la syntaxe.
    const syntax = Promise.all(mine.map(async ([file, input]) => {
      // Sans gofmt, `go list` signale déjà l'essentiel.
      const r = await exec(gofmt(go), ['-e'], { ...options, input }).catch(() => ({ stderr: '' }));
      return parseErrors(r.stderr.replaceAll('<standard input>', file), dir);
    }));
    const original = originals(Replace, dir);
    const { errors, general } = readErrors(await list, original, dir);
    for (const list of await syntax) {
      for (const e of list) if (!errors.some((x) => x.file === e.file && /^syntax error/.test(x.message))) errors.push({ ...e, message: `syntax error: ${e.message}` });
    }
    const elsewhere = errors.find((e) => dirname(e.file) !== dir);
    if (elsewhere) general.add(tr`Vérification incomplète, erreur dans ${elsewhere.file}:${elsewhere.line} : ${elsewhere.message}`);
    return new Map(mine.map(([file, text]) => {
      const own = new Map(errors.filter((e) => e.file === file).map((e) => [`${e.line}:${e.column}:${e.message}`, toDiagnostic(e, text)]));
      const packageLine = Math.max(text.split('\n').findIndex((l) => l.startsWith('package ')), 0) + 1;
      const rest = [...general].filter(Boolean).map((message) => ({ ...toDiagnostic({ file, line: packageLine, column: 1, message }, text), severity: 2 as const }));
      return [file, [...own.values(), ...rest]];
    }));
  });
}
