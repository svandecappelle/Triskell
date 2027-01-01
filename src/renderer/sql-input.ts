/** Saisie d'une requête SQL : plusieurs lignes, couleurs, noms proposés, historique. */
import * as monaco from 'monaco-editor';
import { namedTables, qualifier, SQL_KEYWORDS, sqlName, sqlStatementAt } from '../shared/sql';
import type { DbSchema } from '../shared/types';
import { h } from './ui';
import { tr } from '../shared/i18n';

const MAX_HISTORY = 100;
/** Une requête énorme, lancée depuis un fichier, n'a pas sa place ici. */
const MAX_TEXT = 10_000;
const MIN_HEIGHT = 26;
const MAX_HEIGHT = 150;

function read(key: string): string[] {
  try {
    const list = JSON.parse(localStorage.getItem(key) ?? '[]');
    return Array.isArray(list) ? list.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export class SqlInput {
  readonly element = h('div', { class: 'sql-input monaco-component' });
  onRun: () => void = () => {};

  /** `key` : où garder les requêtes lancées, pour ce dossier. */
  constructor(private readonly key: () => string) {}

  get history(): string[] {
    return read(this.key());
  }

  /** Créé au premier affichage : la vue SQL ne sert pas à tout le monde. */
  private editor?: monaco.editor.IStandaloneCodeEditor;
  private fontSize = 13;
  /** Place dans l'historique ; 0 : ce qui est en train d'être écrit. */
  private at = 0;
  private draft = '';

  ensure(): monaco.editor.IStandaloneCodeEditor {
    if (this.editor) return this.editor;
    const editor = (this.editor = monaco.editor.create(this.element, {
      value: '', language: 'sql', ariaLabel: tr`Requête SQL`, placeholder: tr`select … (Ctrl+Entrée pour lancer, lecture seule)`,
      automaticLayout: true, minimap: { enabled: false }, lineNumbers: 'off', glyphMargin: false, folding: false, lineDecorationsWidth: 6, lineNumbersMinChars: 0,
      scrollBeyondLastLine: false, renderLineHighlight: 'none', overviewRulerLanes: 0, hideCursorInOverviewRuler: true, wordWrap: 'on', fixedOverflowWidgets: true,
      // Tab accepte une proposition, et sinon passe au bouton suivant.
      tabFocusMode: true, padding: { top: 3, bottom: 3 }, scrollbar: { alwaysConsumeMouseWheel: false, verticalScrollbarSize: 8 }, stickyScroll: { enabled: false },
      fontSize: this.fontSize, fontFamily: "'JetBrains Mono', 'DejaVu Sans Mono', monospace", wordBasedSuggestions: 'off', dropIntoEditor: { enabled: false },
    }));
    editor.getModel()!.setEOL(monaco.editor.EndOfLineSequence.LF);
    const fit = () => (this.element.style.height = `${Math.max(MIN_HEIGHT, Math.min(MAX_HEIGHT, editor.getContentHeight()))}px`);
    editor.onDidContentSizeChange(fit);
    fit();
    const first = editor.createContextKey<boolean>('sqlFirstLine', true);
    const last = editor.createContextKey<boolean>('sqlLastLine', true);
    const edges = () => {
      const line = editor.getPosition()?.lineNumber ?? 1;
      first.set(line === 1);
      last.set(line === editor.getModel()!.getLineCount());
    };
    editor.onDidChangeCursorPosition(edges);
    editor.onDidChangeModelContent(edges);
    const action = (id: string, label: string, keybinding: number, run: () => void, keybindingContext?: string) => editor.addAction({ id, label, keybindings: [keybinding], keybindingContext, run });
    action('triskell.sql.run', tr`Lancer la requête`, monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => this.onRun());
    action('triskell.sql.older', tr`Requête précédente`, monaco.KeyCode.UpArrow, () => this.step(1), 'sqlFirstLine && !suggestWidgetVisible');
    action('triskell.sql.newer', tr`Requête suivante`, monaco.KeyCode.DownArrow, () => this.step(-1), 'sqlLastLine && !suggestWidgetVisible');
    return editor;
  }

  get value(): string {
    return this.editor?.getValue() ?? '';
  }
  set value(text: string) {
    const editor = this.ensure();
    const model = editor.getModel()!;
    // Reste annulable.
    editor.executeEdits('historique', [{ range: model.getFullModelRange(), text }]);
    editor.setPosition(model.getFullModelRange().getEndPosition());
  }

  owns(model: monaco.editor.ITextModel): boolean {
    return !!this.editor && model === this.editor.getModel();
  }

  focus(): void {
    this.ensure().focus();
  }

  setFontSize(size: number): void {
    this.fontSize = size;
    this.editor?.updateOptions({ fontSize: size });
  }

  /** Relu à chaque fois : une autre fenêtre a pu y écrire. */
  remember(sql: string): void {
    this.at = 0;
    if (!sql || sql.length > MAX_TEXT) return;
    const list = [sql, ...this.history.filter((x) => x !== sql)].slice(0, MAX_HISTORY);
    try {
      localStorage.setItem(this.key(), JSON.stringify(list));
    } catch {
      // Place épuisée : l'historique attendra.
    }
  }

  private step(by: number): void {
    const list = this.history;
    const to = this.at + by;
    if (to < 0 || to > list.length) return;
    if (!this.at) this.draft = this.value;
    this.at = to;
    this.value = to ? list[to - 1] : this.draft;
  }
}

const K = monaco.languages.CompletionItemKind;
/** Tables et colonnes de la base affichée, dans la saisie et les fichiers .sql ; `schema` : vide si aucune base n'est ouverte. */
export function completeSql(schema: (model: monaco.editor.ITextModel) => Promise<DbSchema>): void {
  monaco.languages.registerCompletionItemProvider('sql', {
    triggerCharacters: ['.'],
    provideCompletionItems: async (model, position, _context, token) => {
      const tables = await schema(model);
      if (token.isCancellationRequested) return null;
      const text = model.getValue();
      const offset = model.getOffsetAt(position);
      const word = model.getWordUntilPosition(position);
      const range = new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, position.column);
      const named = namedTables(sqlStatementAt(text, offset)?.text ?? '');
      const used = named.flatMap((n) => {
        const table = tables.find((t) => t.name === n.name && (n.schema ? t.schema === n.schema : t.schema === 'public')) ?? (n.schema ? undefined : tables.find((t) => t.name === n.name));
        return table ? [{ ...n, table }] : [];
      });
      const column = (table: DbSchema[number], order: string) => table.columns.map((c): monaco.languages.CompletionItem =>
        ({ label: { label: c.name, description: `${table.name} · ${c.type}` }, kind: K.Field, insertText: sqlName(c.name), filterText: c.name, sortText: `${order}${c.name}`, range }));
      const list = (from: DbSchema, bare = false) => from.map((t): monaco.languages.CompletionItem =>
        ({ label: { label: t.name, description: t.schema }, kind: K.Struct, insertText: bare || t.schema === 'public' ? sqlName(t.name) : `${sqlName(t.schema)}.${sqlName(t.name)}`, filterText: t.name, sortText: `1${t.name}`, range }));
      const unique = (items: monaco.languages.CompletionItem[]) => [...new Map(items.map((i) => [JSON.stringify([i.label, i.kind]), i])).values()];
      const before = qualifier(model.getValueInRange(new monaco.Range(Math.max(1, position.lineNumber - 1), 1, position.lineNumber, position.column)));
      if (before !== undefined) {
        const of = used.find((u) => u.alias === before) ?? used.find((u) => !u.alias && u.name === before);
        return { suggestions: of ? column(of.table, '0') : list(tables.filter((t) => t.schema === before), true) };
      }
      return {
        suggestions: [
          ...unique(used.flatMap((u) => column(u.table, '0'))), ...list(tables),
          ...SQL_KEYWORDS.map((k): monaco.languages.CompletionItem => ({ label: k, kind: K.Keyword, insertText: k, sortText: `2${k}`, range })),
        ],
      };
    },
  });
}
