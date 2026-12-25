/** Blocs laissés par Git dans un fichier en conflit, et correspondance des lignes entre le résultat et chaque version. */
import { diffLines, type LineChange } from './line-diff';

/** Lignes comptées à partir de 0, `end` exclu. */
export interface Range {
  start: number;
  end: number;
}
export interface Conflict extends Range {
  /** Version actuelle (à gauche) puis version entrante (à droite). */
  sides: [Range, Range];
  /** Noms donnés par Git : « HEAD », une branche, un commit. */
  names: [string, string];
  /** Le texte contient lui-même une ligne « ======= » : impossible de savoir où une version finit. */
  ambiguous: boolean;
}
export type Choice = 0 | 1 | 'both';

export function parseConflicts(lines: string[]): Conflict[] {
  const out: Conflict[] = [];
  for (let start = 0; start < lines.length; start++) {
    const open = /^(<{7,})(?: (.*))?$/.exec(lines[start]);
    if (!open) continue;
    const size = open[1].length;
    const marker = (i: number, char: string) => lines[i].startsWith(char.repeat(size)) && (lines[i].length === size || lines[i][size] === ' ');
    let base = -1;
    const middles: number[] = [];
    let last = start + 1;
    for (; last < lines.length && !marker(last, '>') && !marker(last, '<'); last++) {
      if (lines[last] === '='.repeat(size)) middles.push(last);
      else if (base < 0 && !middles.length && marker(last, '|')) base = last;
    }
    // Bloc incomplet, sans doute en cours de retouche : ce n'est plus un choix entre deux versions.
    if (last >= lines.length || !marker(last, '>') || !middles.length) continue;
    out.push({
      start, end: last + 1,
      sides: [{ start: start + 1, end: base < 0 ? middles[0] : base }, { start: middles[0] + 1, end: last }],
      names: [open[2] ?? '', lines[last].slice(size + 1)],
      ambiguous: middles.length > 1,
    });
    start = last;
  }
  return out;
}

export const chosen = (lines: string[], { sides }: Conflict, choice: Choice): string[] =>
  (choice === 'both' ? sides : [sides[choice]]).flatMap((r) => lines.slice(r.start, r.end));

export interface Alignment {
  /** Ligne de la version en face d'une ligne du résultat, et inversement. */
  toSide(line: number): number;
  toResult(line: number): number;
  /** Place de chaque conflit dans la version ; vide si elle n'y a aucune ligne. */
  conflicts: Range[];
  /** Autres lignes de la version que le résultat ne reprend pas. */
  others: Range[];
}

/** `shift` : indice d'une ligne de l'ancien texte dans le nouveau. */
function shift(changes: LineChange[], line: number): number {
  let delta = 0;
  for (const c of changes) {
    if (line < c.oldStart) break;
    if (line < c.oldStart + c.oldCount) return c.start + Math.min(line - c.oldStart, c.count);
    delta = c.start + c.count - c.oldStart - c.oldCount;
  }
  return line + delta;
}

export function align(lines: string[], conflicts: Conflict[], side: 0 | 1, version: string[]): Alignment {
  // Le résultat tel qu'il serait en gardant partout cette version : le reste se compare ligne à ligne.
  const view: string[] = [];
  const origin: number[] = [];
  const place: number[] = [];
  const own: Range[] = [];
  let at = 0;
  const keep = (from: number, to: number, kept: boolean) => {
    for (; at < to; at++) {
      place.push(view.length);
      if (kept && at >= from) {
        view.push(lines[at]);
        origin.push(at);
      }
    }
  };
  for (const c of conflicts) {
    keep(at, c.start, true);
    const { start, end } = c.sides[side];
    keep(start, start, false);
    own.push({ start: view.length, end: view.length + end - start });
    keep(start, end, true);
    keep(end, c.end, false);
  }
  keep(at, lines.length, true);

  const changes = diffLines(view, version);
  const back = changes.map((c) => ({ oldStart: c.start, oldCount: c.count, start: c.oldStart, count: c.oldCount }));
  const placed = own.map((r) => {
    const start = shift(changes, r.start);
    // La dernière ligne plutôt que la suivante : un ajout juste après n'appartient pas au conflit.
    return { start, end: r.end > r.start ? Math.max(start, shift(changes, r.end - 1) + 1) : start };
  });
  const clamp = (n: number, max: number) => Math.max(0, Math.min(n, max - 1));
  return {
    toSide: (line) => clamp(shift(changes, place[clamp(line, lines.length)] ?? 0), version.length),
    toResult: (line) => clamp(origin[clamp(shift(back, line), view.length)] ?? 0, lines.length),
    conflicts: placed,
    others: changes.filter((c) => c.count && !placed.some((r) => c.start < r.end && c.start + c.count > r.start)).map((c) => ({ start: c.start, end: c.start + c.count })),
  };
}
