/** Mesures de charge : textes, échelles et historique. */
import type { Load } from './types';
import { formatLocale, tr } from './i18n';

/** Une mesure des deux machines ; `host` : serveur du dossier ouvert. */
export interface LoadSample {
  at: number;
  host: string | null;
  desk: Load | null;
  server: Load | null;
}
export const HISTORY = 15 * 60_000;
/** Au-delà, la mesure a été interrompue (mise en veille) : la courbe aussi. */
const GAP = 15_000;
const MEGA = 2 ** 20;

export const percent = (cpu: number | null) => (cpu === null ? '–' : tr`${Math.round(cpu)} %`);
export function size(bytes: number): string {
  const mega = bytes / MEGA;
  return mega < 1000 ? tr`${Math.round(mega)} Mo` : tr`${(mega / 1024).toLocaleString(formatLocale(), { maximumFractionDigits: 1 })} Go`;
}

const round = (v: number) => {
  const unit = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 4, 5, 10].find((n) => n * unit >= v)! * unit;
};
/** Haut de l'échelle : un nombre rond, dont la moitié l'est aussi. */
export const cpuTop = (max: number) => round(Math.max(10, max));
export function memoryTop(max: number): number {
  const mega = Math.max(100, max / MEGA);
  return (mega <= 500 ? round(mega) : round(mega / 1024 <= 1 ? 1 : mega / 1024) * 1024) * MEGA;
}

export function remember(history: LoadSample[], sample: LoadSample): LoadSample[] {
  return [...history.filter((s) => s.at > sample.at - HISTORY && s.at < sample.at), sample];
}

/** Tracé SVG d'une mesure ; coupé là où elle manque. */
export function curve(history: LoadSample[], value: (s: LoadSample) => number | null | undefined, x: (at: number) => number, y: (v: number) => number): string {
  let path = '';
  let last: number | null = null;
  for (const s of history) {
    const v = value(s);
    if (v === null || v === undefined) {
      last = null;
      continue;
    }
    path += `${last === null || s.at - last > GAP ? 'M' : 'L'}${x(s.at).toFixed(1)} ${y(v).toFixed(1)}`;
    last = s.at;
  }
  return path;
}
