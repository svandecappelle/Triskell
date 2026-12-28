import { type FSWatcher, watch } from 'node:fs';
import { mkdir, readdir, readFile, rename, stat, writeFile, access } from 'node:fs/promises';
import { type FileHits, fingerprint, findHits, matcher, type SearchOptions, type SearchResult } from '../shared/search';
import type { Entry, FileData } from '../shared/types';
import { dirname, join, matchesGlob, relative, isAbsolute, slash } from './paths';

export const IGNORED = new Set(['.git', 'node_modules', '__pycache__', '.venv', 'venv', '.mypy_cache', '.pytest_cache', '.ruff_cache', 'blib']);
const MAX_SIZE = 20 << 20;

export async function listDir(path: string): Promise<Entry[]> {
  const entries = await readdir(path, { withFileTypes: true });
  const out = await Promise.all(
    entries
      .filter((e) => e.name !== '.git')
      .map(async (e) => {
        const full = join(path, e.name);
        const dir = e.isSymbolicLink() ? await stat(full).then((s) => s.isDirectory(), () => false) : e.isDirectory();
        return { name: e.name, path: full, dir };
      }),
  );
  return out.sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name));
}

export async function readText(path: string): Promise<FileData> {
  const info = await stat(path);
  if (!info.isFile()) throw new Error('Ce n’est pas un fichier');
  if (info.size > MAX_SIZE) throw new Error('Fichier trop volumineux (plus de 20 Mo)');
  const data = await readFile(path);
  if (data.subarray(0, 8000).includes(0)) throw new Error('Fichier binaire : affichage impossible');
  // Refuser plutôt que d'abîmer un fichier latin-1 à l'enregistrement.
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data);
  } catch {
    throw new Error('Encodage non pris en charge : seul UTF-8 est accepté');
  }
  return { text, mtime: info.mtimeMs };
}

/** `expected` : date de la version connue de l'éditeur, pour ne pas écraser une modification externe. */
export async function writeText(path: string, text: string, expected?: number): Promise<number> {
  if (expected !== undefined) {
    const current = await stat(path).then((s) => s.mtimeMs, () => undefined);
    if (current !== undefined && current !== expected) throw new Error('CONFLICT');
  }
  await writeFile(path, text);
  return (await stat(path)).mtimeMs;
}

const exists = (path: string) => access(path).then(() => true, () => false);

export async function create(path: string, dir: boolean): Promise<void> {
  if (await exists(path)) throw new Error('Ce nom existe déjà');
  if (dir) await mkdir(path, { recursive: true });
  else {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, '', { flag: 'wx' });
  }
}

export async function move(from: string, to: string): Promise<void> {
  if (await exists(to)) throw new Error('Ce nom existe déjà');
  await rename(from, to);
}

export async function* walk(root: string): AsyncGenerator<string> {
  const todo = [root];
  while (todo.length) {
    const dir = todo.pop()!;
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      if (e.isDirectory()) {
        if (!IGNORED.has(e.name)) todo.push(join(dir, e.name));
      } else if (e.isFile()) yield join(dir, e.name);
    }
  }
}

export async function allFiles(root: string, limit = 50_000): Promise<string[]> {
  const out: string[] = [];
  for await (const f of walk(root)) {
    out.push(f);
    if (out.length >= limit) break;
  }
  return out;
}

export const MAX_HITS = 5000;

/** Filtre de fichiers : sans « / », un motif vaut dans tous les dossiers ; « ! » exclut. */
export function fileFilter(patterns: string): (path: string) => boolean {
  const list = patterns.split(',').map((p) => p.trim()).filter(Boolean).map((p) => {
    const not = p.startsWith('!');
    let glob = p.slice(not ? 1 : 0).replace(/^\.?\//, '');
    const folder = glob.endsWith('/');
    if (folder) glob = glob.slice(0, -1);
    if (!glob.includes('/')) glob = `**/${glob}`;
    // Un nom de dossier vaut pour tout ce qu'il contient.
    return { not, test: (path: string) => (!folder && matchesGlob(path, glob)) || matchesGlob(path, `${glob}/**`) };
  });
  const wanted = list.filter((p) => !p.not);
  return (path) => (!wanted.length || wanted.some((p) => p.test(path))) && !list.some((p) => p.not && p.test(path));
}

/** Reconnaît les chemins à laisser de côté : fichiers, ou dossiers terminés par « / ». */
export function skipper(skip: string[]): (path: string) => boolean {
  const skipped = new Set(skip);
  return (path) => {
    if (!skipped.size) return false;
    if (skipped.has(path)) return true;
    for (let i = path.indexOf('/'); i >= 0; i = path.indexOf('/', i + 1)) if (skipped.has(path.slice(0, i + 1))) return true;
    return false;
  };
}

/** `unsaved` : texte des fichiers modifiés dans l'éditeur ; `skip` : fichiers et dossiers (terminés par « / ») à laisser de côté. */
export async function search(root: string, query: string, options: SearchOptions, unsaved: Record<string, string> = {}, skip: string[] = [], limit = MAX_HITS): Promise<SearchResult> {
  const files: FileHits[] = [];
  if (!query) return { files, truncated: false };
  const re = matcher(query, options);
  const wanted = fileFilter(options.files);
  const isSkipped = skipper(skip);
  let count = 0;
  for await (const path of walk(root)) {
    const name = relative(root, path);
    if (!wanted(name) || isSkipped(name)) continue;
    let text = Object.hasOwn(unsaved, path) ? unsaved[path] : undefined;
    if (text === undefined) {
      const info = await stat(path).catch(() => null);
      if (!info || info.size > 2 << 20) continue;
      const data = await readFile(path).catch(() => null);
      if (!data || data.subarray(0, 8000).includes(0)) continue;
      text = data.toString('utf8');
    }
    const hits = findHits(text, re, limit + 1 - count);
    if (!hits.length) continue;
    count += hits.length;
    if (count > limit) hits.pop();
    if (hits.length) files.push({ path, hash: fingerprint(text), hits });
    if (count > limit) return { files, truncated: true };
  }
  files.sort((a, b) => a.path.localeCompare(b.path));
  return { files, truncated: false };
}

/** Surveillance récursive, regroupée pour absorber les rafales (git checkout, go build…). */
export function watchTree(root: string, onChange: (paths: string[]) => void): () => void {
  let pending = new Set<string>();
  let timer: NodeJS.Timeout | undefined;
  let watcher: FSWatcher | undefined;
  try {
    watcher = watch(root, { recursive: true }, (_type, name) => {
      if (!name) return;
      const parts = slash(name).split('/');
      // De .git, seuls HEAD et l'index intéressent la vue Git.
      if (parts[0] === '.git' ? !/^(HEAD|index)$/.test(parts[1] ?? '') || parts.length > 2 : parts.some((p) => IGNORED.has(p))) return;
      pending.add(join(root, name));
      timer ??= setTimeout(() => {
        const paths = [...pending];
        pending = new Set();
        timer = undefined;
        onChange(paths);
      }, 250);
    });
    watcher.on('error', () => {});
  } catch {
    // Limite inotify atteinte : l'IDE reste utilisable, sans rafraîchissement automatique.
  }
  return () => {
    clearTimeout(timer);
    watcher?.close();
  };
}

export function isInside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel === '' || (!rel.startsWith('../') && rel !== '..' && !isAbsolute(rel));
}
