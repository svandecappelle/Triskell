/** Encodage d'un fichier qui n'est pas en UTF-8. Windows-1252 contient tout ce que Latin-1 sait écrire. */
export type Encoding = 'windows-1252';

/** Caractères des octets 0x80 à 0x9f. Les cinq que Windows-1252 laisse libres se désignent eux-mêmes : aucun octet n'est perdu. */
export const HIGH = String.fromCharCode(
  0x20ac, 0x81, 0x201a, 0x192, 0x201e, 0x2026, 0x2020, 0x2021, 0x2c6, 0x2030, 0x160, 0x2039, 0x152, 0x8d, 0x17d, 0x8f,
  0x90, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014, 0x2dc, 0x2122, 0x161, 0x203a, 0x153, 0x9d, 0x17e, 0x178,
);
const MISSING = new RegExp(`[^\\x00-\\x7f\\xa0-\\xff${HIGH}]`, 'u');

/** Premier caractère que Windows-1252 ne sait pas écrire, et sa place. */
export function missing(text: string): { char: string; index: number } | undefined {
  const m = MISSING.exec(text);
  return m ? { char: m[0], index: m.index } : undefined;
}

/** Un tel texte s'écrit de la même façon dans tous les encodages : il ne dit pas le sien. */
export const isAscii = (text: string) => /^[\x00-\x7f]*$/.test(text);
