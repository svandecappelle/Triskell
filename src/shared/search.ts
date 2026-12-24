/** Recherche et remplacement dans un texte, ligne par ligne. Positions en unités UTF-16. */
export interface SearchOptions {
  regex: boolean;
  caseSensitive: boolean;
  wholeWord: boolean;
  /** Motifs séparés par des virgules : « *.go, !*_test.go, src/ ». */
  files: string;
  /** Cherche aussi dans les fichiers ignorés par Git. */
  ignored: boolean;
}
export interface Hit {
  start: number;
  end: number;
  line: number;
  column: number;
  /** Extrait de la ligne, autour de `match`. */
  before: string;
  match: string;
  after: string;
  groups: (string | undefined)[];
  named?: Record<string, string | undefined>;
}
export interface FileHits {
  path: string;
  /** Empreinte du texte fouillé : un remplacement ne s'applique qu'à lui. */
  hash: string;
  hits: Hit[];
}
export interface SearchResult {
  files: FileHits[];
  /** Trop d'occurrences : la liste est incomplète. */
  truncated: boolean;
}

export function matcher(query: string, { regex, caseSensitive, wholeWord }: SearchOptions): RegExp {
  let source = regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (wholeWord) source = `(?<![\\p{L}\\p{N}_])(?:${source})(?![\\p{L}\\p{N}_])`;
  return new RegExp(source, caseSensitive ? 'gu' : 'giu');
}

/** Empreinte rapide (cyrb53) ; elle détecte un changement, sans but de sécurité. */
export function fingerprint(text: string): string {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return `${text.length}:${(b >>> 0).toString(16)}${(a >>> 0).toString(16)}`;
}

const excerpt = (line: string, from: number, to: number) => {
  const before = line.slice(0, from).trimStart();
  return { before: before.length > 40 ? `…${before.slice(-40)}` : before, after: line.slice(to, to + 200) };
};

export function findHits(text: string, re: RegExp, limit = Infinity): Hit[] {
  const hits: Hit[] = [];
  let offset = 0;
  let number = 0;
  for (const part of text.split('\n')) {
    number++;
    const line = part.endsWith('\r') ? part.slice(0, -1) : part;
    for (const m of line.matchAll(re)) {
      if (hits.length >= limit) return hits;
      hits.push({
        start: offset + m.index, end: offset + m.index + m[0].length, line: number, column: m.index + 1,
        match: m[0], groups: m.slice(1), named: m.groups && { ...m.groups }, ...excerpt(line, m.index, m.index + m[0].length),
      });
    }
    offset += part.length + 1;
  }
  return hits;
}

/** Texte de remplacement. En mode expression régulière : $1, $<nom>, $&, $$, \n et \t. */
export function expand(hit: Hit, template: string, regex: boolean): string {
  if (!regex) return template;
  return template.replace(/\\([nt\\])|\$(?:(\$|&)|<([^>]+)>|(\d{1,2}))/g, (all, escape, special, name, digits: string | undefined) => {
    if (escape) return { n: '\n', t: '\t' }[escape as string] ?? '\\';
    if (special) return special === '$' ? '$' : hit.match;
    if (name) return hit.named && name in hit.named ? (hit.named[name] ?? '') : all;
    // « $12 » désigne le groupe 1 suivi de « 2 » s'il n'y a pas douze groupes.
    for (const n of digits!.length > 1 ? [digits!, digits![0]] : [digits!]) {
      if (Number(n) >= 1 && Number(n) <= hit.groups.length) return (hit.groups[Number(n) - 1] ?? '') + digits!.slice(n.length);
    }
    return all;
  });
}

export interface Edit {
  start: number;
  end: number;
  text: string;
}

/** Remplace les occurrences choisies ; `rest` : les autres, à leur nouvelle place. */
export function replaceHits(text: string, hits: Hit[], chosen: Set<Hit>, template: string, regex: boolean): { text: string; edits: Edit[]; rest: Hit[] } {
  // Dans un fichier CRLF, les lignes ajoutées par « \n » prennent la même fin.
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const edits: Edit[] = [];
  const moved: { hit: Hit; start: number }[] = [];
  let out = '';
  let last = 0;
  for (const hit of hits) {
    out += text.slice(last, hit.start);
    if (chosen.has(hit)) {
      const value = expand(hit, template, regex).replace(/\n/g, eol);
      edits.push({ start: hit.start, end: hit.end, text: value });
      out += value;
    } else {
      moved.push({ hit, start: out.length });
      out += text.slice(hit.start, hit.end);
    }
    last = hit.end;
  }
  out += text.slice(last);
  let line = 1;
  let from = 0;
  const rest = moved.map(({ hit, start }) => {
    for (let i = out.indexOf('\n', from); i >= 0 && i < start; i = out.indexOf('\n', from)) {
      line++;
      from = i + 1;
    }
    const end = out.indexOf('\n', start);
    const full = out.slice(from, end < 0 ? undefined : end).replace(/\r$/, '');
    return { ...hit, start, end: start + hit.match.length, line, column: start - from + 1, ...excerpt(full, start - from, start - from + hit.match.length) };
  });
  return { text: out, edits, rest };
}
