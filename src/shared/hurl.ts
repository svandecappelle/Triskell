/** Fichiers .hurl (hurl.dev) : appels enchaînés, avec valeurs reprises des réponses et vérifications. Ce qui n'est pas pris en charge est refusé à la lecture, avant tout envoi. */

import type { HttpAnswer } from './http';
import { tr } from './i18n';

/** Texte et « {{ expressions }} ». */
export type Text = (string | Expression)[];
export interface Expression {
  name: string;
  filters: Filter[];
}
export type Literal =
  | { kind: 'text'; text: Text }
  | { kind: 'regex'; source: string }
  | { kind: 'value'; value: number | bigint | boolean | null }
  | { kind: 'expression'; expression: Expression }
  | { kind: 'bytes'; base64: string }
  | { kind: 'file'; name: Text };
export interface Filter {
  name: string;
  args: Literal[];
}
export interface Query {
  name: string;
  args: Literal[];
  filters: Filter[];
}
/** `quoted` : l'expression est dans une chaîne JSON. */
export type Json = (string | { expression: Expression; quoted: boolean })[];
export type HurlBody =
  | { kind: 'json'; json: Json }
  | { kind: 'text'; text: Text; type?: string }
  | { kind: 'graphql'; text: Text; variables?: Json }
  | { kind: 'bytes'; base64: string }
  | { kind: 'file'; name: Text };
export interface Pair {
  line: number;
  name: Text;
  value: Text;
}
export interface Part extends Pair {
  file?: { name: Text; type?: string };
}
export interface Capture {
  line: number;
  name: Text;
  query: Query;
  /** La valeur ne doit pas être montrée. */
  redact: boolean;
}
export interface Assert {
  line: number;
  /** Tel qu'écrit, pour l'affichage. */
  source: string;
  query: Query;
  not: boolean;
  predicate: string;
  value?: Literal;
}
export interface HurlResponse {
  line: number;
  version?: string;
  status?: number;
  headers: Pair[];
  captures: Capture[];
  asserts: Assert[];
  body?: { line: number; body: HurlBody };
}
export interface HurlEntry {
  /** Ligne de la méthode, à partir de 1. */
  line: number;
  /** Lignes de l'appel, commentaires qui le précèdent compris. */
  from: number;
  to: number;
  method: string;
  url: Text;
  /** Adresse telle qu'écrite. */
  address: string;
  headers: Pair[];
  query: Pair[];
  form: Pair[];
  multipart: Part[];
  cookies: Pair[];
  auth?: Pair;
  options: Pair[];
  body?: HurlBody;
  response?: HurlResponse;
  /** Ce qui empêche de le lancer ; rien n'est lu après lui. */
  error?: string;
}
export interface HurlFile {
  entries: HurlEntry[];
  /** Erreur avant le premier appel. */
  error?: string;
}
/** Un appel lancé, et ce qui en est revenu. */
export interface HurlStep {
  /** Terminé : il n'y aura plus d'essai. */
  done?: boolean;
  /** Méthode et adresse, une fois les valeurs connues. */
  method: string;
  url: string;
  answer?: HttpAnswer;
  error?: string;
  /** « skip: true ». */
  skipped?: boolean;
  /** Nombre d'essais, si l'option « retry » en a demandé. */
  tries: number;
  captures: [name: string, value: string][];
  checks: HttpCheck[];
}
export interface HttpCheck {
  line: number;
  text: string;
  ok: boolean;
  /** Ce qui a été reçu, en cas d'échec. */
  detail?: string;
}

/** Arguments : q, texte ; r, texte ou expression régulière ; n, entier ; v, toute valeur. */
const QUERIES: Record<string, string> = {
  status: '', version: '', url: '', body: '', bytes: '', duration: '', sha256: '', md5: '', header: 'q', cookie: 'q', jsonpath: 'q', regex: 'r', variable: 'q',
};
const FILTERS: Record<string, string> = {
  count: '', first: '', last: '', nth: 'n', jsonpath: 'q', regex: 'r', replace: 'qq', replaceRegex: 'rq', split: 'q', toInt: '', toFloat: '', toString: '', toHex: '',
  urlEncode: '', urlDecode: '', urlQueryParam: 'q', base64Encode: '', base64Decode: '', base64UrlSafeEncode: '', base64UrlSafeDecode: '', htmlEscape: '', htmlUnescape: '',
  utf8Encode: '', utf8Decode: '', charsetDecode: 'q', decode: 'q', toDate: 'q', dateFormat: 'q', format: 'q', daysAfterNow: '', daysBeforeNow: '',
};
const PREDICATES: Record<string, string> = {
  '==': 'v', '!=': 'v', '>': 'v', '>=': 'v', '<': 'v', '<=': 'v', startsWith: 'v', endsWith: 'v', contains: 'v', includes: 'v', matches: 'r', exists: '',
  isBoolean: '', isCollection: '', isDate: '', isEmpty: '', isFloat: '', isInteger: '', isNumber: '', isIpv4: '', isIpv6: '', isIsoDate: '', isList: '', isObject: '', isString: '', isUuid: '',
};
export const OPTIONS = new Set(['location', 'location-trusted', 'max-redirs', 'insecure', 'variable', 'retry', 'retry-interval', 'delay', 'skip', 'user', 'header', 'max-time', 'no-jsonpath-coercion',
  // Sans effet ici : la réponse est toujours décompressée et montrée en entier.
  'compressed', 'verbose', 'very-verbose', 'verbosity', 'http1.1', 'connect-timeout']);
const REQUEST_SECTIONS: Record<string, 'query' | 'form' | 'multipart' | 'cookies' | 'auth' | 'options'> = {
  Query: 'query', QueryStringParams: 'query', Form: 'form', FormParams: 'form', Multipart: 'multipart', MultipartFormData: 'multipart', Cookies: 'cookies', BasicAuth: 'auth', Options: 'options',
};

const VALUE = /(?:\{\{[^\n]*?\}\}|\\[^\n]|[^\\#\n{]|\{(?!\{))*/y;
const KEY = /((?:\{\{[^\n]*?\}\}|\\[^\n]|[\w\-.[\]@$])+)[ \t]*:/y;
const QUOTED = /"((?:\{\{[^\n]*?\}\}|\\[^\n]|[^"\\\n])*)"/y;
const EXPRESSION = /\{\{([^\n]*?)\}\}/y;
const ESCAPES: Record<string, string> = { b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' };

class HurlError extends Error {}

class Scanner {
  pos = 0;
  /** `base` : ligne du début du texte. */
  constructor(readonly text: string, private readonly base = 1) {}

  get done(): boolean {
    return this.pos >= this.text.length;
  }
  line(at = this.pos): number {
    let n = this.base;
    for (let i = this.text.indexOf('\n'); i >= 0 && i < at; i = this.text.indexOf('\n', i + 1)) n++;
    return n;
  }
  fail(reason: string, line = this.line()): never {
    throw new HurlError(tr`Ligne ${line} : ${reason}`);
  }
  look(re: RegExp): RegExpExecArray | null {
    re.lastIndex = this.pos;
    return re.exec(this.text);
  }
  match(re: RegExp): RegExpExecArray | null {
    const found = this.look(re);
    if (found) this.pos += found[0].length;
    return found;
  }
  space(): void {
    this.match(/[ \t]+/y);
  }
  /** Lignes vides et commentaires. */
  blank(): void {
    this.match(/(?:\s|#[^\n]*)+/y);
  }
  end(): void {
    if (!this.match(/[ \t]*(?:#[^\n]*)?(?=\n|$)/y)) this.fail(tr`« ${this.look(/[^\n]{0,40}/y)![0].trim()} » n’est pas attendu ici`);
  }
}

/** Texte avec ses expressions. Sans `escapes`, « \ » reste un caractère ordinaire. */
function toText(raw: string, line: number, escapes = true): Text {
  const out: Text = [];
  const add = (s: string) => (typeof out.at(-1) === 'string' ? (out[out.length - 1] += s) : out.push(s));
  for (const [all, expression, escaped, code] of raw.matchAll(/\{\{([^\n]*?)\}\}|\\(u\{([\da-fA-F]{1,6})\}|[^])|[^\\{]+|[{\\]/g)) {
    if (expression !== undefined) out.push(toExpression(expression, line));
    else if (!escaped || !escapes) add(all);
    else if (code) add(parseInt(code, 16) <= 0x10ffff ? String.fromCodePoint(parseInt(code, 16)) : '\ufffd');
    else if (/[a-zA-Z0-9]/.test(escaped) && !ESCAPES[escaped]) throw new HurlError(tr`Ligne ${line} : « ${all} » n’est pas un caractère spécial connu`);
    else add(ESCAPES[escaped] ?? escaped);
  }
  return out;
}

function toExpression(source: string, line: number): Expression {
  const s = new Scanner(source.trim(), line);
  const name = s.match(/[A-Za-z][\w-]*/y)?.[0] ?? s.fail(tr`« {{${source}}} » : nom de variable attendu`);
  if (name === 'getEnv') s.fail(tr`« getEnv » n’est pas pris en charge`);
  const filters = readFilters(s);
  if (!s.done) s.fail(tr`« {{${source}}} » n’est pas compris`);
  return { name, filters };
}

function readFilters(s: Scanner): Filter[] {
  const filters: Filter[] = [];
  for (;;) {
    s.space();
    const name = s.look(/[a-z][A-Za-z\d]*/y)?.[0];
    if (!name || !Object.hasOwn(FILTERS, name)) return filters;
    s.pos += name.length;
    filters.push({ name, args: readArgs(s, name, FILTERS[name]) });
  }
}

const readArgs = (s: Scanner, name: string, kinds: string) => [...kinds].map((kind) => (s.space(), readLiteral(s, kind) ?? s.fail(tr`valeur attendue après « ${name} »`)));

function readLiteral(s: Scanner, kind: string): Literal | undefined {
  const line = s.line();
  const quoted = s.match(QUOTED);
  if (quoted) return { kind: 'text', text: toText(quoted[1], line) };
  if (kind === 'q') return undefined;
  if (kind === 'r') {
    const regex = s.match(/\/((?:\\[^\n]|[^/\\\n])+)\//y);
    return regex ? { kind: 'regex', source: regex[1].replaceAll('\\/', '/') } : undefined;
  }
  const expression = s.match(EXPRESSION);
  if (expression) return { kind: 'expression', expression: toExpression(expression[1], line) };
  const number = s.match(kind === 'n' ? /-?\d+(?![\w.])/y : /-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?(?![\w.])/y)?.[0];
  if (number) return { kind: 'value', value: /^-?\d+$/.test(number) && !Number.isSafeInteger(Number(number)) ? BigInt(number) : Number(number) };
  if (kind === 'n') return undefined;
  const word = s.match(/(?:true|false|null)\b/y)?.[0];
  if (word) return { kind: 'value', value: JSON.parse(word) as boolean | null };
  const body = readBytes(s) ?? readFenced(s);
  if (!body) return undefined;
  if (body.kind === 'graphql' || body.kind === 'json') return s.fail(tr`valeur non prise en charge ici`, line);
  return body.kind === 'text' ? { kind: 'text', text: body.text } : body;
}

/** « base64,…; », « hex,…; » et « file,…; ». */
function readBytes(s: Scanner): HurlBody | undefined {
  const line = s.line();
  const found = s.match(/(base64|hex|file),((?:\\[^\n]|[^;\\])*);/y);
  if (!found) return undefined;
  const [, kind, raw] = found;
  return kind === 'file' ? { kind, name: toText(raw.trim(), line) } : { kind: 'bytes', base64: toBase64(kind, raw, line) };
}

function toBase64(kind: string, raw: string, line: number): string {
  const text = raw.replace(/\s/g, '');
  if (kind === 'base64') return /^[A-Za-z\d+/]*={0,2}$/.test(text) ? text : new Scanner('', line).fail(tr`base64 invalide`);
  if (!/^(?:[\da-fA-F]{2})*$/.test(text)) return new Scanner('', line).fail(tr`hexadécimal invalide`);
  return btoa(String.fromCharCode(...(text.match(/../g) ?? []).map((b) => parseInt(b, 16))));
}

/** Texte entre ``` ou entre `. */
function readFenced(s: Scanner): HurlBody | undefined {
  const line = s.line();
  const one = s.match(/`((?:\\[^\n]|[^`\\\n])+)`/y);
  if (one) return { kind: 'text', text: toText(one[1], line) };
  const fence = s.match(/```(?:([a-zA-Z\d]*)[^\n`]*\n)?([^]*?)```/y);
  if (!fence) return s.look(/```/y) ? s.fail(tr`\`\`\` de fin introuvable`, line) : undefined;
  const [, language = '', raw] = fence;
  const at = line + 1;
  switch (language.toLowerCase()) {
    case 'base64': case 'hex': return { kind: 'bytes', base64: toBase64(language.toLowerCase(), raw, at) };
    case 'raw': return { kind: 'text', text: [raw] };
    case 'json': return { kind: 'text', text: toText(raw, at, false), type: 'application/json' };
    case 'xml': return { kind: 'text', text: toText(raw, at, false), type: 'application/xml' };
    case 'graphql': {
      const split = /^[ \t]*variables[ \t]*(?=\{)/m.exec(raw);
      if (!split) return { kind: 'graphql', text: toText(raw, at, false) };
      const query = raw.slice(0, split.index);
      const rest = new Scanner(raw.slice(split.index + split[0].length), at + query.split('\n').length - 1);
      const variables = readJson(rest);
      if (rest.text.slice(rest.pos).trim()) rest.fail(tr`fin du bloc attendue après les variables`);
      return { kind: 'graphql', text: toText(query, at, false), variables };
    }
    default: return { kind: 'text', text: toText(raw, at, false) };
  }
}

function readJson(s: Scanner): Json {
  const line = s.line();
  const json: Json = [];
  let depth = 0;
  let quoted = false;
  let sample = '';
  const add = (text: string) => ((sample += text), typeof json.at(-1) === 'string' ? (json[json.length - 1] += text) : json.push(text));
  while (!s.done) {
    const at = s.line();
    const expression = s.match(EXPRESSION);
    if (expression) {
      json.push({ expression: toExpression(expression[1], at), quoted });
      sample += quoted ? '' : '0';
      if (!depth && !quoted) break;
      continue;
    }
    const [token] = s.match(quoted ? /\\[^]|"|[^"\\{]+|\{/y : /["[\]{}]|[^"[\]{}]/y) ?? s.fail(tr`JSON invalide`, line);
    if (token === '"') quoted = !quoted;
    else if (!quoted && /[[{]/.test(token)) depth++;
    else if (!quoted && /[\]}]/.test(token)) depth--;
    add(token);
    if (depth > 0 || quoted) continue;
    if (/["\]}]/.test(token) || s.look(/[ \t]*(?:#|\n|$)/y)) break;
  }
  try {
    JSON.parse(sample);
  } catch {
    s.fail(tr`JSON invalide`, line);
  }
  return json;
}

/** Un élément XML, jusqu'à sa balise de fin. */
function readXml(s: Scanner): string {
  const line = s.line();
  const start = s.pos;
  let depth = 0;
  while (!s.done) {
    const [token] = s.match(/<!--[^]*?-->|<!\[CDATA\[[^]*?\]\]>|<\?[^]*?\?>|<![^>]*>|<(?:"[^"]*"|'[^']*'|[^"'>])*>|[^<]+/y) ?? s.fail(tr`XML invalide`, line);
    if (!token.startsWith('<') || /^<[!?]/.test(token)) continue;
    if (token.startsWith('</')) depth--;
    else if (!token.endsWith('/>')) depth++;
    if (depth <= 0) return s.text.slice(start, s.pos);
  }
  return s.fail(tr`la balise de fin manque`, line);
}

function readBody(s: Scanner): HurlBody | undefined {
  const body = readBytes(s) ?? readFenced(s);
  if (body) return body;
  if (s.look(/</y)) return { kind: 'text', text: [readXml(s)] };
  return s.look(/[{["]|-?\d|(?:true|false|null)\b/y) ? { kind: 'json', json: readJson(s) } : undefined;
}

function readPair(s: Scanner): Pair | undefined {
  const line = s.line();
  const key = s.match(KEY);
  if (!key) return undefined;
  s.space();
  const value = s.match(VALUE)![0].trimEnd();
  s.end();
  return { line, name: toText(key[1], line), value: toText(value, line) };
}

function readPart(s: Scanner): Part | undefined {
  const line = s.line();
  const file = s.look(/((?:\{\{[^\n]*?\}\}|\\[^\n]|[\w\-.[\]@$])+)[ \t]*:[ \t]*file,((?:\\[^\n]|[^;\\\n])*);[ \t]*([^\n#;]*);?/y);
  if (!file) return readPair(s);
  s.pos += file[0].length;
  s.end();
  return { line, name: toText(file[1], line), value: [], file: { name: toText(file[2].trim(), line), type: file[3].trim() || undefined } };
}

function readQuery(s: Scanner): Query {
  const name = s.match(/[a-z][A-Za-z\d]*/y)?.[0] ?? s.fail(tr`valeur à lire attendue : status, header, jsonpath…`);
  if (!Object.hasOwn(QUERIES, name)) s.fail(tr`« ${name} » n’est pas pris en charge`);
  return { name, args: readArgs(s, name, QUERIES[name]), filters: readFilters(s) };
}

function readCapture(s: Scanner): Capture | undefined {
  const line = s.line();
  const key = s.match(KEY);
  if (!key) return undefined;
  s.space();
  const query = readQuery(s);
  s.space();
  const redact = !!s.match(/redact\b/y);
  s.end();
  return { line, name: toText(key[1], line), query, redact };
}

function readAssert(s: Scanner): Assert | undefined {
  if (!s.look(/[a-z][A-Za-z\d]*(?=[ \t])/y)) return undefined;
  const line = s.line();
  const start = s.pos;
  const query = readQuery(s);
  s.space();
  const not = !!s.match(/not\b[ \t]*/y);
  const predicate = s.match(/[=!<>]=|[<>]|[a-z][A-Za-z\d]*/y)?.[0] ?? s.fail(tr`comparaison attendue : ==, contains, exists…`);
  if (!Object.hasOwn(PREDICATES, predicate)) s.fail(tr`« ${predicate} » n’est pas pris en charge`);
  const [value] = readArgs(s, predicate, PREDICATES[predicate]);
  const source = s.text.slice(start, s.pos).split('\n')[0];
  s.end();
  return { line, source, query, not, predicate, value };
}

function readSection(s: Scanner, name: string, entry: HurlEntry): void {
  const { response } = entry;
  const all = <T>(read: (s: Scanner) => T | undefined): T[] => {
    const found: T[] = [];
    for (s.blank(); !s.done; s.blank()) {
      const next = read(s);
      if (!next) break;
      found.push(next);
    }
    return found;
  };
  if (name === 'Captures' || name === 'Asserts') {
    if (!response) return s.fail(tr`[${name}] vient après la ligne « HTTP » de la réponse`);
    if (name === 'Captures') response.captures.push(...all(readCapture));
    else response.asserts.push(...all(readAssert));
    return;
  }
  if (!Object.hasOwn(REQUEST_SECTIONS, name)) return s.fail(tr`section inconnue : [${name}]`);
  if (response) return s.fail(tr`[${name}] vient avant la ligne « HTTP » de la réponse`);
  const kind = REQUEST_SECTIONS[name];
  if (kind === 'multipart') return void entry.multipart.push(...all(readPart));
  const pairs = all(readPair);
  if (kind === 'auth') entry.auth = pairs[0];
  else entry[kind].push(...pairs);
  if (kind !== 'options') return;
  for (const { name: option, line } of pairs) if (!OPTIONS.has(option.join(''))) s.fail(tr`l’option « ${option.join('')} » n’est pas prise en charge`, line);
}

const METHOD = /([A-Z]+)[ \t]+(?=[^\s:])/y;
const RESPONSE = /HTTP(?:\/([\d.]+))?(?:[ \t]+(\d+|\*))?(?=[ \t]*(?:#|\n|$))/y;

function readEntry(s: Scanner, entries: HurlEntry[]): void {
  const line = s.line();
  const method = s.match(METHOD)?.[1] ?? s.fail(tr`appel attendu, par exemple « GET http://localhost:8080 »`);
  if (method === 'HTTP') s.fail(tr`réponse sans appel avant elle`);
  const address = s.match(VALUE)![0].trim();
  const entry: HurlEntry = { line, from: line, to: line, method, url: [], address, headers: [], query: [], form: [], multipart: [], cookies: [], options: [] };
  entries.push(entry);
  entry.url = toText(address, line);
  s.end();
  for (;;) {
    entry.to = s.line();
    s.blank();
    if (s.done) return;
    const at = s.line();
    const response = !entry.response && s.match(RESPONSE);
    if (response) {
      entry.response = { line: at, version: response[1], status: response[2] && response[2] !== '*' ? Number(response[2]) : undefined, headers: [], captures: [], asserts: [] };
      s.end();
      continue;
    }
    if (s.look(METHOD)) return;
    const section = s.look(/\[([A-Za-z]+)\](?=[ \t]*(?:#|\n|$))/y);
    if (section && !/^(?:true|false|null)$/.test(section[1])) {
      s.pos += section[0].length;
      s.end();
      readSection(s, section[1], entry);
      // Les lignes vides déjà passées ne sont pas à lui.
      s.pos = s.text.slice(0, s.pos).trimEnd().length;
      continue;
    }
    const target = entry.response ?? entry;
    const pair = readPair(s);
    if (pair) {
      if (target.body) s.fail(tr`un en-tête vient avant le contenu`, at);
      target.headers.push(pair);
      continue;
    }
    const body = readBody(s) ?? s.fail(tr`« ${s.look(/[^\n]{0,40}/y)![0].trim()} » n’est pas compris`);
    if (target.body) s.fail(tr`un seul contenu est possible`, at);
    if (entry.response) entry.response.body = { line: at, body };
    else entry.body = body;
    s.end();
  }
}

export function parseHurl(source: string): HurlFile {
  const s = new Scanner(source.replace(/\r\n?/g, '\n').replace(/^\ufeff/, ''));
  const entries: HurlEntry[] = [];
  let error: string | undefined;
  try {
    for (s.blank(); !s.done; s.blank()) readEntry(s, entries);
  } catch (e) {
    if (!(e instanceof HurlError)) throw e;
    if (entries.length) entries.at(-1)!.error = e.message;
    else error = e.message;
  }
  // Un commentaire au-dessus d'un appel est à lui ; la fin du fichier est au dernier.
  entries.forEach((entry, i) => (entry.from = i ? entries[i - 1].to + 1 : 1));
  if (entries.length) entries.at(-1)!.to = s.line(s.text.length);
  return { entries, error };
}

export const entryAt = (file: HurlFile, line: number): HurlEntry | undefined => file.entries.find((e) => line >= e.from && line <= e.to);
