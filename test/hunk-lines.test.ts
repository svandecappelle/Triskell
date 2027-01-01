import { readFileSync, writeFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import * as git from '../src/main/git';
import { join } from '../src/main/paths';
import { type LineChoice, ranks } from '../src/shared/hunk-lines';
import type { GitHunk, GitPart } from '../src/shared/types';
import { sh, tempDir } from './fixture';

async function repo(before: string, after: string) {
  const root = tempDir('triskell-lignes-');
  const run = (...args: string[]) => sh(root, 'git', ...args);
  run('init', '-q');
  for (const [k, v] of [['user.email', 't@example.com'], ['user.name', 'T'], ['commit.gpgsign', 'false'], ['core.autocrlf', 'false']]) run('config', k, v);
  const file = join(root, 'a.txt');
  writeFileSync(file, before);
  run('add', '-A');
  run('commit', '-qm', 'départ');
  writeFileSync(file, after);
  const index = () => run('show', ':a.txt');
  /** Agit sur ce que touchent ces lignes, comme la barre d'une comparaison. */
  const apply = async (choice: LineChoice, action: 'stage' | 'unstage' | 'discard') => {
    const staged = action === 'unstage';
    const parts = (await git.hunks(root, 'a.txt', staged)).map((h) => ({ id: h.id, ranks: ranks(h, choice) })).filter((p) => p.ranks.length);
    await git.applyHunks(root, 'a.txt', staged, parts, action);
  };
  return { root, file, index, apply, text: () => readFileSync(file, 'utf8') };
}
const modified = (from: number, to = from): LineChoice => ({ side: 'modified', from, to });
const original = (from: number, to = from): LineChoice => ({ side: 'original', from, to });

test('rangs visés : lignes en trop, suppression entre deux lignes', () => {
  const hunk = (from: number, removed: number, line: number, count: number): GitHunk => ({ id: '', from, removed, line, count });
  expect(ranks(hunk(5, 2, 5, 3), modified(6))).toEqual([1]);
  // Trois lignes en remplacent deux : du côté d'origine, la troisième suit la deuxième.
  expect(ranks(hunk(5, 2, 5, 3), original(6))).toEqual([1, 2]);
  expect(ranks(hunk(5, 3, 5, 1), modified(5))).toEqual([0, 1, 2]);
  expect(ranks(hunk(5, 3, 5, 1), original(6))).toEqual([1]);
  // Une suppression se choisit avec les lignes qui l'entourent, ou du côté d'origine.
  expect([modified(4), modified(5), modified(4, 5), original(6)].map((c) => ranks(hunk(5, 2, 4, 0), c))).toEqual([[], [], [0, 1], [1]]);
  expect(ranks(hunk(1, 1, 0, 0), modified(1))).toEqual([0]);
  expect(ranks(hunk(4, 0, 5, 2), original(4))).toEqual([]);
});

test.concurrent('quelques lignes : indexer, désindexer, annuler', async () => {
  const { index, apply, text } = await repo('a\nb\nc\nd\n', 'A\nB\nC\nd\ne\nf\n');
  await apply(modified(2), 'stage');
  expect(index()).toBe('a\nB\nc\nd\n');
  // À cheval sur deux blocs.
  await apply(modified(3, 5), 'stage');
  expect(index()).toBe('a\nB\nC\nd\ne\n');
  await apply(modified(3, 5), 'unstage');
  expect(index()).toBe('a\nB\nc\nd\n');
  await apply(modified(5), 'discard');
  expect(text()).toBe('A\nB\nC\nd\nf\n');
  expect(index()).toBe('a\nB\nc\nd\n');
});

test.concurrent('un seul bloc : placé à sa ligne même si d’autres blocs le précèdent', async () => {
  const lines = Array.from({ length: 12 }, (_, i) => `${i + 1}\n`);
  const { root, index } = await repo(lines.join(''), lines.toSpliced(8, 0, 'Z\n').toSpliced(2, 0, 'X\n', 'Y\n').join(''));
  await git.applyHunks(root, 'a.txt', false, [{ id: (await git.hunks(root, 'a.txt', false))[1].id }], 'stage');
  expect(index()).toBe(lines.toSpliced(8, 0, 'Z\n').join(''));
});

test.concurrent('fin de fichier sans retour à la ligne : aucune ligne n’est collée à la suivante', async () => {
  const { index, apply, text } = await repo('a\nb', 'a\nb\nc');
  await apply(modified(3), 'stage');
  expect(index()).toBe('a\nb\nc');
  await apply(original(2), 'unstage');
  expect(index()).toBe('a\nb');
  await apply(modified(3), 'discard');
  expect(text()).toBe('a\nb\n');
});

test.concurrent('au hasard : Git obtient le texte attendu', { timeout: 120_000 }, async () => {
  let seed = 7;
  const random = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
  const draw = () => {
    // Peu de lignes différentes : Git pourrait se tromper de place.
    const list = Array.from({ length: random(9) + 1 }, () => 'abc}'[random(4)]);
    return `${list.join('\n')}${random(3) ? '\n' : ''}`;
  };
  const split = (s: string) => s.split('\n').slice(0, s.endsWith('\n') ? -1 : undefined);
  for (let i = 0; i < Number(process.env.TIRAGES ?? 12); i++) {
    const [before, after] = [draw(), draw()];
    if (before === after) continue;
    const { root, index, text } = await repo(before, after);
    const hunks = await git.hunks(root, 'a.txt', false);
    const parts: GitPart[] = hunks.map((h) => ({ id: h.id, ranks: Array.from({ length: Math.max(h.count, h.removed) }, (_, k) => k).filter(() => random(2)) })).filter((p) => p.ranks!.length);
    if (!parts.length) continue;
    /** Remplace dans `into` les rangs choisis par ceux de `from`, du dernier bloc au premier. */
    const expected = (into: string[], from: string[], side: (h: GitHunk) => number[]) => {
      const out = [...into];
      for (const p of parts.toReversed()) {
        const [at, count, other, otherCount] = side(hunks.find((h) => h.id === p.id)!);
        const rows = Array.from({ length: Math.max(count, otherCount) }, (_, k) => (p.ranks!.includes(k) ? (k < otherCount ? [from[other + k]] : []) : k < count ? [into[at + k]] : []));
        out.splice(at, count, ...rows.flat());
      }
      return out;
    };
    const first = (line: number, count: number) => (count ? line - 1 : line);
    const label = JSON.stringify({ before, after, parts: parts.map((p) => p.ranks) });
    await git.applyHunks(root, 'a.txt', false, parts, 'discard');
    expect(split(text()), label).toEqual(expected(split(after), split(before), (h) => [first(h.line, h.count), h.count, first(h.from, h.removed), h.removed]));
    writeFileSync(join(root, 'a.txt'), after);
    await git.applyHunks(root, 'a.txt', false, parts, 'stage');
    expect(split(index()), label).toEqual(expected(split(before), split(after), (h) => [first(h.from, h.removed), h.removed, first(h.line, h.count), h.count]));
  }
});
