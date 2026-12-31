/** golangci-lint vu comme un serveur de langage : vérifie le projet à l'ouverture, puis après chaque enregistrement. */
import { setPriority } from 'node:os';
import type { Diagnostic } from 'vscode-languageserver-protocol';
import { delimiter, fileURLToPath, pathToFileURL, slash } from '../main/paths';
import { encodeMessage, MessageDecoder } from '../shared/framing';
import { RpcClient } from '../shared/rpc';
import { actionsOf, lint } from './lint';
import { tr } from '../shared/i18n';

const [, , tool, goDir] = process.argv;
const rpc = new RpcClient((msg) => process.stdout.write(encodeMessage(msg)));
const docs = new Map<string, { uri: string; text: string }>();
const stopping = new AbortController();
let root = slash(process.cwd());
let extra: string[] = [];
let reported = new Map<string, Diagnostic[]>();
/** Texte vérifié de chaque fichier signalé : les corrections ne valent que pour lui. */
const clean = new Map<string, string>();
let told = '';

// L'analyse occupe tous les cœurs : la frappe et la complétion passent avant.
try {
  setPriority(10);
} catch {}

let timer: NodeJS.Timeout | undefined;
let running = false;
let runs = 0;
let again = false;
function schedule(delay: number): void {
  clearTimeout(timer);
  timer = setTimeout(() => void run(), delay);
}
async function run(): Promise<void> {
  if (running) return void (again = true);
  running = true;
  const token = `lint-${++runs}`;
  rpc.notify('$/progress', { token, value: { kind: 'begin', title: tr`Vérification du projet` } });
  try {
    const { files, skipped, problems } = await lint(tool, { PATH: `${goDir}${delimiter}${process.env.PATH}` }, root, extra, stopping.signal);
    if (stopping.signal.aborted) return;
    const next = new Map([...files].map(([f, r]) => [f, r.diagnostics]));
    for (const [f, d] of reported) if (!next.has(f) && skipped.some((dir) => f.startsWith(`${dir}/`))) next.set(f, d);
    for (const f of new Set([...reported.keys(), ...next.keys()])) {
      const doc = docs.get(f);
      const checked = files.get(f)?.text;
      // Texte changé depuis : les positions seraient fausses. L'enregistrement relancera la vérification.
      if (doc && checked !== undefined && doc.text.replaceAll('\r\n', '\n') !== checked.replaceAll('\r\n', '\n')) {
        next.set(f, reported.get(f) ?? []);
        continue;
      }
      if (checked !== undefined) clean.set(f, checked);
      rpc.notify('textDocument/publishDiagnostics', { uri: doc?.uri ?? pathToFileURL(f).toString(), diagnostics: next.get(f) ?? [] });
    }
    reported = next;
    const message = problems.join('\n');
    // Dit une fois, pas à chaque enregistrement.
    if (message && message !== told) rpc.notify('window/showMessage', { type: 1, message });
    told = message;
  } catch (e) {
    if (!stopping.signal.aborted) rpc.notify('window/logMessage', { type: 1, message: String(e) });
  } finally {
    rpc.notify('$/progress', { token, value: { kind: 'end' } });
    running = false;
    if (again) {
      again = false;
      schedule(300);
    }
  }
}

rpc.on('initialize', ({ rootPath, initializationOptions }) => {
  root = slash(rootPath || root);
  const args = initializationOptions?.args;
  extra = Array.isArray(args) ? args.map(String) : [];
  return { capabilities: { textDocumentSync: { openClose: true, change: 1, save: true }, codeActionProvider: { codeActionKinds: ['quickfix'] } }, serverInfo: { name: 'golangci-lint' } };
});
rpc.on('initialized', () => schedule(0));
rpc.on('textDocument/didOpen', ({ textDocument: { uri, text } }) => void docs.set(fileURLToPath(uri), { uri, text }));
rpc.on('textDocument/didChange', ({ textDocument: { uri }, contentChanges }) => void docs.set(fileURLToPath(uri), { uri, text: contentChanges.at(-1).text }));
rpc.on('textDocument/didClose', ({ textDocument: { uri } }) => void docs.delete(fileURLToPath(uri)));
rpc.on('textDocument/didSave', () => schedule(500));
rpc.on('workspace/didChangeWatchedFiles', ({ changes }) => {
  if (changes.some((c: { uri: string }) => /\.go$|\/go\.(?:mod|sum|work)$|\/\.golangci\.\w+$/.test(c.uri))) schedule(500);
});
rpc.on('textDocument/codeAction', ({ textDocument: { uri }, context }) => {
  if (context.only && !context.only.some((o: string) => 'quickfix'.startsWith(o))) return [];
  const file = fileURLToPath(uri);
  const own = reported.get(file) ?? [];
  const text = docs.get(file)?.text;
  if (text === undefined || text !== clean.get(file)) return [];
  const asked = new Set(context.diagnostics.map((d: Diagnostic) => JSON.stringify([d.range, d.message])));
  return actionsOf(uri, own.filter((d) => asked.has(JSON.stringify([d.range, d.message]))));
});
rpc.on('shutdown', () => null);

function stop(): void {
  stopping.abort();
  setTimeout(() => process.exit(0), 200);
}
rpc.on('exit', stop);
const decoder = new MessageDecoder((msg) => void rpc.receive(msg));
process.stdin.on('data', (d: Buffer) => decoder.push(d));
process.stdin.on('end', stop);
process.on('SIGTERM', stop);
