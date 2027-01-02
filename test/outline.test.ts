import { expect, test } from 'vitest';
import { follow, relocate } from '../src/shared/bookmarks';
import { enclosing, headings, type OutlineItem, outlineOf } from '../src/shared/outline';
import { symbolsIn } from '../src/shared/symbols';
import type { Language } from '../src/shared/types';

const show = (items: OutlineItem[], depth = 0): string[] => items.flatMap((i) => [`${'  '.repeat(depth)}${i.name} ${i.line}-${i.end}`, ...show(i.children, depth + 1)]);
const plan = (language: Language, text: string) => outlineOf(symbolsIn(language, text), text.split('\n').length);

test('plan sans serveur de langage : méthodes sous leur type, même écrites ailleurs', () => {
  const go = 'package a\n\ntype Calc struct {\n\tn int\n}\n\nfunc Libre() {\n\tx := 1\n}\n\nfunc (c *Calc) Add() {\n\treturn\n}';
  const items = plan('go', go);
  expect(show(items)).toEqual(['Calc 3-6', '  Add 11-13', 'Libre 7-10']);
  expect(enclosing(items, 12).map((i) => i.name)).toEqual(['Calc', 'Add']);
  expect(enclosing(items, 8).map((i) => i.name)).toEqual(['Libre']);
  expect(enclosing(items, 1)).toEqual([]);
  const python = plan('python', 'class A:\n    def un(self):\n        pass\n\n    def deux(self):\n        pass\n\ndef libre():\n    pass');
  expect(show(python)).toEqual(['A 1-7', '  un 2-4', '  deux 5-7', 'libre 8-9']);
});

test('titres Markdown : niveaux, sauts de niveau, blocs de code ignorés', () => {
  const text = '# Un\n\n## Deux ##\n```sh\n# pas un titre\n```\n#### Quatre\n\n## Trois\n#collé\n# Fin';
  expect(show(headings(text))).toEqual(['Un 1-10', '  Deux 3-8', '    Quatre 7-8', '  Trois 9-10', 'Fin 11-11']);
});

test('marque-page : suit sa ligne', () => {
  const change = (a: number, b: number, c: number, d: number, text = '') => ({ range: { startLineNumber: a, startColumn: b, endLineNumber: c, endColumn: d }, text });
  expect(follow(5, [change(2, 1, 2, 1, 'x\ny\n')])).toBe(7);
  expect(follow(5, [change(5, 1, 5, 1, '\n')])).toBe(6); // Entrée au début de la ligne : elle descend
  expect(follow(5, [change(5, 4, 5, 4, '\n')])).toBe(5); // au milieu : son début reste
  expect(follow(5, [change(4, 1, 5, 1)])).toBe(4);
  expect(follow(5, [change(3, 2, 7, 3)])).toBe(3); // supprimée avec ses voisines
  expect(follow(5, [change(8, 1, 9, 1)])).toBe(5);
  expect(follow(5, [change(1, 1, 1, 1, 'a\n'), change(3, 1, 4, 1)])).toBe(5);
  expect(follow(5, [change(4, 3, 4, 3, '\n'), change(5, 1, 5, 1, '// ')])).toBe(6);
});

test('marque-page : retrouvé par son texte si le fichier a changé pendant qu’il était fermé', () => {
  const lines = ['a', 'b', '  cible', 'c', 'cible'];
  expect(relocate({ line: 1, text: 'cible' }, lines)).toBe(3);
  expect(relocate({ line: 5, text: 'cible' }, lines)).toBe(5);
  expect(relocate({ line: 4, text: 'partie' }, lines)).toBe(4);
  expect(relocate({ line: 40, text: 'partie' }, lines)).toBe(5);
  expect(relocate({ line: 2, text: '' }, lines)).toBe(2);
});
