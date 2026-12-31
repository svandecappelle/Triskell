/** Mode Emacs : préfixes, argument numérique, marque, anneau des suppressions et recherche. */
import * as monaco from 'monaco-editor';
import { emacsKey, type Place } from '../shared/keymap';
import { clipboard } from './clipboard';
import type { Group } from './editor-group';
import { type Host, type Mode, suggesting } from './keymap';
import { h } from './ui';
import { tr } from '../shared/i18n';

type Command = (e: Emacs, n: number, given: boolean) => void;

const move = (id: string): Command => (e, n) => e.move(id, n);
const run = (id: string): Command => (e) => e.host.run(id);
const act = (id: string): Command => (e, n) => { for (let i = 0; i < n; i++) e.trigger(id); };
const once = (id: string): Command => (e) => e.trigger(id);
const leap = (id: string): Command => (e) => (e.remember(), e.trigger(id));
const paragraph = (step: 1 | -1): Command => (e, n) => {
  const model = e.editor.getModel()!;
  let line = e.editor.getPosition()!.lineNumber;
  const blank = (l: number) => !model.getLineContent(l).trim();
  const inside = (l: number) => l >= 1 && l <= model.getLineCount();
  for (let i = 0; i < n; i++) {
    while (inside(line + step) && blank(line)) line += step;
    while (inside(line + step) && !blank(line)) line += step;
  }
  e.goTo(new monaco.Position(line, blank(line) || step < 0 ? 1 : model.getLineMaxColumn(line)));
};
const recase = (id: string): Command => (e, n) => {
  const from = e.editor.getPosition()!;
  e.release();
  for (let i = 0; i < n; i++) e.trigger('cursorWordEndRight');
  const to = e.editor.getPosition()!;
  e.editor.setSelection(monaco.Range.fromPositions(from, to));
  e.trigger(`editor.action.transformTo${id}`);
  e.editor.setPosition(to);
};

const DOWN: Command = (e, n) => (suggesting() ? e.trigger('selectNextSuggestion') : e.move('cursorDown', n));
const UP: Command = (e, n) => (suggesting() ? e.trigger('selectPrevSuggestion') : e.move('cursorUp', n));

const KEYS: Record<string, Command> = {
  'C-f': move('cursorRight'), 'C-b': move('cursorLeft'), 'C-n': DOWN, 'C-p': UP,
  'M-f': move('cursorWordEndRight'), 'M-b': move('cursorWordLeft'), 'C-a': move('cursorLineStart'), 'C-e': move('cursorLineEnd'),
  'M-<': move('cursorTop'), 'M->': move('cursorBottom'), 'C-v': move('cursorPageDown'), 'M-v': move('cursorPageUp'),
  'M-{': paragraph(-1), 'M-}': paragraph(1),
  'M-m': (e) => {
    const { lineNumber } = e.editor.getPosition()!;
    e.goTo(new monaco.Position(lineNumber, e.editor.getModel()!.getLineFirstNonWhitespaceColumn(lineNumber) || 1));
  },
  'C-l': once('editor.action.revealCursorInCenter'),
  'C-SPC': (e, _n, given) => e.setMark(given), 'C-@': (e, _n, given) => e.setMark(given),
  'C-x C-x': (e) => e.exchange(), 'C-x h': (e) => e.selectAll(), 'C-g': (e) => e.quit(),
  'C-d': act('deleteRight'), 'M-d': (e, n) => e.killTo('cursorWordEndRight', n), 'M-DEL': (e, n) => e.killTo('cursorWordLeft', n), 'C-DEL': (e, n) => e.killTo('cursorWordLeft', n),
  'C-k': (e, n, given) => e.killLine(given ? n : 0), 'C-w': (e) => e.killRegion(true), 'M-w': (e) => e.killRegion(false),
  'C-y': (e) => e.yank(), 'M-y': (e) => e.yankPrevious(),
  'C-/': act('undo'), 'C-_': act('undo'), 'C-x u': act('undo'), 'C-?': act('redo'), 'C-M-_': act('redo'),
  'C-o': (e, n) => {
    const at = e.editor.getPosition()!;
    e.edit(monaco.Range.fromPositions(at), e.editor.getModel()!.getEOL().repeat(n), at);
  },
  'C-t': once('editor.action.transposeLetters'), 'M-;': once('editor.action.commentLine'),
  'M-u': recase('Uppercase'), 'M-l': recase('Lowercase'), 'M-c': recase('Titlecase'),
  'C-M-\\': once('editor.action.formatSelection'),
  'C-s': (e) => e.search(), 'C-r': (e) => e.search(), 'M-%': once('editor.action.startFindReplaceAction'),
  'M-g g': once('editor.action.gotoLine'), 'M-g M-g': once('editor.action.gotoLine'),
  'M-g n': once('editor.action.marker.next'), 'M-g p': once('editor.action.marker.prev'), 'C-x `': once('editor.action.marker.nextInFiles'),
  'M-.': leap('editor.action.revealDefinition'), 'M-?': leap('editor.action.goToReferences'), 'M-,': (e) => e.host.jump(-1),
  'M-/': once('editor.action.triggerSuggest'), 'C-M-i': once('editor.action.triggerSuggest'),
  'M-x': run('go.command'),
  'C-x C-s': run('file.save'), 'C-x s': run('file.saveAll'), 'C-x C-f': run('go.file'), 'C-x k': run('file.close'),
  'C-x b': (e) => e.host.pickTab(), 'C-x C-b': (e) => e.host.pickTab(), 'C-x right': run('editor.nextTab'), 'C-x left': run('editor.previousTab'),
  'C-x 1': run('editor.single'), 'C-x 2': run('editor.split'), 'C-x 3': run('editor.split'),
  'C-x 0': (e) => e.host.editors.closeSide(),
  'C-x o': ({ host: { editors } }) => editors.focusSide(editors.focused === editors.groups[0] ? 1 : 0),
};
const PREFIXES = new Set(Object.keys(KEYS).filter((k) => k.includes(' ')).map((k) => k.split(' ')[0]));
/** Touches ordinaires, qui étendent la région quand la marque est posée. */
const ARROWS: Record<string, string> = { left: 'cursorLeft', right: 'cursorRight', up: 'cursorUp', down: 'cursorDown', home: 'cursorHome', end: 'cursorEnd', prior: 'cursorPageUp', next: 'cursorPageDown', 'C-left': 'cursorWordLeft', 'C-right': 'cursorWordEndRight', 'C-home': 'cursorTop', 'C-end': 'cursorBottom' };

/** Textes supprimés ou copiés, communs à tous les côtés. */
const ring: string[] = [];

export class Emacs implements Mode {
  readonly editor: Group['editor'];
  private readonly listeners: monaco.IDisposable[];
  private readonly note = h('span', { class: 'mode-note', role: 'status' });
  private prefix = '';
  /** Argument numérique : C-u seul vaut 4, répété 16… */
  private argument?: { times: number; digits: string };
  private mark?: monaco.Position;
  private active = false;
  private last = '';
  private kind = '';
  private yanked?: { range: monaco.Range; at: number };
  private origin?: monaco.Position;

  constructor(private readonly group: Group, line: HTMLElement, readonly host: Host) {
    this.editor = group.editor;
    line.dataset.mode = 'emacs';
    line.append(h('span', { class: 'mode-name' }, 'EMACS'), this.note);
    this.editor.updateOptions({ cursorStyle: 'block' });
    this.listeners = [
      this.editor.onKeyDown((e) => {
        if (e.browserEvent.defaultPrevented || e.browserEvent.isComposing || !this.press(emacsKey(e.browserEvent))) return;
        e.preventDefault();
        e.stopPropagation();
      }),
      this.editor.onDidChangeModelContent(() => (this.active = false)),
      this.editor.onDidChangeCursorSelection((e) => e.source === 'mouse' && (this.active = false)),
    ];
  }

  owns(e: KeyboardEvent): boolean {
    const key = emacsKey(e);
    return !!key && (!!this.prefix || PREFIXES.has(key) || Object.hasOwn(KEYS, key));
  }

  /** Dans la recherche : C-s et C-r passent d'un résultat à l'autre, Entrée s'y arrête, C-g revient au départ. */
  inFind(e: KeyboardEvent): boolean {
    const key = emacsKey(e);
    if (key === 'C-s') this.trigger('editor.action.nextMatchFindAction');
    else if (key === 'C-r') this.trigger('editor.action.previousMatchFindAction');
    else if (key === 'C-g' || (key === 'RET' && (e.target as HTMLElement).closest('.find-part'))) {
      const to = key === 'C-g' ? this.origin : this.editor.getSelection()?.getEndPosition();
      this.trigger('closeFindWidget');
      if (key === 'RET') this.mark = this.origin;
      if (to) this.editor.setPosition(to);
      if (to) this.editor.revealPositionInCenterIfOutsideViewport(to);
      this.editor.focus();
    } else return false;
    return true;
  }

  /** Vrai si la touche est traitée ici. */
  private press(key: string): boolean {
    if (!key) return false;
    if (!this.prefix) {
      const digit = /^(M-)?(\d)$/.exec(key);
      if (key === 'C-u' || (digit && (digit[1] || this.argument))) {
        this.argument ??= { times: 0, digits: '' };
        if (digit) this.argument.digits += digit[2];
        else this.argument.times++;
        this.say(`C-u ${this.argument.digits || 4 ** this.argument.times}`);
        return true;
      }
    }
    if (!this.prefix && PREFIXES.has(key)) {
      this.prefix = key;
      this.say(`${key}-`);
      return true;
    }
    const chord = this.prefix ? `${this.prefix} ${key}` : key;
    const { argument, prefix } = this;
    this.prefix = '';
    this.argument = undefined;
    this.say('');
    const n = argument ? Math.min(10_000, argument.digits ? Number(argument.digits) : 4 ** argument.times) : 1;
    const arrow = this.active && !prefix && !suggesting() && Object.hasOwn(ARROWS, key) ? ARROWS[key] : '';
    const command = arrow ? move(arrow) : Object.hasOwn(KEYS, chord) ? KEYS[chord] : undefined;
    this.kind = '';
    if (command) command(this, n, !!argument);
    else if (prefix) this.say(key === 'C-g' ? tr`Abandon` : tr`${chord} n’est pas défini`);
    this.last = this.kind;
    return !!command || !!prefix;
  }

  say(text: string): void {
    this.note.textContent = text;
  }

  trigger(id: string): void {
    this.editor.trigger('emacs', id, null);
  }

  // ---- déplacements et région ----
  move(id: string, n: number): void {
    for (let i = 0; i < n; i++) this.trigger(this.active ? `${id}Select` : id);
  }

  goTo(to: monaco.Position): void {
    if (this.active && this.mark) this.editor.setSelection(monaco.Selection.fromPositions(this.mark, to));
    else this.editor.setPosition(to);
    this.editor.revealPosition(to);
  }

  /** Oublie la sélection sans déplacer le curseur. */
  release(): void {
    this.active = false;
    this.editor.setPosition(this.editor.getPosition()!);
  }

  setMark(back: boolean): void {
    if (back) {
      this.release();
      if (this.mark) this.goTo(this.editor.getModel()!.validatePosition(this.mark));
      return;
    }
    const off = this.last === 'mark' && this.active;
    this.release();
    this.mark = this.editor.getPosition()!;
    this.active = !off;
    this.kind = 'mark';
    this.say(off ? tr`Marque désactivée` : tr`Marque posée`);
  }

  exchange(): void {
    if (!this.mark) return this.say(tr`Aucune marque dans ce fichier`);
    const to = this.editor.getModel()!.validatePosition(this.mark);
    this.mark = this.editor.getPosition()!;
    this.active = true;
    this.goTo(to);
  }

  selectAll(): void {
    const { endLineNumber, endColumn } = this.editor.getModel()!.getFullModelRange();
    this.mark = new monaco.Position(endLineNumber, endColumn);
    this.active = true;
    this.goTo(new monaco.Position(1, 1));
  }

  quit(): void {
    this.release();
    for (const id of ['hideSuggestWidget', 'closeParameterHints', 'leaveSnippet', 'closeFindWidget']) this.trigger(id);
    this.say(tr`Abandon`);
  }

  // ---- suppression et collage ----
  edit(range: monaco.IRange, text: string, cursor: monaco.IPosition): void {
    this.editor.pushUndoStop();
    this.editor.executeEdits('emacs', [{ range, text, forceMoveMarkers: true }]);
    this.editor.setPosition(cursor);
    this.editor.pushUndoStop();
    this.editor.revealPosition(cursor);
  }

  /** Des suppressions qui se suivent forment un seul texte à coller. */
  private keep(text: string, where: 'new' | 'after' | 'before'): void {
    if (where !== 'new' && this.last === 'kill' && ring.length) ring.push(where === 'after' ? ring.pop()! + text : text + ring.pop()!);
    else ring.push(text);
    if (ring.length > 60) ring.shift();
    clipboard.write(ring.at(-1)!);
  }

  private kill(range: monaco.Range, where: 'after' | 'before'): void {
    if (range.isEmpty()) return this.say(where === 'after' ? tr`Fin du fichier` : tr`Début du fichier`);
    this.keep(this.editor.getModel()!.getValueInRange(range), where);
    this.edit(range, '', range.getStartPosition());
    this.kind = 'kill';
  }

  killTo(id: string, n: number): void {
    this.release();
    const from = this.editor.getPosition()!;
    this.move(id, n);
    const to = this.editor.getPosition()!;
    // L'annulation doit ramener le curseur d'où il est parti.
    this.editor.setPosition(from);
    this.kill(monaco.Range.fromPositions(from, to), to.isBefore(from) ? 'before' : 'after');
  }

  /** Jusqu'à la fin de la ligne, ou son retour à la ligne s'il ne reste que lui ; `n` lignes entières avec un argument. */
  killLine(n: number): void {
    this.release();
    const model = this.editor.getModel()!;
    const from = this.editor.getPosition()!;
    const end = model.getLineMaxColumn(from.lineNumber);
    const rest = model.getLineContent(from.lineNumber).slice(from.column - 1).trim();
    this.kill(model.validateRange(n || !rest ? new monaco.Range(from.lineNumber, from.column, from.lineNumber + (n || 1), 1) : new monaco.Range(from.lineNumber, from.column, from.lineNumber, end)), 'after');
  }

  killRegion(remove: boolean): void {
    const range = this.editor.getSelection()!;
    if (range.isEmpty()) return this.say(tr`Aucune région sélectionnée`);
    this.keep(this.editor.getModel()!.getValueInRange(range), 'new');
    this.active = false;
    if (!remove) return this.release();
    this.edit(range, '', range.getStartPosition());
    this.kind = 'kill';
  }

  private insert(range: monaco.Range, at: number): void {
    const model = this.editor.getModel()!;
    const text = ring[at].replace(/\r\n|\r|\n/g, model.getEOL());
    const start = range.getStartPosition();
    const lines = text.split(model.getEOL());
    const end = new monaco.Position(start.lineNumber + lines.length - 1, lines.at(-1)!.length + (lines.length > 1 ? 1 : start.column));
    this.edit(range, text, end);
    this.mark = start;
    this.yanked = { range: monaco.Range.fromPositions(start, end), at };
    this.kind = 'yank';
  }

  yank(): void {
    // Copié dans une autre application, ou ailleurs dans Triskell.
    if (clipboard.text && clipboard.text !== ring.at(-1)) ring.push(clipboard.text);
    if (!ring.length) return this.say(tr`Rien à coller`);
    this.insert(this.editor.getSelection()!, ring.length - 1);
  }

  yankPrevious(): void {
    if (this.last !== 'yank' || !this.yanked) return this.say(tr`M-y suit un collage (C-y)`);
    this.insert(this.yanked.range, (this.yanked.at - 1 + ring.length) % ring.length);
  }

  // ---- recherche ----
  search(): void {
    this.origin = this.editor.getPosition()!;
    this.release();
    this.trigger('actions.find');
  }

  /** Note l'endroit quitté, pour M-, . */
  remember(): void {
    const from: Place | null = this.host.place(this.group);
    if (from) this.host.jumps.record(from);
  }

  dispose(): void {
    for (const l of this.listeners) l.dispose();
    this.editor.updateOptions({ cursorStyle: 'line' });
  }
}
