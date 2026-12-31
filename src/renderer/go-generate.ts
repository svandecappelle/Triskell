/** Génère du Go : squelette de test d'une fonction, méthodes manquantes d'une interface. */
import * as monaco from 'monaco-editor';
import type { Generated } from '../go-lsp/analyze';
import { api, folderOf, pathOf } from './context';
import type { EditorArea } from './editor';
import { attempt, pick, toast } from './ui';
import { tr } from '../shared/i18n';

/** « *T does not implement io.Reader (missing method Read) » */
const MISSING = /(?:^|\s)\*?([\p{L}_][\p{L}\p{N}_]*)(?:\[[^\]]*\])? does not implement ([\p{L}\p{N}_./-]+) \(missing method/u;

export class GoGenerator {
  constructor(private readonly editors: EditorArea) {
    monaco.editor.registerCommand('triskell.go', (_a, action: 'test' | 'implement', type?: string, name?: string) => void attempt(() => (action === 'test' ? this.test() : this.implement(type, name))));
    editors.onGenerate = (what) => void attempt(() => this[what]());
    const isGo = (path: string) => !!folderOf(path)?.trusted;
    monaco.languages.registerCodeActionProvider({ language: 'go', scheme: 'file' }, {
      provideCodeActions: (model, range, context) => {
        const actions: monaco.languages.CodeAction[] = [];
        const path = pathOf(model.uri);
        const add = (title: string, kind: string, ...args: unknown[]) => actions.push({ title, kind, command: { id: 'triskell.go', title, arguments: args } });
        if (!isGo(path)) return { actions, dispose() {} };
        for (const m of context.markers) {
          const [, type, name] = MISSING.exec(m.message) ?? [];
          // gopls propose déjà sa propre correction.
          if (type && m.source === 'go') add(tr`Ajouter à ${type} les méthodes de ${name}`, 'quickfix', 'implement', type, name);
        }
        const line = model.getLineContent(range.startLineNumber);
        const fn = /^func\s*(?:\([^)]*\)\s*)?([\p{L}_][\p{L}\p{N}_]*)/u.exec(line)?.[1];
        if (fn && !path.endsWith('_test.go')) add(tr`Générer un test de ${fn}`, 'refactor', 'test');
        const type = /^(?:type|\t)\s*([\p{L}_][\p{L}\p{N}_]*)(?:\[.*\])?\s+(?:struct|func|map|\[|[\p{L}_])/u.exec(line)?.[1];
        if (type && (line.startsWith('type') || /\bstruct\b/.test(line))) add(tr`Implémenter une interface avec ${type}…`, 'refactor', 'implement');
        return { actions, dispose() {} };
      },
    }, { providedCodeActionKinds: ['quickfix', 'refactor'] });
  }

  /** Fichier Go affiché, et position du curseur. */
  private place() {
    const { path, editor } = this.editors;
    const model = editor.getModel();
    const at = editor.getPosition();
    if (!path?.endsWith('.go') || !model || !at) {
      toast(tr`Ouvrez d’abord un fichier Go`);
      return;
    }
    return { path, at: { line: at.lineNumber - 1, character: at.column - 1 }, model, version: model.getVersionId() };
  }

  async test(): Promise<void> {
    const place = this.place();
    if (place) await this.apply(await api.goTest(place.path, place.at, this.editors.unsaved()));
  }

  /** `type` et `name` viennent d'une erreur de compilation ; sinon, le type est sous le curseur et l'interface se choisit. */
  async implement(type?: string, name?: string): Promise<void> {
    const place = this.place();
    if (!place) return;
    const all = api.goInterfaces(place.path, this.editors.unsaved());
    let chosen = name ? (await all).filter((i) => i.name === name || `${i.path}.${i.name.split('.').pop()}` === name) : [];
    if (chosen.length !== 1) {
      const list = chosen.length ? chosen : await all;
      const value = await pick(tr`Interface à implémenter`, list.map((i, n) => ({ label: i.name, detail: tr`${i.path ? `${i.path} · ` : ''}${i.methods} méthode${i.methods > 1 ? 's' : ''}`, value: String(n) })));
      if (value === null) return;
      chosen = [list[Number(value)]];
    }
    await this.apply(await api.goImplement(place.path, type ? { type } : { at: place.at }, chosen[0], this.editors.unsaved()));
  }

  private async apply(r: Generated): Promise<void> {
    if (r.error) return toast(r.error, 'error');
    if (r.file && r.text !== undefined) {
      await api.createEntry(r.file, false);
      await api.writeFile(r.file, r.text);
    } else if (r.file && r.edit) {
      const { model } = await this.editors.load(r.file);
      const { start, end } = r.edit.range;
      model.pushStackElement();
      model.pushEditOperations([], [{ range: new monaco.Range(start.line + 1, start.character + 1, end.line + 1, end.character + 1), text: r.edit.newText }], () => null);
      model.pushStackElement();
    }
    if (r.file) await this.editors.open(r.file, { line: r.line ?? 1 });
    if (r.note) toast(r.note);
  }
}
