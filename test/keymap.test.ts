import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from '../src/main/paths';
import { describe, expect, test } from 'vitest';
import { loadSettings } from '../src/main/settings';
import { emacsKey, Jumps, keymapOf, type KeyPress, vimOwns } from '../src/shared/keymap';
import { tempDir } from './fixture';

const key = (k: string, mods = '', altGraph = false): KeyPress => ({ key: k, ctrlKey: mods.includes('c'), altKey: mods.includes('a'), shiftKey: mods.includes('s'), metaKey: mods.includes('m'), getModifierState: () => altGraph });

test('touches nommées comme dans Emacs, quel que soit le clavier', () => {
  expect(emacsKey(key('x', 'c'))).toBe('C-x');
  expect(emacsKey(key('X', 'c'))).toBe('C-x'); // verrouillage des majuscules
  expect(emacsKey(key('P', 'cs'))).toBe('C-S-p'); // reste à l'application
  expect(emacsKey(key('<', 'as'))).toBe('M-<');
  expect(emacsKey(key('/', 'cs'))).toBe('C-/'); // AZERTY : « / » demande Maj
  expect(emacsKey(key(' ', 'c'))).toBe('C-SPC');
  expect(emacsKey(key('ArrowLeft', 's'))).toBe('S-left');
  expect(emacsKey(key('A', 's'))).toBe('a');
  expect(emacsKey(key('\\', 'ca', true))).toBe('\\'); // AltGr
  expect(emacsKey(key('Control', 'c'))).toBe('');
});

test('Vim ne prend à l’application que Ctrl+O et Ctrl+W, plus la complétion en insertion', () => {
  expect(['o', 'w', 'p', 's', 'n'].map((k) => vimOwns(key(k, 'c'), false))).toEqual([true, true, false, false, false]);
  expect(vimOwns(key('n', 'c'), true)).toBe(true);
  expect(vimOwns(key('W', 'cs'), false)).toBe(false);
});

test('sauts : retour, aller, nouvelle branche, bouts de liste', () => {
  const jumps = new Jumps();
  const p = (path: string, line = 1) => ({ path, line, column: 1 });
  expect(jumps.go(-1, p('a'))).toBeNull();
  jumps.record(p('a', 5));
  jumps.record(p('b', 2));
  expect(jumps.go(-1, p('c'))).toEqual(p('b', 2));
  expect(jumps.go(-1, p('b', 2))).toEqual(p('a', 5));
  expect(jumps.go(-1, p('a', 5))).toBeNull();
  expect(jumps.go(2, p('a', 5))).toEqual(p('c'));
  expect(jumps.go(1, p('c'))).toBeNull();
  jumps.go(-2, p('c'));
  jumps.record(p('d'));
  expect(jumps.go(1, p('e'))).toBeNull();
  // Déjà revenu au dernier endroit noté : on remonte plus haut.
  const same = new Jumps();
  same.record(p('a', 1));
  same.record(p('a', 9));
  expect(same.go(-1, p('a', 9))).toEqual(p('a', 1));
});

describe('réglage', () => {
  test('valeur inconnue', () => {
    expect([keymapOf('emacs'), keymapOf('vim'), keymapOf(undefined), keymapOf('toString')]).toEqual(['emacs', 'default', 'default', 'default']);
  });
  test('celui du projet, sinon le global', () => {
    const root = tempDir('triskell-keymap-');
    mkdirSync(join(root, '.triskell'));
    writeFileSync(join(root, '.triskell', 'settings.json'), JSON.stringify({ keymap: 'neovim' }));
    expect(loadSettings(root, true, { keymap: 'emacs', tabSize: 3 })).toMatchObject({ keymap: 'neovim', tabSize: 3 });
    expect(loadSettings(root, false, { keymap: 'emacs' }).keymap).toBe('emacs');
  });
});
