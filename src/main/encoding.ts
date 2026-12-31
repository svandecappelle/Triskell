/** Octets d'un fichier et texte de l'éditeur. */
import { type Encoding, HIGH, missing } from '../shared/encoding';
import { tr } from '../shared/i18n';

export interface Decoded {
  text: string;
  /** Absent : UTF-8. */
  encoding?: Encoding;
}

/** Null pour un fichier binaire. */
export function decode(data: Buffer): Decoded | null {
  if (data.subarray(0, 8000).includes(0)) return null;
  try {
    return { text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data) };
  } catch {
    // Un petit fichier binaire peut n'avoir aucun octet nul ; un texte n'a presque pas d'autres caractères de contrôle.
    let controls = 0;
    for (const b of data) if (b < 8 || (b > 13 && b < 32 && b !== 27)) controls++;
    if (controls * 50 > data.length) return null;
    // TextDecoder a longtemps lu Windows-1252 comme du Latin-1 dans Node.js, et celui d'un serveur SSH peut être ancien.
    return { text: data.toString('latin1').replace(/[\x80-\x9f]/g, (c) => HIGH[c.charCodeAt(0) - 0x80]), encoding: 'windows-1252' };
  }
}

/** Refuse un caractère que l'encodage n'a pas, plutôt que d'écrire « ? » à sa place. */
export function encode(text: string, encoding?: Encoding): Buffer {
  if (!encoding) return Buffer.from(text);
  const lost = missing(text);
  if (lost) throw new Error(tr`« ${lost.char} » n’existe pas en Windows-1252`);
  return Buffer.from(text.replace(/[^\x00-\xff]/g, (c) => String.fromCharCode(0x80 + HIGH.indexOf(c))), 'latin1');
}
