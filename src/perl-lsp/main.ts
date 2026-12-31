/** Complète PerlNavigator, qui ne propose ni références ni renommage. */
import { readFile, stat } from 'node:fs/promises';
import { allFiles, skipper } from '../main/files';
import { ignored } from '../main/git';
import { fileURLToPath, pathToFileURL, relative } from '../main/paths';
import { DEPENDENCY } from '../main/symbols';
import { encodeMessage, MessageDecoder } from '../shared/framing';
import { RpcClient } from '../shared/rpc';
import { type Place, Project } from './project';
import { type Scan, scan } from './scan';
import { tr } from '../shared/i18n';

interface Source {
  version: string;
  text: string;
  scan: Scan;
  /** Écrit en latin-1 : lisible, mais l'éditeur ne sait pas l'enregistrer. */
  foreign: boolean;
}
const MAX_SIZE = 2 << 20;
const BATCH = 64;

const rpc = new RpcClient((msg) => process.stdout.write(encodeMessage(msg)));
const docs = new Map<string, { uri: string; text: string }>();
let known = new Map<string, Source | null>();
let root = process.cwd();

rpc.on('initialize', ({ rootPath }) => {
  root = rootPath || root;
  return { capabilities: { textDocumentSync: { openClose: true, change: 1 }, referencesProvider: true, renameProvider: true }, serverInfo: { name: 'triskell-perl' } };
});
rpc.on('textDocument/didOpen', ({ textDocument: { uri, text } }) => void docs.set(fileURLToPath(uri), { uri, text }));
rpc.on('textDocument/didChange', ({ textDocument: { uri }, contentChanges }) => void docs.set(fileURLToPath(uri), { uri, text: contentChanges.at(-1).text }));
rpc.on('textDocument/didClose', ({ textDocument: { uri } }) => void docs.delete(fileURLToPath(uri)));

async function read(path: string): Promise<Source | null> {
  const named = /\.(?:p[lm]|t|psgi|cgi|PL)$/.test(path);
  // Sans extension, seuls comptent les scripts qui commencent par « #!…perl ».
  if (!named && /\.\w+$/.test(path)) return null;
  const info = await stat(path).catch(() => null);
  if (!info || info.size > MAX_SIZE) return null;
  const version = `${info.mtimeMs} ${info.size}`;
  const cached = known.get(path);
  if (cached?.version === version) return cached;
  const data = await readFile(path).catch(() => null);
  if (!data || (!named && !/^#!.*perl/.test(data.subarray(0, 100).toString('latin1')))) return null;
  let text: string;
  let foreign = false;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data);
  } catch {
    text = data.toString('latin1');
    foreign = true;
  }
  return { version, text, scan: scan(text), foreign };
}

/** Projet à jour, texte non enregistré compris. */
async function project(): Promise<{ project: Project; texts: Map<string, string> }> {
  const skipped = skipper(await ignored(root));
  const files = (await allFiles(root)).filter((p) => !DEPENDENCY.test(relative(root, p)) && !skipped(relative(root, p)) && !docs.has(p));
  const next: typeof known = new Map();
  for (let i = 0; i < files.length; i += BATCH) {
    const batch = files.slice(i, i + BATCH);
    (await Promise.all(batch.map(read))).forEach((s, j) => s && next.set(batch[j], s));
  }
  for (const [path, { text }] of docs) {
    const cached = known.get(path);
    next.set(path, cached?.text === text ? cached : { version: '', text, scan: scan(text), foreign: false });
  }
  known = next;
  const list = [...next].map(([path, s]) => [path, s!.text, s!.scan] as [string, string, Scan]);
  return { project: new Project(list), texts: new Map(list.map(([p, t]) => [p, t])) };
}

const lineStarts = (text: string) => {
  const starts = [0];
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) starts.push(i + 1);
  return starts;
};
/** Positions LSP d'une série de places, fichier par fichier. */
function locator(texts: Map<string, string>) {
  const cache = new Map<string, number[]>();
  const at = (path: string, offset: number) => {
    if (!cache.has(path)) cache.set(path, lineStarts(texts.get(path)!));
    const starts = cache.get(path)!;
    let low = 0;
    let high = starts.length;
    while (high - low > 1) {
      const middle = (low + high) >> 1;
      if (starts[middle] <= offset) low = middle;
      else high = middle;
    }
    return { line: low, character: offset - starts[low] };
  };
  return (p: Place) => ({ start: at(p.path, p.start), end: at(p.path, p.end) });
}
const offsetOf = (text: string, position: { line: number; character: number }) => (lineStarts(text)[position.line] ?? text.length) + position.character;
const uriOf = (path: string) => docs.get(path)?.uri ?? pathToFileURL(path).toString();

rpc.on('textDocument/references', async ({ textDocument, position, context }) => {
  const path = fileURLToPath(textDocument.uri);
  const doc = docs.get(path);
  if (!doc) return [];
  const offset = offsetOf(doc.text, position);
  const { project: all, texts } = await project();
  const range = locator(texts);
  return all.references(path, offset).filter((p) => context?.includeDeclaration !== false || !p.decl).map((p) => ({ uri: uriOf(p.path), range: range(p) }));
});

rpc.on('textDocument/rename', async ({ textDocument, position, newName }) => {
  const path = fileURLToPath(textDocument.uri);
  const doc = docs.get(path);
  if (!doc) return null;
  const { project: all, texts } = await project();
  const range = locator(texts);
  const { places, warnings } = all.rename(path, offsetOf(texts.get(path)!, position), newName.trim(), texts, (p) => `${relative(root, p.path)}:${range(p).start.line + 1}`);
  const foreign = places.find((p) => known.get(p.path)?.foreign);
  if (foreign) throw new Error(tr`${relative(root, foreign.path)} n’est pas en UTF-8 : renommage impossible sans l’abîmer`);
  // Les positions ne valent que pour le texte analysé.
  if ([...docs].some(([p, d]) => texts.get(p) !== d.text)) throw new Error(tr`Le texte a changé pendant le renommage : recommencez`);
  const changes: Record<string, object[]> = {};
  for (const p of places) (changes[uriOf(p.path)] ??= []).push({ range: range(p), newText: newName.trim().replace(/^[$@%]/, '') });
  for (const message of warnings) rpc.notify('window/showMessage', { type: 2, message });
  return { changes };
});
rpc.on('shutdown', () => null);

rpc.on('exit', () => process.exit(0));
const decoder = new MessageDecoder((msg) => void rpc.receive(msg));
process.stdin.on('data', (d: Buffer) => decoder.push(d));
process.stdin.on('end', () => process.exit(0));
