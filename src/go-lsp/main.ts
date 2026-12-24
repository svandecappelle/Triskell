/** Serveur de langage Go minimal : erreurs et complétion, quand gopls n'est pas installé. */
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodeMessage, MessageDecoder } from '../shared/framing';
import { RpcClient } from '../shared/rpc';
import { checkPackage } from './check';
import { byteOffset, Completer } from './complete';

const [, , go, helperSource] = process.argv;
const rpc = new RpcClient((msg) => process.stdout.write(encodeMessage(msg)));
const docs = new Map<string, { uri: string; text: string }>();
const stopping = new AbortController();
const completer = new Completer(go, helperSource, stopping.signal);

const timers = new Map<string, NodeJS.Timeout>();
const running = new Set<string>();
const again = new Set<string>();

function schedule(dir: string, delay: number): void {
  clearTimeout(timers.get(dir));
  timers.set(dir, setTimeout(() => void run(dir), delay));
}
const scheduleAll = () => new Set([...docs.keys()].map(dirname)).forEach((d) => schedule(d, 100));

/** Une seule vérification à la fois par paquet ; un résultat dépassé par la frappe n'est pas publié. */
async function run(dir: string): Promise<void> {
  if (running.has(dir)) return void again.add(dir);
  running.add(dir);
  const texts = new Map([...docs].map(([f, d]) => [f, d.text]));
  try {
    for (const [file, diagnostics] of await checkPackage(go, dir, texts, stopping.signal)) {
      const doc = docs.get(file);
      if (doc && doc.text === texts.get(file)) rpc.notify('textDocument/publishDiagnostics', { uri: doc.uri, diagnostics });
    }
  } catch (e) {
    if (!stopping.signal.aborted) rpc.notify('window/logMessage', { type: 1, message: String(e) });
  } finally {
    running.delete(dir);
    if (again.delete(dir)) schedule(dir, 0);
  }
}

rpc.on('initialize', () => ({ capabilities: { textDocumentSync: { openClose: true, change: 1, save: true }, completionProvider: { triggerCharacters: ['.'] } }, serverInfo: { name: 'triskell-go' } }));
rpc.on('textDocument/didOpen', ({ textDocument: { uri, text } }) => {
  const file = fileURLToPath(uri);
  docs.set(file, { uri, text });
  schedule(dirname(file), 50);
  // Prépare la première complétion ; un échec sera signalé quand elle sera demandée.
  completer.helper(dirname(file)).catch(() => {});
});
rpc.on('textDocument/didChange', ({ textDocument: { uri }, contentChanges }) => {
  const file = fileURLToPath(uri);
  docs.set(file, { uri, text: contentChanges.at(-1).text });
  schedule(dirname(file), 400);
});
rpc.on('textDocument/didClose', ({ textDocument: { uri } }) => {
  docs.delete(fileURLToPath(uri));
  rpc.notify('textDocument/publishDiagnostics', { uri, diagnostics: [] });
});
// Un paquet modifié peut casser ceux qui l'importent.
const changed = () => {
  completer.invalidate();
  scheduleAll();
};
rpc.on('textDocument/didSave', changed);
rpc.on('workspace/didChangeWatchedFiles', changed);
rpc.on('textDocument/completion', async ({ textDocument: { uri }, position }) => {
  const file = fileURLToPath(uri);
  const doc = docs.get(file);
  if (!doc) return [];
  try {
    return await completer.complete(file, byteOffset(doc.text, position), new Map([...docs].map(([f, d]) => [f, d.text])));
  } catch (e) {
    if (!stopping.signal.aborted) rpc.notify('window/logMessage', { type: 1, message: String(e) });
    throw e;
  }
});
rpc.on('shutdown', () => null);

function stop(): void {
  stopping.abort();
  // Laisse la vérification en cours effacer son dossier temporaire.
  setTimeout(() => process.exit(0), 200);
}
rpc.on('exit', stop);
const decoder = new MessageDecoder((msg) => void rpc.receive(msg));
process.stdin.on('data', (d: Buffer) => decoder.push(d));
process.stdin.on('end', stop);
process.on('SIGTERM', stop);
