/** Dans l'éditeur : numéros des lignes atteintes ou oubliées par les derniers tests lancés avec la couverture. */
import * as monaco from 'monaco-editor';
import type { CoverageReport, FileCoverage } from '../shared/types';
import type { EditorArea } from './editor';
import type { Doc, Group } from './editor-group';
import { tr } from '../shared/i18n';

const LABELS = { hit: tr`Ligne lancée par les tests`, partial: tr`Ligne lancée en partie`, miss: tr`Ligne jamais lancée par les tests` };

export class CoverageMarks {
  private files = new Map<string, FileCoverage>();
  private readonly groups: Group[] = [];
  /** Marques posées sur chaque texte : elles y restent d'un onglet et d'un côté à l'autre. */
  private readonly drawn = new WeakMap<monaco.editor.ITextModel, { file?: FileCoverage; ids: string[] }>();

  constructor(editors: EditorArea) {
    editors.eachGroup((group) => {
      this.groups.push(group);
      group.editor.onDidChangeModel(() => this.draw(group.active?.doc));
    });
  }

  set(report?: CoverageReport): void {
    this.files = new Map(report?.files.map((f) => [f.path, f]));
    for (const g of this.groups) this.draw(g.active?.doc);
  }

  private draw(doc?: Doc): void {
    if (!doc) return;
    const { model } = doc;
    const file = this.files.get(doc.path);
    let state = this.drawn.get(model);
    if (state?.file === file) return;
    if (!state) {
      this.drawn.set(model, (state = { ids: [] }));
      model.onDidChangeContent((e) => this.forget(model, e.changes));
    }
    state.file = file;
    // Le texte doit être celui qui a été testé.
    const same = file && file.mtime === doc.mtime && model.getAlternativeVersionId() === doc.saved;
    state.ids = model.deltaDecorations(state.ids, same ? (['hit', 'partial', 'miss'] as const).flatMap((kind) => file[kind].filter((l) => l <= model.getLineCount()).map((line) => ({
      range: new monaco.Range(line, 1, line, 1),
      options: {
        description: 'couverture',
        lineNumberClassName: `cov-${kind}`,
        lineNumberHoverMessage: { value: LABELS[kind] },
        stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
        ...(kind === 'miss' && { overviewRuler: { color: getComputedStyle(document.documentElement).getPropertyValue('--error').trim(), position: monaco.editor.OverviewRulerLane.Center } }),
      },
    }))) : []);
  }

  /** Une ligne modifiée n'a plus été testée ; les autres gardent leur marque et suivent le texte. */
  private forget(model: monaco.editor.ITextModel, changes: monaco.editor.IModelContentChange[]): void {
    const state = this.drawn.get(model)!;
    if (!state.ids.length) return;
    const mine = new Set(state.ids);
    const touched = new Set<string>();
    // Les changements vont du bas vers le haut du texte : ceux du dessus décalent ceux du dessous.
    let shift = 0;
    for (const c of [...changes].sort((a, b) => a.rangeOffset - b.rangeOffset)) {
      const added = c.text.split('\n').length - 1;
      const first = c.range.startLineNumber + shift;
      // Insérer des lignes entières ne change pas celle qui suit.
      const whole = c.range.startColumn === 1 && c.range.endColumn === 1 && (!c.text || c.text.endsWith('\n'));
      const last = first + added - (whole ? 1 : 0);
      if (last >= first) for (const d of model.getLinesDecorations(first, last)) if (mine.has(d.id)) touched.add(d.id);
      shift += added - (c.range.endLineNumber - c.range.startLineNumber);
    }
    if (!touched.size) return;
    model.deltaDecorations([...touched], []);
    state.ids = state.ids.filter((id) => !touched.has(id));
  }
}
