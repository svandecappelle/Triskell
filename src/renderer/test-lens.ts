/** Boutons au-dessus des tests : lancer, déboguer, mesurer, et dernier résultat. */
import * as monaco from 'monaco-editor';
import { isTestFile, testLines } from '../shared/test-lines';
import { runnerName } from '../shared/test-setup';
import type { TestItem } from '../shared/types';
import { dirname, folderOf, languageOf, pathOf, pytestPatterns, settingsOf, workspace } from './context';
import type { EditorArea } from './editor';
import { ICONS, NAMES, type TestsView } from './tests';
import { toast } from './ui';
import { tr } from '../shared/i18n';

export class TestLenses {
  constructor(private readonly editors: EditorArea, private readonly tests: TestsView) {
    const actions: Record<string, (item: TestItem) => unknown> = {
      run: (item) => tests.runFromCode(item),
      coverage: (item) => tests.runFromCode(item, 'some'),
      debug: (item) => tests.onDebug(item),
      output: (item) => tests.showOutput(item),
    };
    monaco.editor.registerCommand('triskell.test', (_a, action: string, item: TestItem) => void actions[action](item));
    const provider: monaco.languages.CodeLensProvider = {
      onDidChange: editors.lenses.event,
      provideCodeLenses: (model) => {
        const lenses = this.items(model).flatMap(({ line, item }) => {
          const range = new monaco.Range(line, 1, line, 1);
          const button = (id: string, title: string, tooltip: string) => ({ range, command: { id: 'triskell.test', title, tooltip, arguments: [id, item] } });
          const { state, ms } = tests.result(item);
          const by = (purpose: 'run' | 'debug' | 'coverage') => runnerName(settingsOf(item.target), item.language, !!workspace.remote, purpose);
          const all = { go: tr`le paquet`, python: tr`le fichier`, perl: '' }[item.language];
          return [
            button('run', tr`$(play) Lancer${item.name || !all ? '' : ` ${all}`}`, tr`Enregistre puis lance (${by('run')})`),
            button('debug', tr`$(debug-alt) Déboguer`, tr`S’arrête aux points d’arrêt (${by('debug')})`),
            button('coverage', tr`$(run-coverage) Couverture`, tr`Lance et marque les lignes atteintes (${by('coverage')})`),
            ...(state === 'unknown' ? [] : [button('output', `$(${ICONS[state]}${state === 'running' ? '~spin' : ''}) ${NAMES[state][0].toUpperCase()}${NAMES[state].slice(1)}${ms ? tr` en ${ms} ms` : ''}`, tr`Voir la sortie du dernier lancement`)]),
          ];
        });
        return { lenses, dispose: () => {} };
      },
    };
    for (const language of ['go', 'python', 'perl']) monaco.languages.registerCodeLensProvider({ language, scheme: 'file' }, provider);
    // Monaco attend 250 ms de calme avant de redemander les boutons : des résultats en rafale les repousseraient jusqu'à la fin.
    let timer = 0;
    let last = 0;
    tests.onResults = () => {
      timer ||= window.setTimeout(() => {
        timer = 0;
        last = Date.now();
        editors.lenses.fire(provider);
      }, Math.max(0, last + 500 - Date.now()));
    };
  }

  private items(model: monaco.editor.ITextModel): { line: number; item: TestItem }[] {
    const path = pathOf(model.uri);
    const language = languageOf(path);
    const folder = folderOf(path);
    if (!language || !folder?.trusted || !isTestFile(language, path, pytestPatterns.get(folder.root))) return [];
    const target = language === 'go' ? dirname(path) : path;
    return testLines(language, model.getValue()).map(({ line, name }) => ({ line, item: { id: `${language}\0${target}\0${name}`, language, target, name, file: path } }));
  }

  /** Le test qui contient le curseur, ou à défaut tout le fichier. */
  async runAtCursor(): Promise<void> {
    const { editor } = this.editors;
    const model = editor.getModel();
    const line = editor.getPosition()?.lineNumber ?? 1;
    const items = model ? this.items(model) : [];
    const found = items.findLast((i) => i.line <= line) ?? items[0];
    if (!found) return toast(tr`Aucun test dans ce fichier`);
    await this.tests.runFromCode(found.item);
  }
}
