/** Modes de raccourcis de l'éditeur, et partage des touches entre l'éditeur et l'application. */
import { tr } from './i18n';

export const KEYMAPS = {
  default: { label: tr`Par défaut`, detail: tr`raccourcis de Triskell, proches de VS Code` },
  neovim: { label: 'Neovim', detail: tr`modes normal, insertion et visuel, commandes « : »` },
  emacs: { label: 'Emacs', detail: 'C-x C-s, C-k, C-y, M-x…' },
} as const;
export type Keymap = keyof typeof KEYMAPS;
export const keymapOf = (value: unknown): Keymap => (typeof value === 'string' && Object.hasOwn(KEYMAPS, value) ? (value as Keymap) : 'default');

export interface KeyPress {
  key: string;
  ctrlKey: boolean;
  altKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  getModifierState?(name: string): boolean;
}

/** Raccourcis de l'application que Vim garde pour lui dans le texte ; les autres (Ctrl+P, Ctrl+S…) restent à l'application. */
export function vimOwns(e: KeyPress, insert: boolean): boolean {
  if (!e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return false;
  return (insert ? ['o', 'w', 'n', 'p'] : ['o', 'w']).includes(e.key.toLowerCase());
}

const NAMED: Record<string, string> = { ' ': 'SPC', Enter: 'RET', Backspace: 'DEL', Escape: 'ESC', Tab: 'TAB', ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down', Home: 'home', End: 'end', PageUp: 'prior', PageDown: 'next', Delete: 'delete' };

/** Touche à la façon d'Emacs (« C-x », « M-< ») ; vide pour une touche de modification seule ou une touche morte. */
export function emacsKey(e: KeyPress): string {
  if (['Control', 'Shift', 'Alt', 'AltGraph', 'Meta', 'Dead', 'Process', 'CapsLock', 'Unidentified'].includes(e.key)) return '';
  const letter = /^\p{L}$/u.test(e.key);
  const name = NAMED[e.key] ?? (letter ? e.key.toLowerCase() : e.key);
  // AltGr compose un caractère : ce n'est ni Ctrl ni Alt.
  if (e.getModifierState?.('AltGraph')) return name;
  // Maj fait partie du caractère (« < », « % »), sauf pour les lettres et les touches nommées.
  const shift = e.shiftKey && (letter ? e.ctrlKey || e.altKey : name !== e.key || e.key.length > 1);
  return `${e.metaKey ? 's-' : ''}${e.ctrlKey ? 'C-' : ''}${e.altKey ? 'M-' : ''}${shift ? 'S-' : ''}${name}`;
}

export interface Place {
  path: string;
  line: number;
  column: number;
}

/** Endroits quittés par un saut, d'un fichier à l'autre (Ctrl+O et Ctrl+I de Vim, M-, d'Emacs). */
export class Jumps {
  private list: Place[] = [];
  /** Position dans la liste ; sa longueur quand on n'est pas en train de la remonter. */
  private at = 0;

  record(place: Place): void {
    this.list.splice(this.at);
    const last = this.list.at(-1);
    if (last?.path === place.path && last.line === place.line) this.list.pop();
    this.list.push(place);
    if (this.list.length > 100) this.list.shift();
    this.at = this.list.length;
  }

  /** Recule (négatif) ou avance ; `null` au bout de la liste. */
  go(step: number, current: Place): Place | null {
    if (step < 0 && this.at === this.list.length && this.list.length) {
      this.record(current);
      this.at--;
    }
    const to = this.at + step;
    if (to < 0 || to >= this.list.length) return null;
    this.at = to;
    return this.list[to];
  }
}
