/** Fichiers .sql : lancer une requête dans la vue SQL. */
import * as monaco from 'monaco-editor';
import { type SqlStatement, sqlStatementAt, sqlStatements } from '../shared/sql';
import { activeFolder, folderOf, pathOf } from './context';
import type { EditorArea } from './editor';
import { toast } from './ui';
import { tr } from '../shared/i18n';

/** Au-delà, c'est une sauvegarde de base, pas des requêtes à lancer une à une. */
const MAX_LENSES = 200;
const MAX_TEXT = 500_000;

export class SqlFiles {
  onRun: (sql: string) => void = () => {};

  constructor(private readonly editors: EditorArea) {
    monaco.editor.registerCommand('triskell.sql', (_a, uri: monaco.Uri, offset: number) => {
      const model = monaco.editor.getModel(uri);
      if (model) this.start(sqlStatementAt(model.getValue(), offset));
    });
    monaco.languages.registerCodeLensProvider(['file', 'untitled'].map((scheme) => ({ language: 'sql', scheme })), {
      onDidChange: editors.lenses.event,
      provideCodeLenses: (model) => {
        const folder = model.uri.scheme === 'file' ? folderOf(pathOf(model.uri)) : activeFolder();
        const all = folder?.trusted && model.getValueLength() < MAX_TEXT ? sqlStatements(model.getValue()) : [];
        return {
          lenses: all.length > MAX_LENSES ? [] : all.map(({ line, from }) => ({
            range: new monaco.Range(line, 1, line, 1),
            command: { id: 'triskell.sql', title: tr`$(play) Lancer`, tooltip: tr`Lancer cette requête dans la vue SQL, en lecture seule (Ctrl+Entrée)`, arguments: [model.uri, from] },
          })),
          dispose: () => {},
        };
      },
    });
    editors.eachGroup((group) => {
      group.editor.addAction({
        id: 'triskell.sql.file', label: tr`Lancer la requête SQL`, contextMenuGroupId: 'navigation', contextMenuOrder: 0, precondition: 'editorLangId == sql',
        keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter], run: () => this.runAtCursor(),
      });
    });
  }

  /** Le texte sélectionné, sinon la requête sous le curseur. */
  runAtCursor(): void {
    const { editor, focused } = this.editors;
    const model = editor.getModel();
    if (!focused.active?.doc || model?.getLanguageId() !== 'sql') return toast(tr`Ouvrez d’abord un fichier .sql`);
    const selection = editor.getSelection();
    if (selection && !selection.isEmpty()) {
      const chosen = sqlStatements(model.getValueInRange(selection));
      if (chosen.length > 1) return toast(tr`Une requête à la fois : la sélection en contient ${chosen.length}`, 'error');
      return this.start(chosen[0]);
    }
    this.start(sqlStatementAt(model.getValue(), model.getOffsetAt(editor.getPosition()!)));
  }

  private start(statement?: SqlStatement): void {
    if (statement) this.onRun(statement.text.replaceAll('\r\n', '\n'));
    else toast(tr`Aucune requête sous le curseur`);
  }
}
