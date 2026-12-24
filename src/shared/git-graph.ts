import type { GitCommit } from './types';

/** Tracé d'une ligne de l'historique : numéros de colonnes. */
export interface GraphRow {
  /** Colonne du commit. */
  lane: number;
  /** Colonnes qui traversent la ligne sans la toucher. */
  through: number[];
  /** Colonnes venant du haut, puis partant vers le bas, reliées au commit. */
  up: number[];
  down: number[];
}

export function graph(commits: Pick<GitCommit, 'hash' | 'parents'>[]): GraphRow[] {
  /** Commit attendu plus bas dans chaque colonne. */
  const lanes: (string | null)[] = [];
  const free = () => (lanes.includes(null) ? lanes.indexOf(null) : lanes.push(null) - 1);
  return commits.map(({ hash, parents }) => {
    const up = lanes.flatMap((h, i) => (h === hash ? [i] : []));
    const through = lanes.flatMap((h, i) => (h && h !== hash ? [i] : []));
    for (const i of up) lanes[i] = null;
    const lane = up[0] ?? free();
    const down = parents.map((p, n) => {
      const known = lanes.indexOf(p);
      if (known >= 0) return known;
      const i = n === 0 ? lane : free();
      lanes[i] = p;
      return i;
    });
    while (lanes.length && lanes.at(-1) === null) lanes.pop();
    return { lane, through, up, down };
  });
}
