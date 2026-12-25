import { expect, test } from 'vitest';
import { align, chosen, parseConflicts } from '../src/shared/conflicts';

const block = (ours: string[], theirs: string[], base?: string[]) => ['<<<<<<< HEAD', ...ours, ...(base ? ['||||||| 1234', ...base] : []), '=======', ...theirs, '>>>>>>> autre branche'];

test('conflits : versions, base écartée, noms, blocs incomplets et ambigus', () => {
  const lines = ['a', ...block(['ici'], ['là', 'bas']), 'b', ...block([], ['x'], ['vieux']), 'c'];
  const [one, two, ...rest] = parseConflicts(lines);
  expect(rest).toEqual([]);
  expect(one).toMatchObject({ start: 1, end: 7, names: ['HEAD', 'autre branche'], ambiguous: false });
  expect([chosen(lines, one, 0), chosen(lines, one, 1), chosen(lines, one, 'both')]).toEqual([['ici'], ['là', 'bas'], ['ici', 'là', 'bas']]);
  expect([chosen(lines, two, 0), chosen(lines, two, 1)]).toEqual([[], ['x']]);

  expect(parseConflicts(block(['Titre', '=======', 'suite'], ['x']))).toMatchObject([{ ambiguous: true }]);
  expect(parseConflicts(['<<<<<<< HEAD', 'a', '=======', 'b'])).toEqual([]);
  expect(parseConflicts(['<<<<<<< HEAD', 'a', ...block(['b'], ['c'])])).toMatchObject([{ start: 2 }]);
  expect(parseConflicts(['a << b', '=======', '>>>>>>>>> cité'])).toEqual([]);
  // Taille choisie par « conflict-marker-size » : les séparateurs plus courts sont du texte.
  expect(parseConflicts(['<<<<<<<<<< HEAD', '=======', '==========', 'b', '>>>>>>>>>> x'])).toMatchObject([{ sides: [{ start: 1, end: 2 }, { start: 3, end: 4 }], ambiguous: false }]);
});

test('conflits : lignes en face dans chaque version', () => {
  // « neuf » vient de la droite et a été fusionné sans conflit.
  const left = ['a', 'ici', 'b', 'c', 'e'];
  const right = ['neuf', 'a', 'là', 'bas', 'b', 'c', 'e'];
  const lines = ['neuf', 'a', ...block(['ici'], ['là', 'bas']), 'b', 'c', ...block(['e'], []), ''];
  const conflicts = parseConflicts(lines);
  const l = align(lines, conflicts, 0, left);
  const r = align(lines, conflicts, 1, right.slice(0, 6));
  expect(l.conflicts).toEqual([{ start: 1, end: 2 }, { start: 4, end: 5 }]);
  expect(r.conflicts).toEqual([{ start: 2, end: 4 }, { start: 6, end: 6 }]);
  expect([l.others, r.others]).toEqual([[], []]);
  for (const [i, line] of lines.entries()) {
    if (['a', 'b', 'c'].includes(line)) {
      expect([left[l.toSide(i)], right[r.toSide(i)]]).toEqual([line, line]);
      expect([l.toResult(l.toSide(i)), r.toResult(r.toSide(i))]).toEqual([i, i]);
    }
  }
  expect(right[r.toSide(lines.indexOf('bas'))]).toBe('bas');

  // Une fois la gauche gardée, la droite montre ce qui n'a pas été repris.
  const done = ['neuf', 'a', 'ici', 'b', 'c', 'e'];
  expect(align(done, [], 1, right).others).toEqual([{ start: 2, end: 4 }]);
  // Versions vides : aucune ligne hors limites.
  expect(align([''], [], 0, ['']).toSide(5)).toBe(0);
});
