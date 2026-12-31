/** Serveur de langage Go minimal : erreurs, complétion, navigation, renommage et mise en forme, quand gopls n'est pas installé. */
import { dirname, fileURLToPath, pathToFileURL, slash } from '../main/paths';
import { encodeMessage, MessageDecoder } from '../shared/framing';
import { RpcClient } from '../shared/rpc';
import { checkPackage, checkProject } from './check';
import { Analyzer, type Answer, byteOffset, format, type NavigateAction } from './analyze';
import { tr } from '../shared/i18n';

const [, , go, helperSources] = process.argv;
const rpc = new RpcClient((msg) => process.stdout.write(encodeMessage(msg)));
const docs = new Map<string, { uri: string; text: string }>();
let root = slash(process.cwd());
const stopping = new AbortController();
const analyzer = new Analyzer(go, helperSources, stopping.signal);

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
  const seen = texts();
  try {
    for (const [file, diagnostics] of await checkPackage(go, dir, seen, stopping.signal)) {
      const doc = docs.get(file);
      if (doc && doc.text === seen.get(file)) rpc.notify('textDocument/publishDiagnostics', { uri: doc.uri, diagnostics });
    }
  } catch (e) {
    if (!stopping.signal.aborted) rpc.notify('window/logMessage', { type: 1, message: String(e) });
  } finally {
    running.delete(dir);
    if (again.delete(dir)) schedule(dir, 0);
  }
}

/** Fichiers fermés pour lesquels des problèmes sont affichés. */
let reported = new Set<string>();
let projectTimer: NodeJS.Timeout | undefined;
let projectRun = false;
let projectAgain = false;
/** Proposé une fois, et de nouveau si d'autres modules viennent à manquer. */
let missingTold = false;
/** Tout le projet, à l'ouverture puis après chaque changement sur le disque. Les fichiers ouverts ont leur propre vérification, au fil de la frappe. */
function scheduleProject(delay: number): void {
  clearTimeout(projectTimer);
  projectTimer = setTimeout(() => void runProject(), delay);
}
async function runProject(): Promise<void> {
  if (projectRun) return void (projectAgain = true);
  projectRun = true;
  try {
    let missing = false;
    const found = await checkProject(go, root, texts(), stopping.signal, () => (missing = true));
    if (stopping.signal.aborted) return;
    for (const file of new Set([...reported, ...found.keys()])) {
      if (!docs.has(file)) rpc.notify('textDocument/publishDiagnostics', { uri: pathToFileURL(file).toString(), diagnostics: found.get(file) ?? [] });
    }
    reported = new Set(found.keys());
    if (missing && !missingTold) rpc.notify('triskell/goModulesMissing', {});
    missingTold = missing;
  } catch (e) {
    if (!stopping.signal.aborted) rpc.notify('window/logMessage', { type: 1, message: String(e) });
  } finally {
    projectRun = false;
    if (projectAgain) {
      projectAgain = false;
      scheduleProject(500);
    }
  }
}

rpc.on('initialize', ({ rootPath }) => {
  root = slash(rootPath || root);
  return {
    capabilities: {
      textDocumentSync: { openClose: true, change: 1, save: true }, completionProvider: { triggerCharacters: ['.'] },
      signatureHelpProvider: { triggerCharacters: ['(', ','] }, codeActionProvider: { codeActionKinds: ['quickfix', 'source.organizeImports'] },
      definitionProvider: true, referencesProvider: true, renameProvider: true, hoverProvider: true, documentSymbolProvider: true, documentFormattingProvider: true,
    },
    serverInfo: { name: 'triskell-go' },
  };
});
rpc.on('initialized', () => scheduleProject(0));
rpc.on('textDocument/didOpen', ({ textDocument: { uri, text } }) => {
  const file = fileURLToPath(uri);
  docs.set(file, { uri, text });
  schedule(dirname(file), 50);
  // Prépare la première complétion ; un échec sera signalé quand elle sera demandée.
  analyzer.helper(dirname(file)).catch(() => {});
  void analyzer.importable(file, texts());
});
rpc.on('textDocument/didChange', ({ textDocument: { uri }, contentChanges }) => {
  const file = fileURLToPath(uri);
  docs.set(file, { uri, text: contentChanges.at(-1).text });
  schedule(dirname(file), 400);
});
rpc.on('textDocument/didClose', ({ textDocument: { uri } }) => {
  const file = fileURLToPath(uri);
  docs.delete(file);
  // Affichés jusqu'à la vérification du projet, qui les confirme ou les efface.
  reported.add(file);
  scheduleProject(300);
});
// Un paquet modifié peut casser ceux qui l'importent.
const changed = () => {
  analyzer.invalidate();
  scheduleAll();
  scheduleProject(1000);
};
rpc.on('textDocument/didSave', changed);
rpc.on('workspace/didChangeWatchedFiles', changed);
/** Répond à une requête sur un fichier ouvert ; un échec est aussi noté dans le journal. */
const told = new Set<string>();
function answer<T>(method: string, empty: T, handler: (file: string, text: string, params: any) => Promise<T>): void {
  rpc.on(method, async (params) => {
    const file = fileURLToPath(params.textDocument.uri);
    const doc = docs.get(file);
    if (!doc) return empty;
    try {
      return await handler(file, doc.text, params);
    } catch (e) {
      if (!stopping.signal.aborted) {
        const message = e instanceof Error ? e.message : String(e);
        rpc.notify('window/logMessage', { type: 1, message });
        // Sans message, une complétion en panne ressemble à une complétion vide.
        if (method === 'textDocument/completion' && !told.has(message)) {
          told.add(message);
          rpc.notify('window/showMessage', { type: 1, message: tr`Complétion impossible : ${message.split('\n').slice(0, 4).join('\n')}` });
        }
      }
      throw e;
    }
  });
}
const texts = () => new Map([...docs].map(([f, d]) => [f, d.text]));
const navigate = async (action: NavigateAction, file: string, text: string, params: any): Promise<Answer> => {
  const r = await analyzer.navigate(action, file, params.position ? byteOffset(text, params.position) : 0, texts(), root, params.newName);
  if (r.error) throw new Error(r.error);
  return r;
};
const uriOf = (file: string) => docs.get(file)?.uri ?? pathToFileURL(file).toString();
const locations = (r: Answer) => (r.locations ?? []).map((l) => ({ uri: uriOf(l.file), range: l.range }));

answer('textDocument/completion', [], (file, text, { position }) => analyzer.complete(file, byteOffset(text, position), texts()));
answer('textDocument/signatureHelp', null, (file, text, { position }) => analyzer.signature(file, byteOffset(text, position), texts()) as Promise<any>);
answer('textDocument/codeAction', [], async (file, text, { textDocument: { uri }, context }) => {
  const only: string[] | undefined = context.only;
  const wants = (kind: string) => !only || only.some((o) => kind === o || kind.startsWith(`${o}.`));
  const edit = (e: object) => ({ changes: { [uri]: [e] } });
  const actions: object[] = [];
  if (wants('quickfix')) {
    for (const d of context.diagnostics) {
      const unknown = /^undefined: ([\p{L}_][\p{L}\p{N}_]*)$/u.exec(d.message)?.[1];
      if (unknown) {
        const { start } = d.range;
        const member = new RegExp(`^${unknown}\\.([\\p{L}_][\\p{L}\\p{N}_]*)`, 'u').exec(text.split('\n')[start.line].slice(start.character))?.[1];
        const fixes = member ? await analyzer.importFixes(file, texts(), unknown, member) : [];
        for (const f of fixes) actions.push({ title: tr`Importer "${f.path}"`, kind: 'quickfix', diagnostics: [d], isPreferred: fixes.length === 1, edit: edit(f.edit) });
      }
      const unused = /^("[^"]+") imported(?: as ([^\s]+))? and not used/.exec(d.message);
      if (unused) {
        // « imported as » cite aussi le nom d'un paquet importé sans alias.
        const e = (unused[2] && (await analyzer.removeImport(file, texts(), `${unused[2]} ${unused[1]}`))) || (await analyzer.removeImport(file, texts(), unused[1]));
        if (e) actions.push({ title: tr`Retirer l’import ${unused[1]}`, kind: 'quickfix', diagnostics: [d], isPreferred: true, edit: edit(e) });
      }
    }
  }
  // Analyse complète : seulement sur demande.
  if (only && wants('source.organizeImports')) {
    const { edit: e, doubts } = await analyzer.organize(file, texts()).catch((error: Error) => {
      rpc.notify('window/showMessage', { type: 2, message: error.message });
      return { edit: undefined, doubts: [] };
    });
    if (doubts.length) rpc.notify('window/showMessage', { type: 2, message: tr`Plusieurs paquets possibles, à choisir avec Ctrl+. sur le nom : ${doubts.join(' ; ')}` });
    if (e) actions.push({ title: tr`Organiser les imports`, kind: 'source.organizeImports', edit: edit(e) });
  }
  return actions;
});
answer('textDocument/definition', [], async (file, text, p) => locations(await navigate('definition', file, text, p)));
answer('textDocument/references', [], async (file, text, p) => {
  const r = await navigate('references', file, text, p);
  return locations(p.context?.includeDeclaration === false ? { locations: r.locations?.filter((l) => !l.decl) } : r);
});
answer('textDocument/hover', null, async (file, text, p) => {
  const { hover } = await navigate('hover', file, text, p);
  return (hover ? { contents: { kind: 'markdown', value: hover } } : null) as any;
});
answer('textDocument/documentSymbol', [], async (file, text, p) => (await navigate('symbols', file, text, p)).symbols ?? []);
answer('textDocument/formatting', [], (file, text) => format(go, file, text, stopping.signal));
answer('textDocument/rename', null, async (file, text, p) => {
  const before = texts();
  const r = await navigate('rename', file, text, p);
  // Les positions ne valent que pour le texte analysé.
  if ([...texts()].some(([f, t]) => before.has(f) && before.get(f) !== t)) throw new Error(tr`Le texte a changé pendant le renommage : recommencez`);
  const changes: Record<string, object[]> = {};
  for (const l of r.locations ?? []) (changes[uriOf(l.file)] ??= []).push({ range: l.range, newText: p.newName });
  for (const message of r.warnings ?? []) rpc.notify('window/showMessage', { type: 2, message });
  return { changes } as any;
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
