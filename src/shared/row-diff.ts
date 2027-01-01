/** Ce qui a changé entre deux lectures d'une table. */
import type { DbResult } from './types';

export interface RowDiff {
  /** Par ligne affichée : nouvelle, ou valeur d'avant de ses cases changées, par numéro de colonne. */
  rows: ('added' | Map<number, string | null> | undefined)[];
  added: number;
  changed: number;
  removed: number;
}

/**
 * `key` : colonnes de la clé primaire ; sans elle, une ligne changée compte comme une ligne en moins et une en plus.
 * `partial` : une page seulement ; une ligne peut y entrer ou en sortir sans avoir été ajoutée ni supprimée.
 */
export function rowDiff(before: DbResult, now: DbResult, key: string[], partial: boolean): RowDiff {
  const diff: RowDiff = { rows: now.rows.map(() => undefined), added: 0, changed: 0, removed: 0 };
  if (before.columns.join('\0') !== now.columns.join('\0')) return diff;
  const at = key.map((k) => now.columns.indexOf(k));
  const keyed = at.length > 0 && !at.includes(-1);
  const name = (row: (string | null)[]) => JSON.stringify(keyed ? at.map((i) => row[i]) : row);
  const old = Map.groupBy(before.rows, name);
  now.rows.forEach((row, i) => {
    const was = old.get(name(row))?.shift();
    if (!was) {
      if (partial) return;
      diff.rows[i] = 'added';
      diff.added++;
      return;
    }
    const cells = new Map(row.flatMap((v, c) => (v === was[c] ? [] : [[c, was[c]] as const])));
    if (!cells.size) return;
    diff.rows[i] = cells;
    diff.changed++;
  });
  if (!partial) diff.removed = [...old.values()].reduce((n, left) => n + left.length, 0);
  return diff;
}
