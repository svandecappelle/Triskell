/** Passage de l'ancien texte au nouveau ; lignes comptées à partir de 0. */
export interface LineChange {
  oldStart: number;
  oldCount: number;
  start: number;
  count: number;
}

/** Au-delà, les textes n'ont presque rien en commun : un seul grand bloc suffit. */
const MAX_EDITS = 1000;

/** Différences minimales entre deux listes de lignes (algorithme de Myers). */
export function diffLines(a: string[], b: string[]): LineChange[] {
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const n = a.length - head - tail;
  const m = b.length - head - tail;
  if (!n && !m) return [];
  const whole = [{ oldStart: head, oldCount: n, start: head, count: m }];
  if (!n || !m) return whole;

  const max = Math.min(n + m, MAX_EDITS);
  const v = new Int32Array(2 * max + 3);
  const at = max + 1;
  const trace: Int32Array[] = [];
  let edits = -1;
  for (let d = 0; d <= max && edits < 0; d++) {
    trace.push(v.slice(at - d - 1, at + d + 2));
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[at + k - 1] < v[at + k + 1]) ? v[at + k + 1] : v[at + k - 1] + 1;
      while (x < n && x - k < m && a[head + x] === b[head + x - k]) x++;
      v[at + k] = x;
      if (x >= n && x - k >= m) {
        edits = d;
        break;
      }
    }
  }
  if (edits < 0) return whole;

  // Remonte le chemin trouvé ; les modifications voisines forment un même bloc.
  const out: LineChange[] = [];
  let x = n;
  let y = m;
  for (let d = edits; d > 0; d--) {
    const before = (k: number) => trace[d][k + d + 1];
    const k = x - y;
    const inserted = k === -d || (k !== d && before(k - 1) < before(k + 1));
    const px = before(inserted ? k + 1 : k - 1);
    const py = px - (inserted ? k + 1 : k - 1);
    const last = out[0];
    const [oldCount, count] = inserted ? [0, 1] : [1, 0];
    if (last && last.oldStart === head + px + oldCount && last.start === head + py + count) {
      last.oldStart = head + px;
      last.start = head + py;
      last.oldCount += oldCount;
      last.count += count;
    } else out.unshift({ oldStart: head + px, oldCount, start: head + py, count });
    x = px;
    y = py;
  }
  return out;
}
