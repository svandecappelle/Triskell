/** Marque-pages des fichiers, gardés avec la session du dossier. */
import * as monaco from 'monaco-editor';
import { type Bookmark, follow, relocate } from '../shared/bookmarks';
import { tr } from '../shared/i18n';
import type { Session } from '../shared/types';
import { isUntitled, pathOf } from './context';

type Model = monaco.editor.ITextModel;

export class Bookmarks {
  /** Triés par ligne. */
  readonly files = new Map<string, Bookmark[]>();
  private readonly marks = new WeakMap<Model, string[]>();
  onChange: () => void = () => {};

  constructor() {
    monaco.editor.onDidCreateModel((model) => {
      if (model.uri.scheme !== 'file') return;
      const path = pathOf(model.uri);
      const list = this.files.get(path);
      if (list) {
        const lines = model.getLinesContent();
        this.set(path, list.map((b) => ({ ...b, line: relocate(b, lines) })));
      }
      model.onDidChangeContent((e) => {
        const now = this.files.get(path);
        if (now) this.set(path, now.map((b) => ({ ...b, line: Math.min(model.getLineCount(), e.isFlush ? relocate(b, model.getLinesContent()) : follow(b.line, e.changes)) })));
      });
    });
  }

  toggle(path: string | null, line: number): void {
    if (!path || isUntitled(path)) return;
    const list = this.files.get(path) ?? [];
    this.set(path, list.some((b) => b.line === line) ? list.filter((b) => b.line !== line) : [...list, { line, text: '' }]);
  }

  remove(path: string, line?: number): void {
    this.set(path, line === undefined ? [] : (this.files.get(path) ?? []).filter((b) => b.line !== line));
  }

  /** Marque-page suivant ou précédent, de fichier en fichier, en revenant au début. */
  next(path: string | null, line: number, step: 1 | -1): { path: string; line: number } | undefined {
    const all = this.all();
    const order = (b: { path: string; line: number }) => (b.path === path ? b.line - line : b.path < (path ?? '') ? -1 : 1);
    return step > 0 ? (all.find((b) => order(b) > 0) ?? all[0]) : (all.findLast((b) => order(b) < 0) ?? all.at(-1));
  }

  all(): { path: string; line: number; text: string }[] {
    return [...this.files].sort(([a], [b]) => (a < b ? -1 : 1)).flatMap(([path, list]) => list.map((b) => ({ path, ...b })));
  }

  restore(saved: Session['bookmarks']): void {
    for (const [path, list] of Map.groupBy(saved ?? [], (b) => b.path)) this.set(path, list.map(({ line, text }) => ({ line, text })));
  }

  renamed(from: string, to: string): void {
    for (const [path, list] of [...this.files]) {
      if (path !== from && !path.startsWith(`${from}/`)) continue;
      this.remove(path);
      this.set(to + path.slice(from.length), list);
    }
  }

  clear(): void {
    this.files.clear();
    this.onChange();
  }

  private set(path: string, list: Bookmark[]): void {
    const model = monaco.editor.getModel(monaco.Uri.file(path));
    const unique = [...new Map(list.map((b) => [b.line, b])).values()].sort((a, b) => a.line - b.line)
      .map((b) => (model ? { line: b.line, text: model.getLineContent(Math.min(b.line, model.getLineCount())).trim().slice(0, 200) } : b));
    if (unique.length) this.files.set(path, unique);
    else this.files.delete(path);
    if (model) {
      this.marks.set(model, model.deltaDecorations(this.marks.get(model) ?? [], unique.map(({ line }) => ({
        range: new monaco.Range(line, 1, line, 1),
        // Sur le numéro : la marge est aux points d'arrêt et à Git.
        options: { description: 'bookmark', lineNumberClassName: 'bookmark', lineNumberHoverMessage: { value: tr`Marque-page (Ctrl+F9)` }, overviewRuler: { color: { id: 'focusBorder' }, position: monaco.editor.OverviewRulerLane.Center } },
      }))));
    }
    this.onChange();
  }
}
