/** Langue de l'interface : les textes sont écrits en français dans le code, et traduits par le catalogue `en.ts`. */
import { EN } from './en';

export const LOCALES = ['fr', 'en'] as const;
export type Locale = (typeof LOCALES)[number];

interface Given {
  process?: { env?: Record<string, string | undefined> };
  triskell?: { locale?: string };
}
let current: Locale | undefined;
/**
 * Langue choisie au lancement, qui ne change plus ensuite.
 * TRISKELL_LANG la transmet aux programmes lancés par Triskell ; l'interface la reçoit du préchargement. Sans rien : français.
 */
export function locale(): Locale {
  const { process, triskell } = globalThis as Given;
  return (current ??= (process?.env?.TRISKELL_LANG ?? triskell?.locale) === 'en' ? 'en' : 'fr');
}

/** Langue d'une étiquette comme « fr_FR.UTF-8 » ou « en-US ». Hors du français, l'anglais. */
export const localeOf = (tag: string): Locale => (/^fr(?![a-z])/i.test(tag) ? 'fr' : 'en');

/** `{0}` dans le catalogue est la première valeur ; `{0|file|files}`, le mot accordé avec elle. */
export const keyOf = (strings: readonly string[]) => strings.reduce((text, part, i) => `${text}{${i - 1}}${part}`);
export function translate(to: Locale, strings: readonly string[], values: readonly unknown[]): string {
  const text = to === 'fr' ? undefined : EN[keyOf(strings)];
  if (text === undefined) return strings.reduce((all, part, i) => `${all}${values[i - 1]}${part}`);
  return text.replace(/\{(\d+)(?:\|([^|{}]*)\|([^|{}]*))?\}/g, (_all, i: string, one?: string, many?: string) => String(one === undefined ? values[Number(i)] : Number(values[Number(i)]) === 1 ? one : many));
}

/** Texte montré à l'utilisateur, écrit en français : tr`Enregistrer ${name} ?` */
export const tr = (strings: TemplateStringsArray, ...values: unknown[]): string => translate(locale(), strings, values);

/** Dates, heures et nombres. En anglais, la variante du système (en-GB, en-US…) s'il est en anglais. */
export function formatLocale(): string {
  if (locale() === 'fr') return 'fr';
  const system = new Intl.DateTimeFormat().resolvedOptions().locale;
  return system.startsWith('en') ? system : 'en';
}
/** Nombre avec une décimale : « 1,5 » ou « 1.5 ». */
export const oneDecimal = (n: number) => (locale() === 'fr' ? n.toFixed(1).replace('.', ',') : n.toFixed(1));
