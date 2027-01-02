/** Relie les serveurs de langage aux fournisseurs Monaco. */
import * as monaco from 'monaco-editor';
import type * as lsp from 'vscode-languageserver-protocol';
import { applyEdits, formatLines } from '../shared/format-range';
import { RpcClient } from '../shared/rpc';
import type { LspServer } from '../shared/types';
import { activeFolder, api, basename, chosenLanguages, folderOf, named, on, pathOf, trustedFolders, workspace } from './context';
import type { EditorArea } from './editor';
import { cleanError, toast } from './ui';
import { formatLocale, locale, tr } from '../shared/i18n';

const uriOf = (model: monaco.editor.ITextModel) => model.uri.toString();
const toPosition = (p: monaco.IPosition): lsp.Position => ({ line: p.lineNumber - 1, character: p.column - 1 });
const toRange = (r: monaco.IRange): lsp.Range => ({
  start: { line: r.startLineNumber - 1, character: r.startColumn - 1 },
  end: { line: r.endLineNumber - 1, character: r.endColumn - 1 },
});
const fromRange = (r: lsp.Range) => new monaco.Range(r.start.line + 1, r.start.character + 1, r.end.line + 1, r.end.character + 1);
const inOrder = (a: { line: number; column: number }, b: { line: number; column: number }) => a.line - b.line || a.column - b.column;
const callItem = (client: Client, item: lsp.CallHierarchyItem): CallItem => ({
  name: item.name, kind: item.kind, detail: item.detail, path: pathOf(monaco.Uri.parse(item.uri)),
  line: item.selectionRange.start.line + 1, column: item.selectionRange.start.character + 1, source: { client, item },
});
const fromEdit = (e: lsp.TextEdit) => ({ range: fromRange(e.range), text: e.newText });

function markdown(content: lsp.Hover['contents'] | lsp.MarkupContent | string | undefined): monaco.IMarkdownString[] {
  if (!content) return [];
  if (Array.isArray(content)) return content.flatMap((c) => markdown(c as any));
  if (typeof content === 'string') return [{ value: content }];
  if ('language' in content) return [{ value: `\`\`\`${content.language}\n${content.value}\n\`\`\`` }];
  return [{ value: content.kind === 'plaintext' ? `\`\`\`text\n${content.value}\n\`\`\`` : content.value }];
}

const K = monaco.languages.CompletionItemKind;
const COMPLETION_KINDS = [
  K.Text, K.Text, K.Method, K.Function, K.Constructor, K.Field, K.Variable, K.Class, K.Interface, K.Module, K.Property, K.Unit, K.Value,
  K.Enum, K.Keyword, K.Snippet, K.Color, K.File, K.Reference, K.Folder, K.EnumMember, K.Constant, K.Struct, K.Event, K.Operator, K.TypeParameter,
];
const S = monaco.MarkerSeverity;
const SEVERITIES = [S.Error, S.Error, S.Warning, S.Info, S.Hint];

const symbolKinds = Array.from({ length: 26 }, (_, i) => i + 1);
const CAPABILITIES: lsp.ClientCapabilities = {
  general: { positionEncodings: ['utf-16'] },
  workspace: {
    configuration: true,
    workspaceFolders: true,
    applyEdit: true,
    didChangeConfiguration: {},
    didChangeWatchedFiles: { dynamicRegistration: true },
    workspaceEdit: { documentChanges: true },
  },
  window: { workDoneProgress: true, showMessage: {} },
  textDocument: {
    synchronization: { didSave: true },
    publishDiagnostics: { relatedInformation: false, tagSupport: { valueSet: [1, 2] } },
    completion: {
      completionItem: {
        snippetSupport: true,
        documentationFormat: ['markdown', 'plaintext'],
        insertReplaceSupport: true,
        resolveSupport: { properties: ['documentation', 'detail', 'additionalTextEdits'] },
      },
      contextSupport: true,
    },
    hover: { contentFormat: ['markdown', 'plaintext'] },
    signatureHelp: { signatureInformation: { documentationFormat: ['markdown', 'plaintext'], parameterInformation: { labelOffsetSupport: true } } },
    definition: {},
    implementation: {},
    typeDefinition: {},
    callHierarchy: {},
    inlayHint: {},
    references: {},
    rename: { prepareSupport: false },
    formatting: {},
    rangeFormatting: {},
    documentSymbol: { hierarchicalDocumentSymbolSupport: true, symbolKind: { valueSet: symbolKinds as any } },
    codeAction: {
      codeActionLiteralSupport: { codeActionKind: { valueSet: ['quickfix', 'refactor', 'source', 'source.organizeImports'] } },
      resolveSupport: { properties: ['edit'] },
      dataSupport: true,
    },
  },
};

class Client {
  readonly rpc: RpcClient;
  capabilities: lsp.ServerCapabilities = {};
  ready = false;
  stopped = false;
  restarts = 0;
  versions = new Map<string, number>();
  diagnostics = new Map<string, lsp.Diagnostic[]>();
  /** Travaux en cours annoncés par le serveur, avec leur titre. */
  readonly work = new Map<lsp.ProgressToken, string>();
  workStart = 0;
  lastWork = '';

  /** `root` : le projet dont il s'occupe. */
  constructor(readonly server: LspServer, readonly procId: number, readonly root: string) {
    this.rpc = new RpcClient((msg) => void api.procSend(procId, msg));
  }
}

export type ServerState = { id: string; language: string; state: 'starting' | 'ready' | 'busy' | 'stopped'; detail: string };

/** Serveurs que peut lancer un projet. */
interface Project {
  servers: Promise<LspServer[]>;
  /** Langages déjà lancés. */
  started: Set<string>;
  /** Langages sans serveur : la raison, affichée au premier fichier ouvert. */
  missing: Partial<Record<string, string>>;
  /** Erreur déjà montrée : elle vaut pour tous les langages. */
  failed?: boolean;
}
const LANGUAGES = new Set(['go', 'python', 'perl']);
export type CallDirection = 'incoming' | 'outgoing';
/** Fonction, à la position de son nom. */
export interface CallItem {
  name: string;
  /** `SymbolKind` du protocole. */
  kind: number;
  detail?: string;
  path: string;
  line: number;
  column: number;
  /** À rendre tel quel au serveur qui l'a donné. */
  source: { client: Client; item: lsp.CallHierarchyItem };
}
export interface Call {
  item: CallItem;
  /** Où sont les appels, dans le fichier de l'appelant. */
  sites: { line: number; column: number }[];
}
const FUNCTIONS = new Set([6, 9, 12]);

/** Langages avec implémentation, type et hiérarchie des appels : PerlNavigator ne propose rien de cela. */
export const BEYOND = new Set(['go', 'python']);

export class LanguageClients {
  onState: (states: ServerState[]) => void = () => {};
  onMarkers: () => void = () => {};
  /** Des modules Go du projet ne sont pas sur la machine. */
  onGoModulesMissing: (root: string) => void = () => {};
  log = '';
  private clients: Client[] = [];
  private crashes = new Map<string, number>();
  private projects = new Map<string, Project>();
  /** Fichiers hors des projets (bibliothèques) : le projet d'où l'on y est allé. */
  private readonly origins = new WeakMap<monaco.editor.ITextModel, string>();
  /** Faux pendant l'ouverture d'un dossier : ses serveurs attendent la fin. */
  private running = false;

  constructor(private readonly editors: EditorArea) {
    on('proc-message', ({ id, msg }) => void this.clients.find((c) => c.procId === id)?.rpc.receive(msg));
    on('proc-log', ({ id, text }) => {
      const c = this.clients.find((x) => x.procId === id);
      if (c) this.log = `${this.log}[${named(c.root, c.server.id)}] ${text}`.slice(-100_000);
    });
    on('proc-exit', ({ id }) => void this.exited(id));
    monaco.editor.onDidCreateModel((m) => this.modelOpened(m));
    monaco.editor.onDidChangeModelLanguage(({ model }) => {
      const before = this.clients.filter((c) => c.server.language !== model.getLanguageId() && c.versions.has(uriOf(model)));
      this.closeIn(before, model);
      for (const c of before) c.diagnostics.delete(uriOf(model));
      this.modelOpened(model);
      this.onMarkers();
    });
    monaco.editor.onWillDisposeModel((m) => this.modelClosed(m));
    monaco.editor.registerCommand('triskell.codeAction', (_a, clientId: string, action: lsp.CodeAction | lsp.Command) => {
      void this.runCodeAction(clientId, action).catch((e) => toast(cleanError(e), 'error'));
    });
    for (const language of LANGUAGES) this.register(language);
    // Monaco donne aussi Ctrl+F12 à la définition, qui a déjà F12.
    monaco.editor.addKeybindingRule({ keybinding: monaco.KeyMod.CtrlCmd | monaco.KeyCode.F12, command: '-editor.action.revealDefinition' });
  }

  /** Arrête tout, sans relancer. */
  stop(): void {
    this.running = false;
    this.drop(this.clients);
    this.crashes.clear();
    this.projects.clear();
  }

  /** Relance tout : le projet principal aussitôt, les autres pour les langages de leurs fichiers ouverts. */
  async restart(): Promise<void> {
    const before = this.projects.get(workspace.root)?.started ?? [];
    this.stop();
    this.running = true;
    const models = monaco.editor.getModels();
    for (const m of models) this.modelOpened(m);
    if (!workspace.trusted) return;
    // Les autres langages attendent qu'on ouvre un de leurs fichiers : un serveur inutile prend de la mémoire pour rien.
    const { root } = workspace;
    const present = await api.lspLanguages(root).catch(() => [...LANGUAGES]);
    await Promise.all([...new Set([...present, ...before])].map((l) => this.wake(root, l)));
  }

  /** Serveurs que ce projet peut avoir, lancés ou non : `running` absent pour ceux qui attendent un fichier de leur langage. */
  async available(root: string): Promise<{ id: string; language: string; running?: boolean }[]> {
    return (await api.lspServers(root)).map(({ id, language }) => ({ id, language, running: this.clients.find((c) => c.root === root && c.server.id === id && !c.stopped) && true }));
  }

  /** Relance un seul serveur, sans toucher aux autres ; s'il attendait encore, le lance avec ceux de son langage. */
  async relaunch(root: string, id: string): Promise<void> {
    const server = (await api.lspServers(root)).find((s) => s.id === id);
    if (!server) return;
    if (!this.projects.get(root)?.started.has(server.language)) return this.wake(root, server.language);
    this.crashes.delete(`${root}\0${id}`);
    this.drop(this.clients.filter((c) => c.root === root && c.server.id === id));
    await this.start(server, root);
  }

  private drop(clients: Client[]): void {
    for (const c of clients) {
      c.stopped = true;
      c.rpc.close();
      void api.procStop(c.procId);
      for (const m of monaco.editor.getModels()) if (this.homeOf(m) === c.root || c.versions.has(uriOf(m))) monaco.editor.setModelMarkers(m, c.server.id, []);
    }
    this.clients = this.clients.filter((c) => !clients.includes(c));
    this.onMarkers();
    this.publishState();
  }

  /** Lance les serveurs d'un langage dans un projet, une seule fois. */
  private async wake(root: string, language: string): Promise<void> {
    if (!this.running || !LANGUAGES.has(language) || !trustedFolders().some((f) => f.root === root)) return;
    let project = this.projects.get(root);
    if (!project) {
      const made: Project = {
        started: new Set(),
        missing: {},
        servers: Promise.all([api.lspServers(root), api.lspMissing(root)]).then(([servers, missing]) => ((made.missing = missing), servers)),
      };
      this.projects.set(root, (project = made));
    }
    if (project.started.has(language)) return;
    project.started.add(language);
    try {
      const servers = await project.servers;
      if (this.projects.get(root) !== project) return;
      for (const m of monaco.editor.getModels()) if (this.homeOf(m) === root) this.explainMissing(m);
      await Promise.all(servers.filter((s) => s.language === language).map((s) => this.start(s, root)));
    } catch (e) {
      if (this.projects.get(root) === project && !project.failed) toast(named(root, cleanError(e)), 'error');
      project.failed = true;
    }
  }

  private explainMissing(model: monaco.editor.ITextModel): void {
    const missing = this.projects.get(this.homeOf(model) ?? '')?.missing;
    const reason = missing?.[model.getLanguageId()];
    if (!reason) return;
    delete missing[model.getLanguageId()];
    toast(reason, 'error');
  }

  /** Problèmes des fichiers qui ne sont pas ouverts ; ceux des fichiers ouverts sont des marqueurs de Monaco. */
  closedProblems(): Problem[] {
    return this.clients.filter((c) => !c.stopped).flatMap((c) => [...c.diagnostics].flatMap(([uri, list]) => {
      if (!list.length) return [];
      const resource = monaco.Uri.parse(uri);
      return monaco.editor.getModel(resource) ? [] : this.distinct(c, uri).map((d) => ({ ...marker(c, d), resource }));
    }));
  }

  /** Connexion au serveur perdue : rien à relancer avant de l'avoir rétablie. */
  abandon(): void {
    this.running = false;
    this.projects.clear();
    for (const c of this.clients) {
      c.stopped = true;
      c.rpc.close();
    }
    this.publishState();
  }

  /** Montre les serveurs du projet affiché. */
  publishState(): void {
    const root = activeFolder()?.root;
    this.onState(this.clients.filter((c) => c.root === root).map((c) => ({ id: c.server.id, language: c.server.language, state: c.stopped ? 'stopped' : !c.ready ? 'starting' : c.work.size ? 'busy' : 'ready', detail: [...c.work.values()].pop() ?? c.lastWork })));
  }

  private async start(server: LspServer, root: string): Promise<void> {
    const project = this.projects.get(root);
    // Projet retiré, ou tout relancé, pendant le démarrage.
    const current = () => !!project && this.projects.get(root) === project;
    if (!current()) return;
    let client: Client;
    try {
      const procId = await api.lspStart(server.id, root);
      if (!current()) return void api.procStop(procId);
      client = new Client(server, procId, root);
      this.clients.push(client);
      this.publishState();
      this.wire(client);
      const rootUri = monaco.Uri.file(root).toString();
      const result = await client.rpc.request<lsp.InitializeResult>('initialize', {
        processId: null,
        clientInfo: { name: 'Triskell' },
        locale: locale(),
        rootUri,
        rootPath: root,
        workspaceFolders: [{ uri: rootUri, name: basename(root) }],
        capabilities: CAPABILITIES,
        initializationOptions: server.settings[server.id] ?? {},
      });
      client.capabilities = result.capabilities;
      client.rpc.notify('initialized', {});
      client.rpc.notify('workspace/didChangeConfiguration', { settings: server.settings });
      client.ready = true;
      this.revision++;
      for (const m of monaco.editor.getModels()) this.openIn(client, m);
      this.publishState();
    } catch (e) {
      if (current()) toast(named(root, tr`${server.id} : ${cleanError(e)}`), 'error');
    }
  }

  private async exited(id: number): Promise<void> {
    const client = this.clients.find((c) => c.procId === id);
    if (!client || client.stopped) return;
    client.stopped = true;
    client.rpc.close();
    const key = `${client.root}\0${client.server.id}`;
    const crashes = (this.crashes.get(key) ?? 0) + 1;
    this.crashes.set(key, crashes);
    if (crashes <= 3) {
      this.clients = this.clients.filter((c) => c !== client);
      await this.start(client.server, client.root);
    } else toast(named(client.root, tr`${client.server.id} s’arrête sans cesse : voir le journal`), 'error');
    this.publishState();
  }

  private wire(client: Client): void {
    const { rpc, server } = client;
    rpc.on('textDocument/publishDiagnostics', (p: lsp.PublishDiagnosticsParams) => {
      const uri = monaco.Uri.parse(p.uri);
      // Le fichier d'un autre projet est l'affaire de ses propres serveurs.
      const owner = folderOf(pathOf(uri))?.root;
      if (owner && owner !== client.root) return;
      client.diagnostics.set(uri.toString(), p.diagnostics);
      const model = monaco.editor.getModel(uri);
      if (!model) return this.onMarkers();
      if (this.homeOf(model) !== client.root) return;
      this.setMarkers(client, model);
      const linter = this.clients.find((c) => c.server.id === LINTER && c.root === client.root && c !== client && !c.stopped);
      if (linter && client.server.language === 'go') this.setMarkers(linter, model);
    });
    rpc.on('workspace/configuration', (p: lsp.ConfigurationParams) =>
      p.items.map(({ section }) => (section ? (server.settings[section] ?? section.split('.').reduce<any>((v, k) => v?.[k], server.settings) ?? null) : server.settings)));
    rpc.on('workspace/workspaceFolders', () => [{ uri: monaco.Uri.file(client.root).toString(), name: basename(client.root) }]);
    rpc.on('workspace/applyEdit', async (p: lsp.ApplyWorkspaceEditParams) => ({ applied: await this.applyEdit(p.edit) }));
    for (const m of ['client/registerCapability', 'client/unregisterCapability', 'window/workDoneProgress/create', 'workspace/diagnostic/refresh', 'workspace/semanticTokens/refresh', 'workspace/codeLens/refresh']) rpc.on(m, () => null);
    rpc.on('workspace/inlayHint/refresh', () => (this.hintsChanged.fire(), null));
    rpc.on('window/showMessage', (p: lsp.ShowMessageParams) => p.type <= (server.id.startsWith('triskell-') ? 2 : 1) && toast(named(client.root, tr`${server.id} : ${p.message}`), 'error'));
    rpc.on('$/progress', ({ token, value }: { token: lsp.ProgressToken; value?: lsp.WorkDoneProgressBegin | lsp.WorkDoneProgressReport | lsp.WorkDoneProgressEnd }) => {
      if (value?.kind === 'begin') {
        if (!client.work.size) client.workStart = Date.now();
        client.work.set(token, value.title);
      } else if (value?.kind === 'end' && client.work.delete(token)) {
        client.lastWork = tr`terminé à ${new Date().toLocaleTimeString(formatLocale())}, en ${Math.max(1, Math.round((Date.now() - client.workStart) / 1000))} s`;
      } else return;
      this.publishState();
    });
    rpc.on('triskell/goModulesMissing', () => this.onGoModulesMissing(client.root));
    rpc.on('window/showMessageRequest', () => null);
    rpc.on('window/logMessage', (p: lsp.LogMessageParams) => (this.log = `${this.log}[${named(client.root, server.id)}] ${p.message}\n`.slice(-100_000)));
  }

  /** gopls et golangci-lint partagent des analyses (vet, staticcheck) : la même remarque n'est montrée qu'une fois. */
  private distinct(client: Client, uri: string): lsp.Diagnostic[] {
    const list = client.diagnostics.get(uri) ?? [];
    if (client.server.id !== LINTER) return list;
    const others = this.clients.filter((c) => c !== client && c.root === client.root && !c.stopped).flatMap((c) => c.diagnostics.get(uri) ?? []);
    return list.filter((d) => !others.some((o) => o.range.start.line === d.range.start.line && text(d).endsWith(text(o))));
  }

  private setMarkers(client: Client, model: monaco.editor.ITextModel): void {
    // L'utilisateur a dit que ce fichier est dans un autre langage : ce serveur n'a plus rien à en dire.
    const foreign = chosenLanguages.has(pathOf(model.uri)) && model.getLanguageId() !== client.server.language;
    const list = foreign ? [] : this.distinct(client, uriOf(model));
    monaco.editor.setModelMarkers(model, client.server.id, list.map((d) => marker(client, d)));
    this.onMarkers();
  }

  // ---- synchronisation des documents ----
  private tracked = new WeakSet<monaco.editor.ITextModel>();

  /** Projet dont les serveurs s'occupent de ce fichier. */
  private homeOf(model: monaco.editor.ITextModel): string | undefined {
    return model.uri.scheme === 'file' ? (folderOf(pathOf(model.uri))?.root ?? this.origins.get(model)) : undefined;
  }

  /** Un dossier a été ajouté, retiré, ou approuvé. */
  foldersChanged(): void {
    const open = new Set(trustedFolders().map((f) => f.root));
    for (const root of [...this.projects.keys()]) if (!open.has(root)) this.projects.delete(root);
    this.drop(this.clients.filter((c) => !open.has(c.root)));
    for (const m of monaco.editor.getModels()) {
      // Un fichier peut changer de projet : ouvert d'abord comme une bibliothèque, par exemple.
      const home = this.homeOf(m);
      this.closeIn(this.clients.filter((c) => c.root !== home), m);
      this.modelOpened(m);
    }
  }

  private modelOpened(model: monaco.editor.ITextModel): void {
    if (model.uri.scheme !== 'file') return;
    if (!folderOf(pathOf(model.uri)) && !this.origins.has(model) && workspace.folders.length) this.origins.set(model, activeFolder().root);
    const home = this.homeOf(model);
    if (!home) return;
    this.explainMissing(model);
    void this.wake(home, model.getLanguageId());
    for (const c of this.clients.filter((x) => x.root === home)) {
      this.openIn(c, model);
      // Déjà signalés pendant que le fichier était fermé : le serveur ne les renvoie pas toujours.
      if (c.diagnostics.get(uriOf(model))?.length) this.setMarkers(c, model);
    }
    if (this.tracked.has(model)) return;
    this.tracked.add(model);
    model.onDidChangeContent((e) => this.changed(model, e));
  }

  private openIn(client: Client, model: monaco.editor.ITextModel): void {
    if (!client.ready || this.homeOf(model) !== client.root || model.getLanguageId() !== client.server.language) return;
    const uri = uriOf(model);
    if (client.versions.has(uri)) return;
    client.versions.set(uri, 1);
    client.rpc.notify('textDocument/didOpen', { textDocument: { uri, languageId: client.server.language, version: 1, text: model.getValue() } });
  }

  private modelClosed = (model: monaco.editor.ITextModel) => this.closeIn(this.clients, model);
  private closeIn(clients: Client[], model: monaco.editor.ITextModel): void {
    const uri = uriOf(model);
    for (const c of clients) {
      if (!c.versions.delete(uri)) continue;
      // Les marques survivraient au fichier ; ses problèmes sont désormais ceux d'un fichier fermé.
      monaco.editor.setModelMarkers(model, c.server.id, []);
      c.rpc.notify('textDocument/didClose', { textDocument: { uri } });
    }
  }

  private changed(model: monaco.editor.ITextModel, e: monaco.editor.IModelContentChangedEvent): void {
    this.revision++;
    const uri = uriOf(model);
    for (const c of this.clients) {
      const version = c.versions.get(uri);
      if (version === undefined) continue;
      c.versions.set(uri, version + 1);
      const sync = c.capabilities.textDocumentSync;
      const kind = typeof sync === 'object' ? sync.change : sync;
      const contentChanges = kind === 2 && !e.isFlush
        ? e.changes.map((ch) => ({ range: toRange(ch.range), rangeLength: ch.rangeLength, text: ch.text }))
        : [{ text: model.getValue() }];
      c.rpc.notify('textDocument/didChange', { textDocument: { uri, version: version + 1 }, contentChanges });
    }
  }

  saved(path: string): void {
    const model = monaco.editor.getModel(monaco.Uri.file(path));
    if (!model) return;
    const uri = uriOf(model);
    for (const c of this.clients) if (c.versions.has(uri)) c.rpc.notify('textDocument/didSave', { textDocument: { uri }, text: model.getValue() });
  }

  filesChanged(paths: string[]): void {
    const changed = paths.filter((p) => /\.(go|mod|sum|work|pyi?|toml|p[lm]|t)$|\/\.golangci\.\w+$/.test(p));
    if (changed.length) this.revision++;
    for (const c of this.clients) {
      if (!c.ready) continue;
      // Un projet peut en utiliser un autre (« replace », go.work) ; le linter, lent, ne lit que le sien.
      const own = c.server.id === LINTER ? changed.filter((p) => (folderOf(p)?.root ?? c.root) === c.root) : changed;
      if (own.length) c.rpc.notify('workspace/didChangeWatchedFiles', { changes: own.map((p) => ({ uri: monaco.Uri.file(p).toString(), type: 2 })) });
    }
  }

  private async applyEdit(edit: lsp.WorkspaceEdit | undefined): Promise<boolean> {
    if (!edit) return false;
    const files = new Map<string, lsp.TextEdit[]>();
    for (const [uri, edits] of Object.entries(edit.changes ?? {})) files.set(uri, edits);
    for (const c of edit.documentChanges ?? []) {
      if (!('textDocument' in c)) {
        toast(tr`Création ou déplacement de fichier demandé par le serveur : non pris en charge`, 'error');
        return false;
      }
      files.set(c.textDocument.uri, [...(files.get(c.textDocument.uri) ?? []), ...(c.edits as lsp.TextEdit[])]);
    }
    // Tous ouverts avant la première modification : ni renommage à moitié fait si l'un manque, ni « Tout enregistrer » qui en oublierait un.
    const opened: [monaco.editor.ITextModel, lsp.TextEdit[]][] = [];
    // Ouvert en onglet : l'utilisateur voit et enregistre lui-même chaque fichier touché.
    for (const [uri, edits] of files) opened.push([(await this.editors.load(pathOf(monaco.Uri.parse(uri)))).model, edits]);
    for (const [model, edits] of opened) {
      model.pushStackElement();
      model.pushEditOperations([], edits.map(fromEdit), () => null);
      model.pushStackElement();
    }
    if (files.size > 1) toast(tr`${files.size} fichiers modifiés, à enregistrer (Ctrl+Maj+S)`);
    return true;
  }

  // ---- fournisseurs Monaco ----
  private for(model: monaco.editor.ITextModel, capability: keyof lsp.ServerCapabilities): Client[] {
    return this.clients.filter((c) => c.ready && !c.stopped && c.versions.has(uriOf(model)) && c.capabilities[capability]);
  }

  private async ask<T>(client: Client | undefined, method: string, params: unknown, token?: monaco.CancellationToken): Promise<T | null> {
    if (!client) return null;
    try {
      return await client.rpc.cancellable<T>(method, params, (cancel) => token?.onCancellationRequested(cancel));
    } catch {
      return null; // annulée, ou document en cours de modification
    }
  }

  private async locations(result: lsp.Location | lsp.Location[] | lsp.LocationLink[] | null): Promise<monaco.languages.Location[]> {
    const list = !result ? [] : Array.isArray(result) ? result : [result];
    const out = list.map((l) => ('targetUri' in l ? { uri: monaco.Uri.parse(l.targetUri), range: fromRange(l.targetSelectionRange) } : { uri: monaco.Uri.parse(l.uri), range: fromRange(l.range) }));
    // L'aperçu des références de Monaco exige des modèles déjà chargés.
    const uris = [...new Map(out.map((l) => [l.uri.toString(), l.uri])).values()].slice(0, 50);
    const loaded = new Set<string>();
    await Promise.all(uris.map((u) => this.editors.ensureModel(u).then(() => loaded.add(u.toString()), () => {})));
    return out.filter((l) => loaded.has(l.uri.toString()));
  }

  /** Déclarations du fichier ; absentes sans serveur prêt. */
  async symbols(model: monaco.editor.ITextModel, token?: monaco.CancellationToken): Promise<monaco.languages.DocumentSymbol[] | undefined> {
    const r = await this.ask<(lsp.DocumentSymbol | lsp.SymbolInformation)[]>(this.for(model, 'documentSymbolProvider')[0], 'textDocument/documentSymbol', { textDocument: { uri: uriOf(model) } }, token);
    return r?.map(symbol);
  }

  /** Les indications dans le code sont à redemander. */
  private readonly hintsChanged = new monaco.Emitter<void>();
  /** Pourquoi ce fichier n'aura pas d'indications, le cas échéant. */
  noHints(model: monaco.editor.ITextModel): string | undefined {
    if (!BEYOND.has(model.getLanguageId())) return tr`Indisponible pour ce langage`;
    return this.needsGopls(model) ? tr`Les indications dans le code demandent gopls : ajoutez-le depuis « Outils de langage »` : undefined;
  }

  /** Change avec le texte et les serveurs : les positions données avant ne valent plus. */
  revision = 0;

  private needsGopls(model: monaco.editor.ITextModel): boolean {
    return this.clients.some((c) => c.server.id === 'triskell-go' && c.versions.has(uriOf(model)));
  }

  /** Fonction à cet endroit, ou, avec `around`, celle qui l'entoure. */
  async callItem(model: monaco.editor.ITextModel, position: monaco.IPosition, around = true): Promise<CallItem | null> {
    const [client] = this.for(model, 'callHierarchyProvider');
    if (!client) throw new Error(this.needsGopls(model) ? tr`La hiérarchie des appels demande gopls : ajoutez-le depuis « Outils de langage »` : tr`Le serveur de langage n’est pas prêt`);
    const textDocument = { uri: uriOf(model) };
    const prepare = async (at: lsp.Position) => (await this.ask<lsp.CallHierarchyItem[]>(client, 'textDocument/prepareCallHierarchy', { textDocument, position: at }))?.[0];
    const at = toPosition(position);
    let item = await prepare(at);
    if (!item && around) {
      const inside = (r: lsp.Range) => r.start.line <= at.line && at.line <= r.end.line;
      const deepest = (list: lsp.DocumentSymbol[]): lsp.DocumentSymbol | undefined => {
        for (const s of list) if (s.range && inside(s.range)) return deepest(s.children ?? []) ?? (FUNCTIONS.has(s.kind) ? s : undefined);
        return undefined;
      };
      const symbols = await this.ask<lsp.DocumentSymbol[]>(client, 'textDocument/documentSymbol', { textDocument });
      const found = deepest(symbols ?? []);
      if (found) item = await prepare(found.selectionRange.start);
    }
    return item ? callItem(client, item) : null;
  }

  async calls({ source: { client, item } }: CallItem, direction: CallDirection): Promise<Call[]> {
    const list = (await client.rpc.request<any[] | null>(`callHierarchy/${direction}Calls`, { item })) ?? [];
    const calls = list.map((c): Call => ({
      item: callItem(client, c.from ?? c.to),
      sites: (c.fromRanges as lsp.Range[]).map((r) => ({ line: r.start.line + 1, column: r.start.character + 1 })).sort(inOrder),
    }));
    // Les appelants par fichier ; les fonctions appelées, dans l'ordre du code.
    return calls.sort((a, b) => (direction === 'incoming' ? a.item.path.localeCompare(b.item.path) || inOrder(a.item, b.item) : inOrder(a.sites[0] ?? a.item, b.sites[0] ?? b.item)));
  }

  private async beyond(model: monaco.editor.ITextModel, position: monaco.IPosition, what: 'implementation' | 'typeDefinition', token: monaco.CancellationToken): Promise<monaco.languages.Location[]> {
    const [client] = this.for(model, `${what}Provider`);
    if (!client && this.needsGopls(model)) toast(tr`Aller à l’implémentation ou au type demande gopls : ajoutez-le depuis « Outils de langage »`, 'error');
    return this.locations(await this.ask<any>(client, `textDocument/${what}`, { textDocument: { uri: uriOf(model) }, position: toPosition(position) }, token));
  }

  /** Mise en forme des lignes choisies. */
  private async formatRange(model: monaco.editor.ITextModel, range: monaco.Range, options: monaco.languages.FormattingOptions, token: monaco.CancellationToken): Promise<monaco.languages.TextEdit[]> {
    const textDocument = { uri: uriOf(model) };
    const [able] = this.for(model, 'documentRangeFormattingProvider');
    if (able) return ((await this.ask<lsp.TextEdit[]>(able, 'textDocument/rangeFormatting', { textDocument, range: toRange(range), options }, token)) ?? []).map(fromEdit);
    // gofmt, avec ou sans gopls, ne traite que le fichier entier : n'en garder que ce qui touche la sélection.
    const before = model.getLinesContent();
    const edits = await this.ask<lsp.TextEdit[]>(this.for(model, 'documentFormattingProvider')[0], 'textDocument/formatting', { textDocument, options }, token);
    if (!edits?.length || token.isCancellationRequested) return [];
    // Une sélection qui s'arrête au début d'une ligne ne comprend pas cette ligne.
    const last = range.endColumn === 1 && range.endLineNumber > range.startLineNumber ? range.endLineNumber - 1 : range.endLineNumber;
    return formatLines(before, applyEdits(before, edits), range.startLineNumber - 1, last - 1).map(fromEdit);
  }

  private register(language: string): void {
    const at = (model: monaco.editor.ITextModel, position: monaco.IPosition) => ({ textDocument: { uri: uriOf(model) }, position: toPosition(position) });
    const L = monaco.languages;
    const origin = new WeakMap<object, { client: Client; item: lsp.CompletionItem }>();
    const triggers = { go: ['.'], python: ['.', '[', '"', "'"], perl: ['$', '@', '%', '-', '>', ':'] }[language]!;

    // Enregistrés une fois pour la durée de vie de la fenêtre.
    void [
      L.registerCompletionItemProvider(language, {
        triggerCharacters: triggers,
        provideCompletionItems: async (model, position, context, token) => {
          const [client] = this.for(model, 'completionProvider');
          const serverTriggers = client?.capabilities.completionProvider?.triggerCharacters ?? [];
          const byChar = context.triggerCharacter !== undefined && serverTriggers.includes(context.triggerCharacter);
          const result = await this.ask<lsp.CompletionList | lsp.CompletionItem[]>(client, 'textDocument/completion', {
            ...at(model, position),
            context: byChar ? { triggerKind: 2, triggerCharacter: context.triggerCharacter } : { triggerKind: 1 },
          }, token);
          // L'onglet a pu être fermé pendant l'attente.
          if (!result || model.isDisposed()) return { suggestions: [] };
          const word = model.getWordUntilPosition(position);
          const fallback = new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, position.column);
          const items = Array.isArray(result) ? result : result.items;
          const defaults = Array.isArray(result) ? undefined : result.itemDefaults;
          return {
            incomplete: !Array.isArray(result) && result.isIncomplete,
            suggestions: items.map((item) => {
              const edit = item.textEdit;
              const snippet = (item.insertTextFormat ?? defaults?.insertTextFormat) === 2;
              const s: monaco.languages.CompletionItem = {
                label: item.labelDetails ? { label: item.label, detail: item.labelDetails.detail, description: item.labelDetails.description } : item.label,
                kind: COMPLETION_KINDS[item.kind ?? 1] ?? K.Text,
                detail: item.detail,
                documentation: markdown(item.documentation)[0],
                sortText: item.sortText,
                filterText: item.filterText,
                preselect: item.preselect,
                insertText: edit?.newText ?? item.insertText ?? item.label,
                insertTextRules: snippet ? L.CompletionItemInsertTextRule.InsertAsSnippet : undefined,
                range: !edit ? fallback : 'range' in edit ? fromRange(edit.range) : { insert: fromRange(edit.insert), replace: fromRange(edit.replace) },
                commitCharacters: item.commitCharacters,
                additionalTextEdits: item.additionalTextEdits?.map(fromEdit),
                tags: item.tags as any,
              };
              origin.set(s, { client: client!, item });
              return s;
            }),
          };
        },
        resolveCompletionItem: async (s, token) => {
          const from = origin.get(s);
          if (!from?.client.capabilities.completionProvider?.resolveProvider) return s;
          const item = await this.ask<lsp.CompletionItem>(from.client, 'completionItem/resolve', from.item, token);
          if (!item) return s;
          s.detail = item.detail ?? s.detail;
          s.documentation = markdown(item.documentation)[0] ?? s.documentation;
          s.additionalTextEdits = item.additionalTextEdits?.map(fromEdit) ?? s.additionalTextEdits;
          return s;
        },
      }),
      L.registerHoverProvider(language, {
        provideHover: async (model, position, token) => {
          const all = await Promise.all(this.for(model, 'hoverProvider').map((c) => this.ask<lsp.Hover>(c, 'textDocument/hover', at(model, position), token)));
          const found = all.filter((x): x is lsp.Hover => !!x);
          return found.length ? { contents: found.flatMap((x) => markdown(x.contents)), range: found[0].range && fromRange(found[0].range) } : null;
        },
      }),
      L.registerSignatureHelpProvider(language, {
        signatureHelpTriggerCharacters: ['(', ','],
        provideSignatureHelp: async (model, position, token) => {
          const r = await this.ask<lsp.SignatureHelp>(this.for(model, 'signatureHelpProvider')[0], 'textDocument/signatureHelp', at(model, position), token);
          if (!r?.signatures.length) return null;
          return {
            value: {
              activeSignature: r.activeSignature ?? 0,
              activeParameter: r.activeParameter ?? r.signatures[r.activeSignature ?? 0]?.activeParameter ?? 0,
              signatures: r.signatures.map((s) => ({
                label: s.label,
                documentation: markdown(s.documentation)[0],
                parameters: (s.parameters ?? []).map((p) => ({ label: p.label, documentation: markdown(p.documentation)[0] })),
              })),
            },
            dispose() {},
          };
        },
      }),
      L.registerDefinitionProvider(language, {
        provideDefinition: async (model, position, token) =>
          this.locations(await this.ask<any>(this.for(model, 'definitionProvider')[0], 'textDocument/definition', at(model, position), token)),
      }),
      ...(!BEYOND.has(language) ? [] : [
        L.registerImplementationProvider(language, { provideImplementation: (model, position, token) => this.beyond(model, position, 'implementation', token) }),
        L.registerInlayHintsProvider(language, {
          onDidChangeInlayHints: this.hintsChanged.event,
          provideInlayHints: async (model, range, token) => {
            const r = await this.ask<lsp.InlayHint[]>(this.for(model, 'inlayHintProvider')[0], 'textDocument/inlayHint', { textDocument: { uri: uriOf(model) }, range: toRange(range) }, token);
            return {
              hints: (r ?? []).map((i) => ({
                label: typeof i.label === 'string' ? i.label : i.label.map((p) => p.value).join(''),
                position: { lineNumber: i.position.line + 1, column: i.position.character + 1 },
                kind: i.kind as monaco.languages.InlayHintKind | undefined,
                paddingLeft: i.paddingLeft,
                paddingRight: i.paddingRight,
              })),
              dispose() {},
            };
          },
        }),
        L.registerTypeDefinitionProvider(language, { provideTypeDefinition: (model, position, token) => this.beyond(model, position, 'typeDefinition', token) }),
      ]),
      L.registerReferenceProvider(language, {
        provideReferences: async (model, position, context, token) =>
          this.locations(await this.ask<any>(this.for(model, 'referencesProvider')[0], 'textDocument/references', { ...at(model, position), context }, token)),
      }),
      L.registerRenameProvider(language, {
        provideRenameEdits: async (model, position, newName) => {
          const client = this.for(model, 'renameProvider')[0];
          // Monaco n'écrit la raison que dans sa console.
          const reject = (rejectReason: string) => (toast(rejectReason, 'error'), { edits: [], rejectReason });
          if (!client) return reject(tr`Renommage indisponible pour ce langage`);
          try {
            const edit = await client.rpc.request<lsp.WorkspaceEdit>('textDocument/rename', { ...at(model, position), newName });
            await this.applyEdit(edit);
            return { edits: [] };
          } catch (e) {
            return reject(cleanError(e));
          }
        },
      }),
      L.registerDocumentFormattingEditProvider(language, {
        provideDocumentFormattingEdits: async (model, options, token) =>
          ((await this.ask<lsp.TextEdit[]>(this.for(model, 'documentFormattingProvider')[0], 'textDocument/formatting', { textDocument: { uri: uriOf(model) }, options }, token)) ?? []).map(fromEdit),
      }),
      L.registerDocumentRangeFormattingEditProvider(language, {
        provideDocumentRangeFormattingEdits: (model, range, options, token) => this.formatRange(model, range, options, token),
      }),
      L.registerDocumentSymbolProvider(language, {
        provideDocumentSymbols: async (model, token) => (await this.symbols(model, token)) ?? [],
      }),
      L.registerCodeActionProvider(language, {
        provideCodeActions: async (model, range, context, token) => {
          const wanted = toRange(range);
          const results = await Promise.all(this.for(model, 'codeActionProvider').map(async (client) => {
            const diagnostics = (client.diagnostics.get(uriOf(model)) ?? []).filter((d) => d.range.start.line <= wanted.end.line && d.range.end.line >= wanted.start.line);
            const r = await this.ask<(lsp.CodeAction | lsp.Command)[]>(client, 'textDocument/codeAction', {
              textDocument: { uri: uriOf(model) }, range: wanted, context: { diagnostics, only: context.only ? [context.only] : undefined },
            }, token);
            return (r ?? []).map((a): monaco.languages.CodeAction => ({
              title: a.title,
              kind: 'kind' in a ? a.kind : undefined,
              isPreferred: 'isPreferred' in a ? a.isPreferred : undefined,
              command: { id: 'triskell.codeAction', title: a.title, arguments: [String(client.procId), a] },
            }));
          }));
          return { actions: results.flat(), dispose() {} };
        },
        // Sans cette liste, Monaco n'active pas « Organiser les imports ».
      }, { providedCodeActionKinds: ['quickfix', 'refactor', 'source', 'source.organizeImports', 'source.fixAll'] }),
    ];
  }

  private async runCodeAction(clientId: string, action: lsp.CodeAction | lsp.Command): Promise<void> {
    const client = this.clients.find((c) => String(c.procId) === clientId);
    if (!client) return;
    let a = action;
    if (typeof a.command === 'string') return void (await client.rpc.request('workspace/executeCommand', { command: a.command, arguments: (a as lsp.Command).arguments }));
    if (!(a as lsp.CodeAction).edit && (a as lsp.CodeAction).data !== undefined) a = await client.rpc.request<lsp.CodeAction>('codeAction/resolve', a);
    if ((a as lsp.CodeAction).edit) await this.applyEdit((a as lsp.CodeAction).edit);
    const command = a.command as lsp.Command | undefined;
    if (command) await client.rpc.request('workspace/executeCommand', { command: command.command, arguments: command.arguments });
  }
}

export type Problem = monaco.editor.IMarkerData & { resource: monaco.Uri };
/** Complète le serveur Go. */
const LINTER = 'golangci-lint';
const text = (d: lsp.Diagnostic): string => (typeof d.message === 'string' ? d.message : (d.message as lsp.MarkupContent).value);
const marker = (client: Client, d: lsp.Diagnostic): monaco.editor.IMarkerData => ({
  startLineNumber: d.range.start.line + 1,
  startColumn: d.range.start.character + 1,
  endLineNumber: d.range.end.line + 1,
  endColumn: d.range.end.character + 1,
  message: text(d),
  severity: SEVERITIES[d.severity ?? 1],
  source: d.source ?? client.server.id,
  code: d.code === undefined ? undefined : String(d.code),
  tags: d.tags as any,
});

function symbol(s: lsp.DocumentSymbol | lsp.SymbolInformation): monaco.languages.DocumentSymbol {
  const range = fromRange('location' in s ? s.location.range : s.range);
  return {
    name: s.name || tr`(anonyme)`,
    detail: 'detail' in s ? (s.detail ?? '') : '',
    kind: (s.kind - 1) as monaco.languages.SymbolKind,
    tags: [],
    range,
    selectionRange: 'selectionRange' in s ? fromRange(s.selectionRange) : range,
    children: 'children' in s ? s.children?.map(symbol) : undefined,
  };
}
