/** Lignes choisies dans un bloc d'une comparaison, et le patch qui n'applique qu'elles. */
import type { GitHunk } from './types';

/** Lignes choisies d'un côté de la comparaison, première et dernière comprises. */
export interface LineChoice {
  side: 'original' | 'modified';
  from: number;
  to: number;
}

/**
 * Un bloc se découpe en rangs : la n-ième ligne supprimée va avec la n-ième ajoutée.
 * Rend les rangs visés ; les lignes en trop d'un côté suivent la dernière de l'autre, qu'on ne pourrait choisir autrement.
 */
export function ranks(hunk: GitHunk, { side, from, to }: LineChoice): number[] {
  const [line, count, other] = side === 'modified' ? [hunk.line, hunk.count, hunk.removed] : [hunk.from, hunk.removed, hunk.count];
  const all = Array.from({ length: Math.max(count, other) }, (_, i) => i);
  // Rien de ce côté : le bloc est entre deux lignes, `line` et la suivante, à choisir ensemble.
  if (!count) return from <= Math.max(1, line) && to > line ? all : [];
  return all.filter((i) => {
    const at = line + Math.min(i, count - 1);
    return from <= at && at <= to;
  });
}

const NO_NEWLINE = '\n\\ No newline at end of file\n';
/** Ligne d'un patch, sans son premier signe ; sa fin dit si elle se termine par un retour à la ligne. */
const ended = (line: string) => (line.endsWith(NO_NEWLINE) ? `${line.slice(0, -NO_NEWLINE.length)}\n` : line);

export interface PatchHunk extends GitHunk {
  /** Lignes supprimées et ajoutées, sans leur signe, retour à la ligne compris. */
  minus: string[];
  plus: string[];
}

/** Lit un bloc écrit par « git diff -U0 ». */
export function parseHunk(raw: string, id: string): PatchHunk {
  const [, from, removed, line, count] = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(raw)!;
  const minus: string[] = [];
  const plus: string[] = [];
  let last = minus;
  for (const l of raw.split('\n').slice(1, -1)) {
    if (l[0] === '\\') last[last.length - 1] = `${last.at(-1)!.slice(0, -1)}${NO_NEWLINE}`;
    else (last = l[0] === '-' ? minus : plus).push(`${l.slice(1)}\n`);
  }
  return { id, from: Number(from), removed: Number(removed ?? 1), line: Number(line), count: Number(count ?? 1), minus, plus };
}

/**
 * Blocs d'un patch à appliquer, ou à retirer (`reverse`, avec « git apply -R »), limités aux rangs choisis.
 * Sans contexte, Git se fie aux numéros de ligne : ils tiennent compte des blocs laissés de côté.
 */
export function partialPatch(parts: { hunk: PatchHunk; ranks?: number[] }[], reverse: boolean): string {
  let shift = 0;
  return parts.map(({ hunk, ranks }) => {
    // Le texte en place, et celui qui le remplace.
    const [before, after] = reverse ? [hunk.plus, hunk.minus] : [hunk.minus, hunk.plus];
    const start = reverse ? (hunk.count ? hunk.line - 1 : hunk.line) : hunk.removed ? hunk.from - 1 : hunk.from;
    const [out, into] = reverse ? ['+', '-'] : ['-', '+'];
    const rows: { kept?: string; out?: string; into?: string }[] = [];
    for (let i = 0; i < Math.max(before.length, after.length); i++) {
      if (!ranks || ranks.includes(i)) rows.push({ out: before[i], into: after[i] });
      else if (before[i] !== undefined) rows.push({ kept: before[i] });
    }
    // Seule la dernière ligne du résultat peut se passer de retour à la ligne.
    const end = rows.findLastIndex((r) => r.kept !== undefined || r.into !== undefined);
    rows.forEach((r, i) => {
      if (i >= end) return;
      if (r.into !== undefined) r.into = ended(r.into);
      if (r.kept !== undefined && r.kept !== ended(r.kept)) Object.assign(r, { out: r.kept, into: ended(r.kept), kept: undefined });
    });
    const old = rows.filter((r) => r.kept !== undefined || r.out !== undefined).length;
    const fresh = rows.filter((r) => r.kept !== undefined || r.into !== undefined).length;
    const range = (at: number, count: number) => `${count ? at + 1 : at},${count}`;
    const ranges = [range(start, old), range(start + shift, fresh)];
    if (reverse) ranges.reverse();
    shift += fresh - old;
    const body = rows.map((r) => (r.kept !== undefined ? ` ${r.kept}` : `${r.out === undefined ? '' : out + r.out}${r.into === undefined ? '' : into + r.into}`)).join('');
    return `@@ -${ranges[0]} +${ranges[1]} @@\n${body}`;
  }).join('');
}
