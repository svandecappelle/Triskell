/** Raccourcis de l'éditeur : par défaut, Neovim ou Emacs, appliqués à chaque côté. */
import type { EditorArea } from './editor';
import { type Group, tabTitle } from './editor-group';
import { Jumps, type Keymap, type Place } from '../shared/keymap';
import { clipboard } from './clipboard';
import { basename, shownPath } from './context';
import { Emacs } from './emacs';
import { attempt, h, pick } from './ui';
import { Vim } from './vim';
import { tr } from '../shared/i18n';

/** Mode actif d'un côté de l'éditeur. */
export interface Mode {
  /** Vrai si la touche revient au texte et non à l'application. */
  owns(e: KeyboardEvent): boolean;
  /** Touche tapée dans la recherche de l'éditeur ; vrai si elle a été traitée. */
  inFind?(e: KeyboardEvent): boolean;
  dispose(): void;
}
/** Ce que les modes demandent à l'application. */
export interface Host {
  editors: EditorArea;
  jumps: Jumps;
  run(command: string): void;
  open(path: string): void;
  openAside(path: string): void;
  pickTab(): void;
  place(group: Group): Place | null;
  jump(step: number): void;
}

export const suggesting = () => !!document.querySelector('.suggest-widget.visible');

export class Keymaps {
  private keymap: Keymap = 'default';
  private readonly sides = new Map<Group, { line: HTMLElement; mode?: Mode; last?: Place }>();
  private jumping = false;
  private readonly host: Host;

  constructor(private readonly editors: EditorArea, run: (command: string) => void) {
    this.host = {
      editors,
      jumps: new Jumps(),
      run,
      open: (path) => void attempt(() => editors.open(path)),
      openAside: (path) => void attempt(() => editors.openAside(path)),
      pickTab: () => void this.pickTab(),
      place: (group) => {
        const at = group.editor.getPosition();
        return group.path && at ? { path: group.path, line: at.lineNumber, column: at.column } : null;
      },
      jump: (step) => void this.jump(step),
    };
    editors.eachGroup((group) => {
      const side: { line: HTMLElement; mode?: Mode; last?: Place } = { line: h('div', { class: 'mode-line', hidden: true }) };
      group.element.append(side.line);
      this.sides.set(group, side);
      const remember = () => (side.last = this.host.place(group) ?? side.last);
      group.editor.onDidChangeCursorPosition(() => group.active?.doc?.model === group.editor.getModel() && remember());
      group.editor.onDidChangeModel(() => {
        const { last } = side;
        if (last && group.path && last.path !== group.path && !this.jumping) this.host.jumps.record(last);
        this.attach(group);
      });
      group.editor.onDidFocusEditorText(() => this.keymap !== 'default' && clipboard.refresh());
      this.attach(group);
    });
    const refresh = () => this.keymap !== 'default' && clipboard.refresh();
    addEventListener('focus', refresh);
    for (const type of ['copy', 'cut']) document.addEventListener(type, () => setTimeout(refresh));
  }

  set(keymap: Keymap): void {
    if (keymap === this.keymap) return;
    this.keymap = keymap;
    if (keymap !== 'default') clipboard.refresh();
    for (const group of this.sides.keys()) this.attach(group);
  }

  /** Repart de zéro à chaque fichier : marques, sélection et mode ne valent que pour le texte affiché. */
  private attach(group: Group): void {
    const side = this.sides.get(group)!;
    side.mode?.dispose();
    side.mode = undefined;
    side.line.replaceChildren();
    const on = this.keymap !== 'default' && !!group.editor.getModel();
    side.line.hidden = !on;
    if (on) side.mode = this.keymap === 'neovim' ? new Vim(group, side.line, this.host) : new Emacs(group, side.line, this.host);
  }

  /** Vrai si l'application doit laisser passer la touche. */
  takes(e: KeyboardEvent): boolean {
    if (this.keymap === 'default') return false;
    const target = e.target as HTMLElement;
    const letter = e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey ? e.key.toLowerCase() : '';
    if (target.closest?.('.overlay')) {
      const key = { n: 'ArrowDown', p: 'ArrowUp', g: 'Escape' }[letter];
      if (key) {
        e.preventDefault();
        e.stopPropagation();
        target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
      }
      return true;
    }
    for (const [group, { line, mode }] of this.sides) {
      if (!mode || !group.element.contains(target)) continue;
      if (line.contains(target)) return /^[a-z]$/.test(letter);
      if (target.closest('.find-widget')) {
        if (!mode.inFind?.(e)) return false;
        e.preventDefault();
        e.stopPropagation();
        return true;
      }
      return group.editor.hasTextFocus() && mode.owns(e);
    }
    return false;
  }

  private async pickTab(): Promise<void> {
    const group = this.editors.focused;
    const others = [...group.tabs].sort((a, b) => Number(a === group.active) - Number(b === group.active));
    const choice = await pick(tr`Onglet`, others.map((t) => ({ label: t.preview || t.response ? tabTitle(t) : basename(t.path), detail: t.diff?.title ?? shownPath(t.path), value: t.key })));
    const tab = group.tabs.find((t) => t.key === choice);
    if (tab) this.editors.showTab(tab, group);
  }

  private async jump(step: number): Promise<void> {
    const here = this.host.place(this.editors.focused);
    const to = here && this.host.jumps.go(step, here);
    if (!to) return;
    this.jumping = true;
    await attempt(() => this.editors.open(to.path, to));
    this.jumping = false;
  }
}
