import type { GraphRow } from '../shared/git-graph';

const COLORS = ['blue', 'orange', 'green', 'pink', 'purple', 'yellow', 'red'];
const STEP = 12;
const MAX = 8; // au-delà, le dessin prendrait la place du texte
const x = (lane: number) => 6 + Math.min(lane, MAX - 1) * STEP;

/** Dessin d'une ligne de l'historique, haute de 24 px pour se raccorder aux voisines. */
export function drawRow({ lane, through, up, down }: GraphRow, columns: number): SVGElement {
  const el = (tag: string, attributes: Record<string, string | number>) => {
    const e = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [k, v] of Object.entries(attributes)) e.setAttribute(k, String(v));
    return e;
  };
  const color = (l: number) => `stroke: var(--i-${COLORS[l % COLORS.length]})`;
  const width = 12 + (Math.min(columns, MAX) - 1) * STEP;
  const svg = el('svg', { class: 'graph', width, height: 24, viewBox: `0 0 ${width} 24`, 'aria-hidden': 'true' });
  svg.append(
    ...through.map((l) => el('path', { d: `M${x(l)} 0V24`, style: color(l) })),
    ...up.map((l) => el('path', { d: `M${x(l)} 0C${x(l)} 8 ${x(lane)} 4 ${x(lane)} 12`, style: color(l) })),
    ...down.map((l) => el('path', { d: `M${x(lane)} 12C${x(lane)} 20 ${x(l)} 16 ${x(l)} 24`, style: color(l) })),
    el('circle', { cx: x(lane), cy: 12, r: 3.5, style: `fill: var(--i-${COLORS[lane % COLORS.length]})` }),
  );
  return svg;
}
