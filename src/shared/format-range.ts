/** Mise en forme d'une partie d'un fichier, pour un outil qui ne sait traiter que le fichier entier, comme gofmt. */
import { diffLines, type LineChange, type LineEdit, lineEdits } from './line-diff';

const bare = (line: string) => line.replace(/\s+/g, '');

/** Différences ligne à ligne : deux lignes qui ne diffèrent que par leurs espaces se correspondent, même dans un fichier entier à réindenter. */
function changes(before: string[], after: string[]): LineChange[] {
  const out: LineChange[] = [];
  let old = 0;
  let now = 0;
  const same = (until: number) => {
    for (; old < until; old++, now++) if (before[old] !== after[now]) out.push({ oldStart: old, oldCount: 1, start: now, count: 1 });
  };
  for (const c of diffLines(before.map(bare), after.map(bare))) {
    same(c.oldStart);
    out.push(c);
    old = c.oldStart + c.oldCount;
    now = c.start + c.count;
  }
  same(before.length);
  return out;
}

/** Réunit les différences qui vont ensemble : une ligne déplacée est retirée par l'une et ajoutée par une autre, n'en garder qu'une la perdrait ou la doublerait. */
function groups(before: string[], after: string[], list: LineChange[]): LineChange[][] {
  const out: LineChange[][] = [];
  for (let i = 0; i < list.length; ) {
    const balance = new Map<string, number>();
    const count = (lines: string[], by: number) => {
      for (const c of lines.join('').match(/[\p{L}\p{N}]/gu) ?? []) {
        const n = (balance.get(c) ?? 0) + by;
        if (n) balance.set(c, n);
        else balance.delete(c);
      }
    };
    let end = i;
    do {
      const c = list[end++];
      count(before.slice(c.oldStart, c.oldStart + c.oldCount), -1);
      count(after.slice(c.start, c.start + c.count), 1);
    } while (balance.size && end < list.length);
    // Jamais équilibré : un vrai changement de texte, qui ne dépend pas des suivants.
    if (balance.size) end = i + 1;
    out.push(list.slice(i, end));
    i = end;
  }
  return out;
}

/** Ce qui, du passage de `before` à `after`, touche les lignes `first` à `last` (à partir de 0, comprises). */
export function formatLines(before: string[], after: string[], first: number, last: number): LineEdit[] {
  const touches = (c: LineChange) => c.oldStart <= last && c.oldStart + Math.max(c.oldCount, 1) > first;
  const kept: LineChange[] = [];
  for (const c of groups(before, after, changes(before, after)).filter((g) => g.some(touches)).flat()) {
    const p = kept.at(-1);
    // Voisines : une seule modification, pour qu'elles ne se chevauchent pas en fin de texte.
    if (p && p.oldStart + p.oldCount === c.oldStart && p.start + p.count === c.start) kept[kept.length - 1] = { ...p, oldCount: p.oldCount + c.oldCount, count: p.count + c.count };
    else kept.push(c);
  }
  return lineEdits(before, after, kept);
}

/** Applique à ces lignes des modifications qui ne se chevauchent pas ; à la même position, dans l'ordre donné. */
export function applyEdits(lines: string[], edits: LineEdit[]): string[] {
  const text = lines.join('\n');
  const starts = [0];
  for (const l of lines) starts.push(starts.at(-1)! + l.length + 1);
  const offset = ({ line, character }: LineEdit['range']['start']) => Math.min(line < lines.length ? starts[line] + character : text.length, text.length);
  let out = '';
  let at = 0;
  for (const e of edits.map((x) => ({ from: offset(x.range.start), to: offset(x.range.end), text: x.newText })).sort((a, b) => a.from - b.from || a.to - b.to)) {
    out += text.slice(at, e.from) + e.text;
    at = e.to;
  }
  return (out + text.slice(at)).split(/\r?\n/);
}
