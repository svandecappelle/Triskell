/** Lecture de SQL sans l'exécuter : requêtes d'un fichier, tables qu'elles nomment, écriture des noms. */

export interface SqlStatement {
  text: string;
  /** Position du premier mot, et du point-virgule ou de la fin. */
  from: number;
  to: number;
  /** Ligne du premier mot, à partir de 1. */
  line: number;
}

/** Même longueur, sans le contenu des chaînes ni les commentaires. */
export function bare(text: string): string {
  let out = '';
  let at = 0;
  const blank = (end: number) => {
    out += text.slice(at, end).replace(/[^\n]/g, ' ');
    at = end;
  };
  const find = (what: string, from: number) => {
    const end = text.indexOf(what, from);
    return end < 0 ? text.length : end + what.length;
  };
  while (at < text.length) {
    const two = text.slice(at, at + 2);
    if (two === '--') blank(Math.min(find('\n', at), text.length));
    else if (two === '/*') {
      // Ces commentaires s'emboîtent.
      let depth = 1;
      let end = at + 2;
      while (end < text.length && depth) {
        const pair = text.slice(end, end + 2);
        if (pair === '/*') depth++;
        else if (pair === '*/') depth--;
        end += pair === '/*' || pair === '*/' ? 2 : 1;
      }
      blank(end);
    } else if (text[at] === "'") {
      const escapes = /(^|[^\w$])e$/i.test(text.slice(Math.max(0, at - 2), at));
      let end = at + 1;
      while (end < text.length && text[end] !== "'") end += escapes && text[end] === '\\' ? 2 : 1;
      // « '' » recommence une chaîne : le résultat est le même. Les guillemets restent, pour qu'elle compte comme un mot.
      end = Math.min(end, text.length);
      out += "'";
      at++;
      blank(end);
      if (at < text.length) out += text[at++];
    } else if (text[at] === '"') {
      const end = find('"', at + 1);
      out += text.slice(at, end);
      at = end;
    } else if (text[at] === '$' && !/[\w$]/.test(text[at - 1] ?? '')) {
      const tag = /^\$(?:[a-z_\u0080-\uffff][\w\u0080-\uffff]*)?\$/i.exec(text.slice(at, at + 80))?.[0];
      if (tag) {
        // Comme une chaîne : ses bords restent.
        const end = find(tag, at + tag.length);
        out += text[at++];
        blank(end - 1);
      }
      out += text[at++];
    } else out += text[at++];
  }
  return out;
}

export function sqlStatements(text: string): SqlStatement[] {
  const masked = bare(text).replace(/"[^"]*"/g, (name) => name.replaceAll(';', ' '));
  const found: SqlStatement[] = [];
  let start = 0;
  let line = 1;
  while (start < text.length) {
    const end = masked.indexOf(';', start);
    const to = end < 0 ? text.length : end;
    const lead = masked.slice(start, to).search(/\S/);
    if (lead >= 0) {
      const from = start + lead;
      const length = masked.slice(from, to).trimEnd().length;
      found.push({ text: text.slice(from, from + length), from, to, line: line + (text.slice(start, from).match(/\n/g)?.length ?? 0) });
    }
    line += text.slice(start, to + 1).match(/\n/g)?.length ?? 0;
    start = to + 1;
  }
  return found;
}

/** Requête où se trouve cette position ; entre deux, la suivante ; après la dernière, celle-ci. Sur la ligne où une requête finit, c'est encore elle. */
export function sqlStatementAt(text: string, offset: number): SqlStatement | undefined {
  const all = sqlStatements(text);
  const ended = all.findLast((s) => s.to < offset && !text.slice(s.to, offset).includes('\n'));
  const next = all.find((s) => offset <= s.to);
  if (ended && (!next || offset < next.from)) return ended;
  return next ?? all.at(-1);
}

const IDENTIFIER = '(?:"(?:[^"]|"")+"|[a-z_\\u0080-\\uffff][\\w$\\u0080-\\uffff]*)';
/** Mots qui suivent une table sans être son autre nom. */
const AFTER_TABLE = new Set(['as', 'on', 'using', 'where', 'join', 'inner', 'left', 'right', 'full', 'cross', 'natural', 'group', 'order', 'having', 'limit', 'offset', 'union', 'intersect', 'except', 'set', 'values', 'returning', 'window', 'fetch', 'for', 'lateral', 'tablesample', 'select', 'default']);
const unquote = (name: string) => (name.startsWith('"') ? name.slice(1, -1).replaceAll('""', '"') : name.toLowerCase());

export interface NamedTable {
  schema?: string;
  name: string;
  alias?: string;
}
/** Tables citées après « from », « join », « update » ou « into ». */
export function namedTables(sql: string): NamedTable[] {
  const text = bare(sql);
  const found: NamedTable[] = [];
  const start = /\b(from|join|update|into)\s+(?:only\s+|lateral\s+)?/gi;
  const table = new RegExp(`(${IDENTIFIER})(?:\\s*\\.\\s*(${IDENTIFIER}))?(?:\\s+(as\\s+)?(${IDENTIFIER}))?`, 'iy');
  for (let m; (m = start.exec(text)); ) {
    let at = start.lastIndex;
    for (;;) {
      table.lastIndex = at;
      const t = table.exec(text);
      if (!t || (!t[2] && AFTER_TABLE.has(t[1].toLowerCase()))) break;
      const alias = t[4] && !AFTER_TABLE.has(t[4].toLowerCase()) ? unquote(t[4]) : undefined;
      found.push({ schema: t[2] && unquote(t[1]), name: unquote(t[2] ?? t[1]), alias });
      const comma = /^\s*,\s*/.exec(text.slice(table.lastIndex));
      if (m[1].toLowerCase() !== 'from' || !comma) break;
      at = table.lastIndex + comma[0].length;
    }
  }
  return found;
}

/** Nom placé juste avant « . », à la fin du texte. */
export function qualifier(before: string): string | undefined {
  const m = new RegExp(`(${IDENTIFIER})\\s*\\.\\s*(?:"?[\\w$\\u0080-\\uffff]*)$`, 'i').exec(before);
  return m ? unquote(m[1]) : undefined;
}

export const SQL_KEYWORDS = ['select', 'from', 'where', 'join', 'left join', 'on', 'using', 'group by', 'order by', 'having', 'limit', 'offset', 'distinct', 'as', 'and', 'or', 'not', 'in', 'is null', 'is not null', 'between', 'like', 'ilike', 'exists', 'case', 'when', 'then', 'else', 'end', 'with', 'union all', 'values', 'explain', 'show', 'asc', 'desc', 'nulls last', 'count(*)', 'true', 'false', 'null'];
/** Réservés par PostgreSQL : sans guillemets, ils ne désignent pas une colonne. */
const RESERVED = new Set('all analyse analyze and any array as asc asymmetric both case cast check collate column constraint create current_date current_role current_time current_timestamp current_user default deferrable desc distinct do else end except false fetch for foreign from grant group having in initially intersect into lateral leading limit localtime localtimestamp not null offset on only or order placing primary references returning select session_user some symmetric system_user table then to trailing true union unique user using variadic when where window with authorization binary collation concurrently cross current_schema freeze full ilike inner is isnull join left like natural notnull outer overlaps right similar tablesample verbose'.split(' '));
/** Tel qu'il faut l'écrire dans une requête. */
export const sqlName = (name: string) => (/^[a-z_][a-z\d_$]*$/.test(name) && !RESERVED.has(name) ? name : `"${name.replaceAll('"', '""')}"`);
