/** Fichiers .http et .hurl : couleurs, bouton d'envoi au-dessus de chaque requête, et réponse affichée à côté. */
import * as monaco from 'monaco-editor';
import { headerOf, type HttpAnswer, languageOfType, parseHttp, prettyJson, requestAt } from '../shared/http';
import { entryAt, type HurlEntry, type HurlStep, parseHurl } from '../shared/hurl';
import { activeFolder, api, folderOf, isUntitled, on, pathOf } from './context';
import type { EditorArea } from './editor';
import { cleanError, h, icon, toast } from './ui';
import { oneDecimal, tr } from '../shared/i18n';

const VARIABLE: monaco.languages.IMonarchLanguageRule = [/\{\{.*?\}\}/, 'variable'];
const NEXT: monaco.languages.IMonarchLanguageRule = [/^###.*$/, 'keyword', '@popall'];
monaco.languages.register({ id: 'http', extensions: ['.http', '.rest'], aliases: ['HTTP'] });
monaco.languages.setLanguageConfiguration('http', {
  comments: { lineComment: '#' },
  brackets: [['{', '}'], ['[', ']']],
  autoClosingPairs: [{ open: '{', close: '}' }, { open: '[', close: ']' }, { open: '"', close: '"' }],
});
monaco.languages.setMonarchTokensProvider('http', {
  defaultToken: '',
  tokenizer: {
    root: [
      [/^###.*$/, 'keyword'],
      [/^\s*(?:#|\/\/).*$/, 'comment'],
      [/^(\s*@[\w.-]+)(\s*=)(.*)$/, ['variable', 'delimiter', 'string']],
      [/^\s*[A-Za-z]+(?=\s+\S)/, 'keyword', '@head'],
      [/^\s*\S/, 'string', '@head'],
    ],
    // La fin de l'adresse, puis les en-têtes.
    head: [
      NEXT,
      [/^\s*$/, '', '@body'],
      [/^\s*(?:#|\/\/).*$/, 'comment'],
      [/^(\s*[\w!#$%&'*+.^`|~-]+)(\s*:)/, ['type', 'delimiter']],
      VARIABLE,
      [/[^{]+|\{/, 'string'],
    ],
    body: [
      NEXT,
      [/^(<\s)(.*)$/, ['keyword', 'string']],
      // Monaco n'entre pas dans un autre langage sans consommer un caractère ; celui de JSON se croit alors dans un objet.
      [/^\s*[[{]/, { token: 'delimiter', next: '@json', nextEmbedded: 'json' }],
      VARIABLE,
      [/[^{]+|\{/, ''],
    ],
    json: [[/^###.*$/, { token: '@rematch', next: '@pop', nextEmbedded: '@pop' }]],
  },
});

monaco.languages.register({ id: 'hurl', extensions: ['.hurl'], aliases: ['Hurl'] });
monaco.languages.setLanguageConfiguration('hurl', {
  comments: { lineComment: '#' },
  brackets: [['{', '}'], ['[', ']']],
  autoClosingPairs: [{ open: '{', close: '}' }, { open: '[', close: ']' }, { open: '"', close: '"' }],
});
monaco.languages.setMonarchTokensProvider('hurl', {
  defaultToken: '',
  tokenizer: {
    root: [
      [/^\s*#.*$/, 'comment'],
      [/^\s*(?:HTTP(?:\/[\d.]+)?|[A-Z]+)(?=\s|$)/, 'keyword'],
      [/^\s*\[[A-Za-z]+\]\s*(?=#|$)/, 'keyword'],
      [/^(\s*[\w\-.[\]@$]+)(\s*:)/, ['type', 'delimiter']],
      [/```.*$/, 'string', '@fence'],
      { include: '@text' },
      [/#.*$/, 'comment'],
      [/\b(?:not|exists|contains|includes|startsWith|endsWith|matches|is[A-Z]\w+)\b|[=!<>]=|[<>]/, 'keyword'],
      [/\b(?:true|false|null)\b/, 'keyword'],
      [/[\w/.:-]*[A-Za-z][\w/.:-]*/, ''],
      [/-?\d+(?:\.\d+)?/, 'number'],
    ],
    text: [VARIABLE, [/"(?:[^"\\]|\\.)*"(?=\s*:)/, 'string.key.json'], [/"(?:[^"\\]|\\.)*"/, 'string'], [/\/(?:[^/\\\s]|\\.)+\/(?=\s|$)/, 'regexp']],
    fence: [[/^.*```/, 'string', '@pop'], VARIABLE, [/[^{]+|\{/, 'string']],
  },
});

/** Une requête envoyée, et ce qui en revient. */
export class HttpExchange {
  answer?: HttpAnswer;
  error?: string;
  /** Contenu de la réponse, mis en forme. */
  model?: monaco.editor.ITextModel;
  view?: monaco.editor.ICodeEditorViewState | null;
  /** Volet choisi : contenu, en-têtes ou vérifications. */
  part: 'body' | 'headers' | 'checks' = 'body';
  /** Appel d'un fichier .hurl : valeurs retenues et vérifications. */
  step?: HurlStep;
  state: 'waiting' | 'running' | 'done' = 'running';

  constructor(public method: string, public url: string) {}

  get failed(): boolean {
    return this.error !== undefined || !!this.step?.checks.some((c) => !c.ok);
  }

  finish({ answer, error }: { answer?: HttpAnswer; error?: string }): void {
    this.state = 'done';
    this.answer = answer;
    this.error = error;
    if (!answer?.text) return;
    const language = languageOfType(headerOf(answer.headers, 'content-type') ?? '');
    // Un JSON mal annoncé est mis en forme aussi ; un simple nombre ou un mot reste du texte.
    const json = language === 'json' || /^\s*[[{]/.test(answer.text) ? prettyJson(answer.text) : undefined;
    this.model = monaco.editor.createModel(json ?? answer.text, json === undefined ? language : 'json');
  }
}

/** Ce que montre un onglet de réponse : une requête, ou les appels successifs d'un fichier .hurl. */
export class HttpRun {
  onChange: () => void = () => {};
  /** Rien n'est parti : le fichier a une erreur. */
  error?: string;
  ended = false;
  /** Appel choisi à la main ; sinon, le dernier lancé. */
  private chosen?: HttpExchange;
  private closed = false;

  constructor(readonly exchanges: HttpExchange[], readonly chained: boolean, readonly stop: () => void) {}

  get shown(): HttpExchange {
    return this.chosen ?? this.exchanges.findLast((x) => x.state !== 'waiting') ?? this.exchanges[0];
  }
  choose(exchange: HttpExchange): void {
    this.chosen = exchange;
    this.onChange();
  }

  update(change: () => void): void {
    if (this.closed) return;
    change();
    this.onChange();
  }

  step(index: number, step: HurlStep): void {
    const x = this.exchanges[index];
    this.update(() => {
      Object.assign(x, { step, method: step.method, url: step.url, state: 'running' });
      if (!step.done) return;
      x.finish(step);
      if (x.failed) x.part = 'checks';
    });
  }

  /** L'onglet est fermé, ou un autre envoi prend la place : la réponse n'intéresse plus personne. */
  dispose(): void {
    if (!this.ended) this.stop();
    this.closed = true;
    for (const x of this.exchanges) x.model?.dispose();
  }
}

const bytes = (n: number) => (n < 1000 ? tr`${n} o` : n < 1e6 ? tr`${oneDecimal(n / 1000)} ko` : tr`${oneDecimal(n / 1e6)} Mo`);
const duration = (ms: number) => (ms < 1000 ? `${ms} ms` : `${oneDecimal(ms / 1000)} s`);

/** Volet d'un côté de l'éditeur qui montre une réponse. */
export class HttpPane {
  /** Ligne du fichier à montrer. */
  onLine: (line: number) => void = () => {};
  private readonly steps = h('div', { class: 'http-steps', role: 'listbox', ariaLabel: tr`Appels` });
  private readonly bar = h('div', { class: 'http-bar' });
  private readonly note = h('div', { class: 'http-note' });
  private readonly host = h('div', { class: 'editor-host monaco-component', hidden: true });
  private readonly details = h('div', { class: 'http-details', tabIndex: 0 });
  readonly element = h('div', { class: 'http', hidden: true, role: 'document', ariaLabel: tr`Réponse HTTP` }, this.steps, this.bar, this.note, this.host, this.details);
  private editor?: monaco.editor.IStandaloneCodeEditor;
  private font: monaco.editor.IEditorOptions = {};
  private run?: HttpRun;
  /** Réponse que montre l'éditeur. */
  private inEditor?: HttpExchange;

  show(run: HttpRun | undefined): void {
    this.keep();
    if (this.run) this.run.onChange = () => {};
    this.run = run;
    this.element.hidden = !run;
    if (!run) {
      this.host.hidden = true;
      return this.setModel(undefined);
    }
    run.onChange = () => this.render();
    this.render();
  }

  focus(): void {
    if (this.host.hidden) this.details.focus();
    else this.editor?.focus();
  }

  setFont(options: monaco.editor.IEditorOptions): void {
    this.font = options;
    this.editor?.updateOptions(options);
    if (options.fontSize) this.details.style.fontSize = `${options.fontSize}px`;
  }

  /** Retient le défilement de la réponse affichée. */
  private keep(): void {
    if (this.inEditor?.model && this.editor?.getModel() === this.inEditor.model) this.inEditor.view = this.editor.saveViewState();
  }

  private setModel(x: HttpExchange | undefined): void {
    if (x === this.inEditor && this.editor?.getModel() === (x?.model ?? null)) return;
    this.keep();
    this.inEditor = x;
    this.editor?.setModel(x?.model ?? null);
    if (x?.view) this.editor?.restoreViewState(x.view);
  }

  private render(): void {
    const run = this.run!;
    const x = run.shown;
    const { answer: a, model, step } = x;
    this.renderSteps(run, x);
    const checks = step && (step.checks.length || step.captures.length) ? step : undefined;
    const part = x.part === 'checks' && !checks ? 'body' : x.part;
    const choice = (label: string, value: HttpExchange['part'], extra = '') => h('button', {
      class: `${part === value ? 'chosen' : ''} ${extra}`, ariaPressed: String(part === value),
      onclick: () => {
        // Choisir une partie, c'est aussi vouloir garder cet appel sous les yeux.
        x.part = value;
        run.choose(x);
      },
    }, label);
    const wrong = checks?.checks.filter((c) => !c.ok).length ?? 0;
    this.bar.replaceChildren(...[
      a && h('strong', { class: statusClass(a.status) }, `${a.status} ${a.reason}`.trim()),
      a && h('span', { class: 'http-figures' }, `${duration(a.ms)} · ${bytes(a.size)}`),
      h('span', { class: 'http-url', title: `${a?.method ?? x.method} ${a?.url ?? x.url}` }, `${a?.method ?? x.method} ${a?.url ?? x.url}`),
      checks && choice(checks.checks.length ? tr`Vérifications ${checks.checks.length - wrong}/${checks.checks.length}` : tr`Valeurs`, 'checks', wrong ? 'wrong' : ''),
      a && choice(tr`Contenu`, 'body'),
      a && choice(tr`En-têtes`, 'headers'),
      !run.ended && h('button', { onclick: run.stop }, tr`Annuler`),
    ].filter((e) => !!e));
    const { redirects = [], incomplete } = a ?? {};
    const notes = [
      // Le volet montre déjà l'erreur quand il n'y a pas de réponse.
      a && x.error,
      redirects.length && tr`Après ${redirects.length} redirection${redirects.length > 1 ? 's' : ''}, depuis ${redirects[0].url}`,
      incomplete && !x.error && tr`Réponse incomplète : ${incomplete}`,
      step && step.tries > 1 && tr`${step.tries} essais`,
    ].filter((n) => !!n);
    this.note.hidden = !notes.length;
    this.note.classList.toggle('error-text', !!a && !!x.error);
    this.note.textContent = notes.join('\n');

    const body = !!model && part === 'body' && !run.error;
    this.host.hidden = !body;
    this.details.hidden = body;
    if (body) {
      this.editor ??= monaco.editor.create(this.host, { readOnly: true, automaticLayout: true, minimap: { enabled: false }, scrollBeyondLastLine: false, wordWrap: 'on', fixedOverflowWidgets: true, renderValidationDecorations: 'off', ...this.font, model: null });
      this.setModel(x);
    } else {
      this.setModel(undefined);
      this.details.replaceChildren(...(run.error ? [h('p', { class: 'hint error-text' }, run.error)] : part === 'checks' ? this.describeChecks(checks!) : this.describe(x, part === 'headers')));
    }
  }

  private renderSteps(run: HttpRun, shown: HttpExchange): void {
    const { exchanges, chained, ended } = run;
    this.steps.hidden = !chained;
    if (!chained) return;
    const top = this.steps.scrollTop;
    this.steps.replaceChildren(...exchanges.map((x) => {
      const [name, kind] = x.step?.skipped ? ['debug-step-over', ''] : x.state === 'waiting' ? ['circle-large-outline', ''] : x.state === 'running' ? ['loading', 'codicon-modifier-spin'] : x.failed ? ['error', 'm-error'] : ['pass', 'm-pass'];
      const pick = () => run.choose(x);
      return h('div', { class: `row ${x === shown ? 'selected' : ''} ${x.state === 'waiting' ? 'waiting' : ''}`, role: 'option', ariaSelected: String(x === shown), tabIndex: 0, title: `${x.method} ${x.url}`, onclick: pick, onkeydown: (e: KeyboardEvent) => e.key === 'Enter' && pick() },
        icon(name, kind), h('span', {}, `${x.method} ${x.url}`), h('small', {}, x.step?.skipped ? tr`passé` : x.state === 'waiting' ? (ended ? tr`non lancé` : '') : x.answer ? `${x.answer.status} · ${duration(x.answer.ms)}` : ''));
    }));
    this.steps.scrollTop = top;
    this.steps.querySelector('.selected')?.scrollIntoView({ block: 'nearest' });
  }

  private describeChecks({ checks, captures }: HurlStep): HTMLElement[] {
    return [
      ...checks.map((c) => h('div', { class: 'row check', tabIndex: 0, title: tr`Voir la ligne`, onclick: () => this.onLine(c.line), onkeydown: (e: KeyboardEvent) => e.key === 'Enter' && this.onLine(c.line) },
        icon(c.ok ? 'pass' : 'error', c.ok ? 'm-pass' : 'm-error'), h('span', {}, c.text), c.detail && h('small', {}, c.detail))),
      ...(captures.length ? list(tr`Valeurs retenues`, captures) : []),
    ];
  }

  private describe({ answer, error, state, step }: HttpExchange, headers: boolean): HTMLElement[] {
    if (step?.skipped) return [h('p', { class: 'hint' }, tr`Appel passé : « skip: true ».`)];
    if (state === 'waiting') return [h('p', { class: 'hint' }, this.run!.ended ? tr`Cet appel n’a pas été lancé.` : tr`Cet appel attend les précédents.`)];
    if (state === 'running') return [h('p', { class: 'hint' }, icon('loading', 'codicon-modifier-spin'), tr` En attente de la réponse…`)];
    if (!answer) return [h('p', { class: 'hint error-text' }, error)];
    if (!headers) return [h('p', { class: 'hint' }, answer.size ? tr`Contenu binaire (${headerOf(answer.headers, 'content-type') ?? tr`type inconnu`}), non affiché.` : tr`Réponse sans contenu.`)];
    return [
      ...list(tr`Réponse`, answer.headers),
      ...(answer.redirects.length ? list(tr`Redirections`, answer.redirects.map((r) => [String(r.status), r.url])) : []),
      ...list(tr`Requête envoyée`, answer.sent),
    ];
  }
}
const statusClass = (status: number) => `http-status s${Math.floor(status / 100)}`;
const list = (title: string, all: [string, string][]) => [h('h3', {}, title), h('dl', {}, ...all.flatMap(([name, value]) => [h('dt', {}, name), h('dd', {}, value)]))];

const isHttp = (model: monaco.editor.ITextModel | null) => !!model && ['http', 'hurl'].includes(model.getLanguageId());

/** Envoi depuis l'éditeur : bouton, raccourci ou palette. */
export class HttpClient {
  private next = 0;
  /** Fichiers .hurl en cours. */
  private readonly running = new Map<number, HttpRun>();

  constructor(private readonly editors: EditorArea) {
    // `count` : pour un fichier .hurl, nombre d'appels à lancer.
    monaco.editor.registerCommand('triskell.http', (_a, uri: monaco.Uri, line: number, count?: number) => {
      const model = monaco.editor.getModel(uri);
      if (model) this.start(model, line, count);
    });
    on('hurl-step', ({ id, index, step }) => {
      if (step) this.running.get(id)?.step(index, step);
      else this.end(id);
    });
    const selector = (language: string) => ['file', 'untitled'].map((scheme) => ({ language, scheme }));
    const lens = (model: monaco.editor.ITextModel, line: number, title: string, tooltip: string, count?: number): monaco.languages.CodeLens =>
      ({ range: new monaco.Range(line, 1, line, 1), command: { id: 'triskell.http', title, tooltip, arguments: [model.uri, line, count] } });
    const provide = (language: string, lenses: (model: monaco.editor.ITextModel) => monaco.languages.CodeLens[]) => monaco.languages.registerCodeLensProvider(selector(language), {
      onDidChange: editors.lenses.event,
      provideCodeLenses: (model) => ({ lenses: this.folder(model)?.trusted ? lenses(model) : [], dispose: () => {} }),
    });
    provide('http', (model) => parseHttp(model.getValue()).requests.map(({ line }) => lens(model, line, tr`$(play) Envoyer`, tr`Envoyer cette requête (Ctrl+Entrée)`)));
    provide('hurl', (model) => {
      const { entries } = parseHurl(model.getValue());
      return entries.flatMap(({ line }, i) => [
        ...(!i && entries.length > 1 ? [lens(model, line, tr`$(run-all) Tout lancer`, tr`Lancer tous les appels du fichier, jusqu’au premier échec`, entries.length)] : []),
        lens(model, line, i ? tr`$(play) Lancer jusqu’ici` : tr`$(play) Lancer`, i ? tr`Lancer les appels du début du fichier à celui-ci (Ctrl+Entrée)` : tr`Lancer cet appel seul (Ctrl+Entrée)`, i + 1),
      ]);
    });
    editors.eachGroup((group) => {
      group.response.onLine = (line) => editors.revealSource(group.active!.path, line);
      group.editor.addAction({
        id: 'triskell.http.send', label: tr`Envoyer la requête HTTP`, contextMenuGroupId: 'navigation', contextMenuOrder: 0, precondition: 'editorLangId == http || editorLangId == hurl',
        keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter], run: () => this.sendAtCursor(),
      });
    });
  }

  /** Un nouveau fichier n'est encore dans aucun dossier : celui qu'on utilise compte. */
  private folder(model: monaco.editor.ITextModel) {
    return model.uri.scheme === 'file' ? folderOf(pathOf(model.uri)) : activeFolder();
  }

  /** La requête qui contient le curseur ; dans un fichier .hurl, les appels qui la précèdent aussi. */
  sendAtCursor(): void {
    const { editor, focused } = this.editors;
    const model = editor.getModel();
    if (!focused.active?.doc || !isHttp(model)) return toast(tr`Ouvrez d’abord un fichier .http ou .hurl`);
    this.start(model!, editor.getPosition()?.lineNumber ?? 1);
  }

  /** Fin d'un fichier .hurl. */
  private end(id: number, error?: string): void {
    const run = this.running.get(id);
    this.running.delete(id);
    run?.update(() => Object.assign(run, { ended: true, error }));
  }

  private start(model: monaco.editor.ITextModel, line: number, count?: number): void {
    const text = model.getValue();
    const path = this.editors.pathOfModel(model);
    if (!path) return;
    const id = ++this.next;
    const from = isUntitled(path) ? '' : path;
    const root = this.folder(model)?.root;
    const stop = () => void api.httpCancel(id);
    // Une erreur reste dans le volet : elle peut citer une adresse, qui n'a rien à faire dans le journal.
    if (model.getLanguageId() === 'hurl') {
      const file = parseHurl(text);
      const last = count ?? file.entries.indexOf(entryAt(file, line)!) + 1;
      if (!last && !file.error) return toast(tr`Aucune requête sous le curseur`);
      const entries: Pick<HurlEntry, 'method' | 'address'>[] = file.error ? [{ method: '', address: '' }] : file.entries.slice(0, last);
      const run = new HttpRun(entries.map((e) => Object.assign(new HttpExchange(e.method, e.address), { state: 'waiting' as const })), !file.error, stop);
      this.running.set(id, run);
      this.editors.showResponse(path, run);
      api.hurlRun(id, from, text, last, root).catch((e) => this.end(id, cleanError(e)));
      return;
    }
    const request = requestAt(parseHttp(text), line);
    if (!request) return toast(tr`Aucune requête sous le curseur`);
    const exchange = new HttpExchange(request.method, request.url);
    const run = new HttpRun([exchange], false, stop);
    this.editors.showResponse(path, run);
    const end = (result: { answer?: HttpAnswer; error?: string }) => run.update(() => ((run.ended = true), exchange.finish(result)));
    api.httpSend(id, from, text, request.line, root).then((answer) => end({ answer }), (e) => end({ error: cleanError(e) }));
  }
}
