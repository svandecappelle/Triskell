import { mkdir, readdir, readFile, rename, stat, writeFile, access } from 'node:fs/promises';
import { type FileHits, fingerprint, findHits, matcher, type SearchOptions, type SearchResult } from '../shared/search';
import type { Encoding } from '../shared/encoding';
import { type EditorConfig, type FileStyle, parseEditorConfig, styleFrom } from '../shared/editorconfig';
import { imageType } from '../shared/markdown';
import { PYTEST_CONFIGS, PYTEST_FILES, pytestFiles } from '../shared/pytest';
import { languageOf } from '../shared/language';
import type { Entry, FileData, Language } from '../shared/types';
import { decode, encode } from './encoding';
import { dirname, join, matchesGlob, relative, isAbsolute } from './paths';
import { tr } from '../shared/i18n';

export const IGNORED = new Set(['.git', 'node_modules', '__pycache__', '.venv', 'venv', '.mypy_cache', '.pytest_cache', '.ruff_cache', 'blib']);
const MAX_SIZE = 20 << 20;
const MAX_IMAGE = 10 << 20;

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
  if (!info.isFile()) throw new Error(tr`Ce n’est pas un fichier`);
  if (info.size > MAX_SIZE) throw new Error(tr`Fichier trop volumineux (plus de 20 Mo)`);
  const decoded = decode(await readFile(path));
  if (!decoded) throw new Error(tr`Fichier binaire : affichage impossible`);
  return { ...decoded, mtime: info.mtimeMs };
}

/** Style demandé par les « .editorconfig » du dossier du fichier et de ceux au-dessus, jusqu'à celui qui porte « root = true ». */
export async function editorConfig(path: string): Promise<FileStyle> {
  const found: { config: EditorConfig; path: string }[] = [];
  for (let dir = dirname(path), last = ''; dir !== last; last = dir, dir = dirname(dir)) {
    const text = await readFile(join(dir, '.editorconfig'), 'utf8').catch(() => null);
    if (text === null) continue;
    const config = parseEditorConfig(text);
    found.unshift({ config, path: path.slice(dir.length).replace(/^\//, '') });
    if (config.root) break;
  }
  return styleFrom(found);
}

/** Motifs des fichiers de test Python : ceux du premier fichier qui configure pytest, dans ce dossier ou au-dessus. */
export async function pytestPatterns(root: string): Promise<string[]> {
  for (let dir = root, last = ''; dir !== last; last = dir, dir = dirname(dir)) {
    for (const name of PYTEST_CONFIGS) {
      const text = await readFile(join(dir, name), 'utf8').catch(() => null);
      const found = text === null ? undefined : pytestFiles(name, text);
      if (found) return found;
    }
  }
  return PYTEST_FILES;
}

/** Image sous forme d'adresse « data: », la seule que la page accepte en dehors des siennes ; passe aussi par SSH. */
export async function readImage(path: string): Promise<string> {
  const type = imageType(path);
  if (!type) throw new Error(tr`Ce format d’image n’est pas pris en charge`);
  const info = await stat(path);
  if (!info.isFile()) throw new Error(tr`Ce n’est pas un fichier`);
  if (info.size > MAX_IMAGE) throw new Error(tr`Image trop volumineuse (plus de 10 Mo)`);
  return `data:${type};base64,${(await readFile(path)).toString('base64')}`;
}

/** `expected` : date de la version connue de l'éditeur, pour ne pas écraser une modification externe. */
export async function writeText(path: string, text: string, expected?: number, encoding?: Encoding): Promise<number> {
  const data = encode(text, encoding);
  if (expected !== undefined) {
    const current = await stat(path).then((s) => s.mtimeMs, () => undefined);
    if (current !== undefined && current !== expected) throw new Error('CONFLICT');
  }
  await writeFile(path, data);
  return (await stat(path)).mtimeMs;
}

const exists = (path: string) => access(path).then(() => true, () => false);

export async function create(path: string, dir: boolean): Promise<void> {
  if (await exists(path)) throw new Error(tr`Ce nom existe déjà`);
  if (dir) await mkdir(path, { recursive: true });
  else {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, '', { flag: 'wx' });
  }
}

export async function move(from: string, to: string): Promise<void> {
  if (await exists(to)) throw new Error(tr`Ce nom existe déjà`);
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

/**
 * Langages des fichiers du dossier, dépendances écartées. Par niveaux, le plus proche de la racine d'abord :
 * on s'arrête dès que tous sont vus, ou après `limit` fichiers.
 */
export async function languages(root: string, limit = 50_000): Promise<Language[]> {
  const found = new Set<Language>();
  const todo = [root];
  let seen = 0;
  for (const dir of todo) {
    for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      if (e.isDirectory()) {
        if (!IGNORED.has(e.name)) todo.push(join(dir, e.name));
        continue;
      }
      seen++;
      const language = languageOf(e.name);
      if (language) found.add(language);
    }
    if (found.size === 3 || seen >= limit) break;
  }
  return [...found];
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
      // Le même texte que dans l'éditeur : le remplacement en compare l'empreinte.
      text = data ? decode(data)?.text : undefined;
      if (text === undefined) continue;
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

export function isInside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel === '' || (!rel.startsWith('../') && rel !== '..' && !isAbsolute(rel));
}
