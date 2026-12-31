/** Lancement d'un fichier .hurl : chaque appel peut employer les valeurs et les cookies des réponses précédentes. */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { isIPv4, isIPv6 } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import type { HttpAnswer } from '../shared/http';
import type { Assert, Expression, Filter, HttpCheck, HurlBody, HurlEntry, HurlStep, Json, Literal, Pair, Query, Text } from '../shared/hurl';
import { equal, jsonPath, parseJson, writeJson } from '../shared/jsonpath';
import { basename } from './paths';
import { type CookieJar, exchange, type Headers, type Prepared, readPart, toUrl } from './http';
import { tr } from '../shared/i18n';

export interface HurlHost {
  /** Variables des réglages. */
  variables: Record<string, unknown>;
  /** Chemin vérifié d'un fichier nommé dans un appel. */
  file(name: string): string;
  signal: AbortSignal;
  onStep(index: number, step: HurlStep): void;
}

const MAX_SHOWN = 300;
/** Réponse que lisent les captures et les vérifications. */
interface Received {
  answer: HttpAnswer;
  data: Buffer;
  version: string;
  /** Lu une seule fois. */
  json?: unknown;
}

// ---- cookies ----
interface Cookie {
  name: string;
  value: string;
  domain: string;
  /** Sans « Domain », la seule machine qui l'a donné. */
  exact: boolean;
  path: string;
  secure: boolean;
  expires: number;
}
/** « nom=valeur; Path=/; Secure » : attributs en minuscules. */
function parseCookie(header: string): { name: string; value: string; attributes: Map<string, string> } | undefined {
  const [first, ...rest] = header.split(';').map((p) => p.trim());
  const at = first.indexOf('=');
  if (at < 1) return undefined;
  const attributes = new Map(rest.filter(Boolean).map((p) => {
    const i = p.indexOf('=');
    return [(i < 0 ? p : p.slice(0, i)).trim().toLowerCase(), i < 0 ? '' : p.slice(i + 1).trim()] as const;
  }));
  return { name: first.slice(0, at).trim(), value: first.slice(at + 1).trim(), attributes };
}
const under = (host: string, domain: string) => host === domain || (host.endsWith(`.${domain}`) && !isIPv4(host));

export class Cookies implements CookieJar {
  private all: Cookie[] = [];

  store(url: URL, headers: Headers): void {
    const host = url.hostname.toLowerCase();
    for (const [name, header] of headers) {
      const cookie = name.toLowerCase() === 'set-cookie' && parseCookie(header);
      if (!cookie) continue;
      const { attributes: a } = cookie;
      const wanted = (a.get('domain') ?? '').replace(/^\./, '').toLowerCase();
      // Un site ne donne pas de cookie pour un autre, ni pour tout un « .com ».
      if (wanted && (!under(host, wanted) || (wanted !== host && !wanted.includes('.')))) continue;
      const age = a.get('max-age');
      const expires = age !== undefined && /^-?\d+$/.test(age) ? Date.now() + Number(age) * 1000 : a.has('expires') ? Date.parse(a.get('expires')!) || Infinity : Infinity;
      const path = a.get('path')?.startsWith('/') ? a.get('path')! : url.pathname.slice(0, Math.max(1, url.pathname.lastIndexOf('/')));
      const next: Cookie = { name: cookie.name, value: cookie.value, domain: wanted || host, exact: !wanted, path, secure: a.has('secure'), expires };
      this.all = this.all.filter((c) => !(c.name === next.name && c.domain === next.domain && c.path === next.path));
      if (expires > Date.now()) this.all.push(next);
    }
  }

  header(url: URL): string {
    const host = url.hostname.toLowerCase();
    const local = host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
    return this.all
      .filter((c) => c.expires > Date.now() && (c.exact ? host === c.domain : under(host, c.domain)) && (!c.secure || url.protocol === 'https:' || local))
      .filter((c) => url.pathname === c.path || url.pathname.startsWith(c.path.endsWith('/') ? c.path : `${c.path}/`))
      .sort((a, b) => b.path.length - a.path.length)
      .map((c) => `${c.name}=${c.value}`).join('; ');
  }
}

// ---- valeurs ----
type Variables = Map<string, unknown>;
const isList = Array.isArray;
const isNumber = (v: unknown): v is number | bigint => typeof v === 'number' || typeof v === 'bigint';
const isObject = (v: unknown) => !!v && typeof v === 'object' && !isList(v) && !Buffer.isBuffer(v) && !(v instanceof Date);

/** Valeur à montrer ; `undefined` : il n'y en a pas. */
function show(v: unknown): string {
  const text = v === undefined ? tr`aucune valeur` : Buffer.isBuffer(v) ? `hex,${v.subarray(0, MAX_SHOWN).toString('hex')};` : v instanceof Date ? v.toISOString() : writeJson(v);
  return text.length > MAX_SHOWN ? `${text.slice(0, MAX_SHOWN)}…` : text;
}

function text(v: unknown, what: string): string {
  if (typeof v === 'string') return v;
  if (isNumber(v) || typeof v === 'boolean' || v === null) return String(v);
  if (v instanceof Date) return v.toISOString();
  throw new Error(tr`${what} : ${v === undefined ? tr`aucune valeur` : isList(v) ? tr`une liste ne s’écrit pas dans un texte` : tr`cette valeur ne s’écrit pas dans un texte`}`);
}

function evaluate({ name, filters }: Expression, variables: Variables): unknown {
  let value: unknown;
  if (variables.has(name)) value = variables.get(name);
  else if (name === 'newUuid') value = randomUUID();
  else if (name === 'newDate') value = new Date();
  else throw new Error(tr`Variable inconnue : « ${name} ». Elle vient d’un [Captures] plus haut, de « variable: ${name}=… » dans [Options], ou du réglage « httpVariables »`);
  return applyAll(filters, value, variables);
}
const render = (parts: Text, variables: Variables): string => parts.map((p) => (typeof p === 'string' ? p : text(evaluate(p, variables), p.name))).join('');
const renderJson = (json: Json, variables: Variables): string => json.map((p) => {
  if (typeof p === 'string') return p;
  const value = evaluate(p.expression, variables);
  if (p.quoted) return JSON.stringify(text(value, p.expression.name)).slice(1, -1);
  if (value === undefined || Buffer.isBuffer(value)) throw new Error(tr`${p.expression.name} : ${show(value)}, impossible à écrire en JSON`);
  return writeJson(value instanceof Date ? value.toISOString() : value);
}).join('');

/** « (?i) » en tête s'écrit autrement en JavaScript. */
function toRegex(source: string, flags = ''): RegExp {
  const [, inline = '', rest = source] = /^\(\?([ims]+)\)([^]*)$/.exec(source) ?? [];
  const all = [...new Set(flags + inline)].join('');
  try {
    return new RegExp(rest, `${all}u`);
  } catch {
    // « \- » hors d'une classe, par exemple, n'est refusé que par le mode Unicode.
    try {
      return new RegExp(rest, all);
    } catch {
      throw new Error(tr`Expression régulière invalide : ${source}`);
    }
  }
}

async function literal(value: Literal, variables: Variables, host: HurlHost): Promise<unknown> {
  switch (value.kind) {
    case 'bytes': return Buffer.from(value.base64, 'base64');
    case 'file': {
      const name = render(value.name, variables);
      return readPart(host.file(name), name);
    }
    default: return argument(value, variables);
  }
}
function argument(value: Literal, variables: Variables): unknown {
  if (value.kind === 'text') return render(value.text, variables);
  if (value.kind === 'value') return value.value;
  if (value.kind === 'expression') return evaluate(value.expression, variables);
  if (value.kind === 'regex') return value.source;
  throw new Error(tr`Cette valeur n’est pas possible ici`);
}

// ---- filtres ----
const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' };
/** Codes de date les plus courants ; « %+ » : ISO 8601. */
function formatDate(d: Date, format: string): string {
  const two = (n: number) => String(n).padStart(2, '0');
  const codes: Record<string, () => string> = {
    '+': () => d.toISOString(), Y: () => String(d.getUTCFullYear()), m: () => two(d.getUTCMonth() + 1), d: () => two(d.getUTCDate()), H: () => two(d.getUTCHours()), M: () => two(d.getUTCMinutes()), S: () => two(d.getUTCSeconds()),
    F: () => d.toISOString().slice(0, 10), T: () => d.toISOString().slice(11, 19), s: () => String(Math.floor(d.getTime() / 1000)), a: () => d.toUTCString().slice(0, 3), b: () => d.toUTCString().slice(8, 11), Z: () => 'UTC', z: () => '+0000', '%': () => '%',
  };
  return format.replace(/%(.)/g, (all, code: string) => {
    if (!Object.hasOwn(codes, code)) throw new Error(tr`Code de date non pris en charge : ${all}`);
    return codes[code]();
  });
}

function toDecoder(encoding: string): TextDecoder {
  try {
    return new TextDecoder(encoding);
  } catch {
    throw new Error(tr`Encodage inconnu : ${encoding}`);
  }
}

/** JSONPath rend une liste : vide, elle vaut « aucune valeur » ; d'un seul élément, cet élément. */
const single = (found: unknown[]) => (found.length > 1 ? found : found[0]);

function apply({ name, args }: Filter, v: unknown, variables: Variables): unknown {
  const [a, b] = args.map((x) => argument(x, variables)) as [any, any];
  const wrong = (): never => {
    throw new Error(tr`Le filtre « ${name} » ne s’applique pas à ${show(v)}`);
  };
  const str = (): string => (typeof v === 'string' ? v : wrong());
  const bytes = (): Buffer => (Buffer.isBuffer(v) ? v : wrong());
  const list = (): unknown[] => (isList(v) ? v : wrong());
  const date = (): Date => (v instanceof Date ? v : wrong());
  switch (name) {
    case 'count': return isList(v) || Buffer.isBuffer(v) ? v.length : isObject(v) ? Object.keys(v as object).length : wrong();
    case 'first': return list()[0];
    case 'last': return list().at(-1);
    case 'nth': return list().at(Number(a));
    case 'jsonpath': return single(jsonPath(a, typeof v === 'string' ? parseJson(v) : v));
    case 'regex': return toRegex(a).exec(str())?.[1];
    case 'replace': return str().replaceAll(a, () => b);
    case 'replaceRegex': return str().replace(toRegex(a, 'g'), b.replace(/\$(?!\d|<|\$)/g, '$$$$'));
    case 'split': return str().split(a);
    case 'toInt': {
      const n = isNumber(v) ? (typeof v === 'bigint' ? v : Math.trunc(v)) : /^\s*[+-]?\d+\s*$/.test(str()) ? parseJson(str().trim().replace(/^\+/, '').replace(/^(-?)0+(?=\d)/, '$1')) : wrong();
      return n;
    }
    case 'toFloat': return isNumber(v) ? Number(v) : str().trim() && Number.isFinite(Number(v)) ? Number(v) : wrong();
    case 'toString': return Buffer.isBuffer(v) ? v.toString('utf8') : text(v, name);
    case 'toHex': return bytes().toString('hex');
    case 'urlEncode': return encodeURIComponent(str());
    case 'urlDecode': return decodeURIComponent(str());
    case 'urlQueryParam': return new URL(str()).searchParams.get(a) ?? undefined;
    case 'base64Encode': return bytes().toString('base64');
    case 'base64Decode': return Buffer.from(str(), 'base64');
    case 'base64UrlSafeEncode': return bytes().toString('base64url');
    case 'base64UrlSafeDecode': return Buffer.from(str(), 'base64url');
    case 'htmlEscape': return str().replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#x27;' })[c]!);
    case 'htmlUnescape': return str().replace(/&(?:#x([\da-f]{1,6})|#(\d{1,7})|(\w+));/gi, (all, hex, decimal, entity) => {
      const code = hex ? parseInt(hex, 16) : Number(decimal);
      return entity ? (Object.hasOwn(ENTITIES, entity) ? ENTITIES[entity] : all) : code <= 0x10ffff ? String.fromCodePoint(code) : all;
    });
    case 'utf8Encode': return Buffer.from(str());
    case 'utf8Decode': return bytes().toString('utf8');
    case 'charsetDecode': case 'decode': return toDecoder(a).decode(bytes());
    case 'toDate': {
      if (a !== '%+' && a !== '%Y-%m-%d') throw new Error(tr`« toDate » ne lit que les formats "%+" et "%Y-%m-%d"`);
      const d = new Date(str());
      return Number.isNaN(d.getTime()) ? wrong() : d;
    }
    case 'dateFormat': case 'format': return formatDate(date(), a);
    case 'daysAfterNow': return Math.trunc((date().getTime() - Date.now()) / 86_400_000);
    case 'daysBeforeNow': return Math.trunc((Date.now() - date().getTime()) / 86_400_000);
    default: throw new Error(tr`Filtre inconnu : ${name}`);
  }
}
function applyAll(filters: Filter[], value: unknown, variables: Variables): unknown {
  // Sans valeur, il n'y a rien à filtrer : « exists » le dira.
  return filters.reduce((v, f) => (v === undefined ? undefined : apply(f, v, variables)), value);
}

// ---- lecture d'une réponse ----
const all = (headers: Headers, name: string) => headers.filter(([n]) => n.toLowerCase() === name.toLowerCase()).map(([, v]) => v);

function read({ name, args, filters }: Query, got: Received, variables: Variables, coerce: boolean): unknown {
  const { answer } = got;
  const [a] = args.map((x) => argument(x, variables)) as [any];
  const body = () => answer.text ?? (() => { throw new Error(tr`Le contenu de la réponse est binaire`); })();
  const value = (): unknown => {
    switch (name) {
      case 'status': return answer.status;
      case 'version': return got.version;
      case 'url': return answer.url;
      case 'duration': return answer.ms;
      case 'body': return body();
      case 'bytes': return got.data;
      case 'sha256': case 'md5': return createHash(name).update(got.data).digest();
      case 'header': return single(all(answer.headers, a));
      case 'variable': return variables.get(a);
      case 'regex': return toRegex(a).exec(body())?.[1];
      case 'jsonpath': {
        if (got.json === undefined) {
          try {
            got.json = parseJson(body());
          } catch {
            throw new Error(tr`La réponse n’est pas du JSON`);
          }
        }
        const found = jsonPath(a, got.json);
        return coerce ? single(found) : found;
      }
      case 'cookie': {
        const [, wanted, attribute] = /^([^[]*)(?:\[([\w-]+)\])?$/.exec(a) ?? [];
        const cookie = all(answer.headers, 'set-cookie').map(parseCookie).findLast((c) => c?.name === wanted);
        if (!cookie || !attribute || attribute.toLowerCase() === 'value') return cookie?.value;
        const found = cookie.attributes.get(attribute.toLowerCase());
        if (found === undefined) return undefined;
        if (/^(?:secure|httponly)$/i.test(attribute)) return true;
        return /^max-age$/i.test(attribute) ? Number(found) : /^expires$/i.test(attribute) ? new Date(found) : found;
      }
      default: throw new Error(tr`Valeur inconnue : ${name}`);
    }
  };
  return applyAll(filters, value(), variables);
}

// ---- vérifications ----
const same = (a: unknown, b: unknown): boolean => (Buffer.isBuffer(a) && Buffer.isBuffer(b) ? a.equals(b) : a instanceof Date && b instanceof Date ? a.getTime() === b.getTime() : equal(a, b));

function holds(predicate: string, v: any, wanted: any): boolean {
  switch (predicate) {
    case '==': return same(v, wanted);
    case '!=': return !same(v, wanted);
    case '<': case '<=': case '>': case '>=': {
      const right = v instanceof Date && typeof wanted === 'string' ? new Date(wanted) : wanted;
      if (!(isNumber(v) && isNumber(right)) && !(typeof v === 'string' && typeof right === 'string') && !(v instanceof Date && right instanceof Date)) throw new Error(tr`${show(v)} et ${show(wanted)} ne se comparent pas`);
      return predicate === '<' ? v < right : predicate === '<=' ? v <= right : predicate === '>' ? v > right : v >= right;
    }
    case 'startsWith': return Buffer.isBuffer(v) && Buffer.isBuffer(wanted) ? v.subarray(0, wanted.length).equals(wanted) : strings(v, wanted) && v.startsWith(wanted);
    case 'endsWith': return Buffer.isBuffer(v) && Buffer.isBuffer(wanted) ? v.length >= wanted.length && v.subarray(v.length - wanted.length).equals(wanted) : strings(v, wanted) && v.endsWith(wanted);
    case 'contains': case 'includes': return isList(v) ? v.some((x) => same(x, wanted)) : Buffer.isBuffer(v) && Buffer.isBuffer(wanted) ? v.includes(wanted) : strings(v, wanted) && v.includes(wanted);
    case 'matches': return strings(v, wanted) && toRegex(wanted).test(v);
    case 'isBoolean': return typeof v === 'boolean';
    case 'isNumber': return isNumber(v);
    case 'isInteger': return typeof v === 'bigint' || Number.isInteger(v);
    case 'isFloat': return typeof v === 'number' && !Number.isInteger(v);
    case 'isString': return typeof v === 'string';
    case 'isList': return isList(v);
    case 'isObject': return isObject(v);
    case 'isCollection': return isList(v) || isObject(v);
    case 'isEmpty': return typeof v === 'string' || isList(v) || Buffer.isBuffer(v) ? !v.length : isObject(v) ? !Object.keys(v).length : (() => { throw new Error(tr`${show(v)} n’est ni un texte ni une liste`); })();
    case 'isDate': return v instanceof Date;
    case 'isIsoDate': return typeof v === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/i.test(v) && !Number.isNaN(Date.parse(v));
    case 'isUuid': return typeof v === 'string' && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(v);
    case 'isIpv4': return typeof v === 'string' && isIPv4(v);
    case 'isIpv6': return typeof v === 'string' && isIPv6(v);
    default: throw new Error(tr`Comparaison inconnue : ${predicate}`);
  }
}
function strings(v: unknown, wanted: unknown): boolean {
  if (typeof v === 'string' && typeof wanted === 'string') return true;
  throw new Error(tr`${show(v)} ne se compare pas ainsi à ${show(wanted)}`);
}

async function check({ line, source, query, not, predicate, value }: Assert, got: Received, variables: Variables, coerce: boolean, host: HurlHost): Promise<HttpCheck> {
  const failed = (detail: string): HttpCheck => ({ line, text: source, ok: false, detail });
  try {
    const v = read(query, got, variables, coerce);
    if (predicate === 'exists') return (v !== undefined) !== not ? { line, text: source, ok: true } : failed(tr`reçu : ${show(v)}`);
    // Même avec « not » : une valeur absente ne prouve rien.
    if (v === undefined) return failed(tr`aucune valeur`);
    const wanted = value && (await literal(value, variables, host));
    if (holds(predicate, v, wanted) !== not) return { line, text: source, ok: true };
    return failed(tr`reçu : ${show(v)}${value?.kind === 'expression' || (value?.kind === 'text' && value.text.some((p) => typeof p !== 'string')) ? tr`, attendu : ${show(wanted)}` : ''}`);
  } catch (e) {
    return failed((e as Error).message);
  }
}

async function bodyOf(body: HurlBody, variables: Variables, host: HurlHost): Promise<{ data: Buffer; type?: string }> {
  switch (body.kind) {
    case 'json': return { data: Buffer.from(renderJson(body.json, variables)), type: 'application/json' };
    case 'text': return { data: Buffer.from(render(body.text, variables)), type: body.type };
    case 'graphql': return { data: Buffer.from(`{"query":${JSON.stringify(render(body.text, variables))}${body.variables ? `,"variables":${renderJson(body.variables, variables)}` : ''}}`), type: 'application/json' };
    case 'bytes': return { data: Buffer.from(body.base64, 'base64') };
    case 'file': {
      const name = render(body.name, variables);
      return { data: await readPart(host.file(name), name) };
    }
  }
}

/** Ligne de statut, en-têtes et contenu attendus : ils se vérifient sans [Asserts]. */
async function checkBody(expected: NonNullable<NonNullable<HurlEntry['response']>['body']>, got: Received, variables: Variables, host: HurlHost): Promise<HttpCheck> {
  const { line, body } = expected;
  const result = { line, text: tr`contenu de la réponse` };
  try {
    const { data } = await bodyOf(body, variables, host);
    const exact = body.kind === 'bytes' || body.kind === 'file' ? got.data.equals(data) : got.answer.text === data.toString();
    if (exact) return { ...result, ok: true };
    let detail = tr`reçu : ${show(got.answer.text ?? got.data)}`;
    if (body.kind === 'json' && got.answer.text) {
      try {
        // Hurl compare le texte : le même fichier doit donner le même verdict ici et dans une CI.
        if (equal(parseJson(got.answer.text), parseJson(data.toString()))) detail = tr`même JSON, mais espaces ou ordre différents : Hurl compare le texte. Employez plutôt jsonpath`;
      } catch {
        // Pas du JSON : ce qui a été reçu suffit.
      }
    }
    return { ...result, ok: false, detail };
  } catch (e) {
    return { ...result, ok: false, detail: (e as Error).message };
  }
}

// ---- appel ----
interface Options {
  location: boolean;
  trusted: boolean;
  redirects: number;
  insecure: boolean;
  retry: number;
  interval: number;
  delay: number;
  skip: boolean;
  coerce: boolean;
  /** 0 : sans limite. */
  maxTime: number;
  headers: Headers;
  user?: string;
}

/** Les variables d'[Options] valent aussi pour les appels suivants. */
function optionsOf(pairs: Pair[], variables: Variables): Options {
  const o: Options = { location: false, trusted: false, redirects: 50, insecure: false, retry: 0, interval: 1000, delay: 0, skip: false, coerce: true, maxTime: 0, headers: [] };
  for (const { line, name: key, value: raw } of pairs) {
    const name = key.join('');
    const value = render(raw, variables);
    const wrong = (what: string): never => {
      throw new Error(tr`Ligne ${line} : « ${name} » attend ${what}, pas « ${value} »`);
    };
    const flag = () => (value === 'true' ? true : value === 'false' ? false : wrong(tr`true ou false`));
    const integer = () => (/^(?:-1|\d+)$/.test(value) ? Number(value) : wrong(tr`un nombre entier`));
    const time = (unit: string) => {
      const [, n, u = unit] = /^(\d+)\s*(ms|s|m|h)?$/.exec(value) ?? wrong(tr`une durée : 500ms, 2s, 1m`);
      return Number(n) * { ms: 1, s: 1000, m: 60_000, h: 3_600_000 }[u as 'ms' | 's' | 'm' | 'h'];
    };
    switch (name) {
      case 'location': o.location = flag(); break;
      case 'location-trusted': if (flag()) o.location = o.trusted = true; break;
      case 'max-redirs': o.redirects = integer(); break;
      case 'insecure': o.insecure = flag(); break;
      case 'retry': o.retry = integer(); break;
      case 'retry-interval': o.interval = time('ms'); break;
      case 'delay': o.delay = time('ms'); break;
      case 'max-time': o.maxTime = time('s'); break;
      case 'skip': o.skip = flag(); break;
      case 'no-jsonpath-coercion': o.coerce = !flag(); break;
      case 'user': o.user = value; break;
      case 'header': {
        const [, header, content] = /^([^:]+):\s*(.*)$/.exec(value) ?? wrong(tr`« Nom: valeur »`);
        o.headers.push([header.trim(), content]);
        break;
      }
      case 'variable': {
        const [, variable, content] = /^([A-Za-z][\w-]*)\s*=\s*(.*)$/.exec(value) ?? wrong(tr`« nom=valeur »`);
        const quoted = /^"(.*)"$/.exec(content);
        variables.set(variable, quoted ? quoted[1] : /^(?:-?(?:0|[1-9]\d*)(?:\.\d+)?|true|false|null)$/.test(content) ? parseJson(content) : content);
        break;
      }
    }
  }
  return o;
}

const TYPES: Record<string, string> = { gif: 'image/gif', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', svg: 'image/svg+xml', txt: 'text/plain', htm: 'text/html', html: 'text/html', pdf: 'application/pdf', xml: 'application/xml', json: 'application/json' };
const encodePairs = (pairs: Pair[], variables: Variables) => pairs.map((p) => `${encodeURIComponent(render(p.name, variables))}=${encodeURIComponent(render(p.value, variables))}`).join('&');

async function multipart(entry: HurlEntry, variables: Variables, host: HurlHost): Promise<{ data: Buffer; type: string }> {
  const boundary = `----triskell${randomBytes(12).toString('hex')}`;
  const safe = (s: string) => s.replace(/["\r\n]/g, (c) => encodeURIComponent(c));
  const chunks: Buffer[] = [];
  for (const { name, value, file } of entry.multipart) {
    const field = `--${boundary}\r\nContent-Disposition: form-data; name="${safe(render(name, variables))}"`;
    if (file) {
      const path = render(file.name, variables);
      const type = file.type ?? TYPES[/\.(\w+)$/.exec(path)?.[1].toLowerCase() ?? ''] ?? 'application/octet-stream';
      chunks.push(Buffer.from(`${field}; filename="${safe(basename(path))}"\r\nContent-Type: ${type}\r\n\r\n`), await readPart(host.file(path), path));
    } else chunks.push(Buffer.from(`${field}\r\n\r\n${render(value, variables)}`));
    chunks.push(Buffer.from('\r\n'));
  }
  return { data: Buffer.concat([...chunks, Buffer.from(`--${boundary}--\r\n`)]), type: `multipart/form-data; boundary=${boundary}` };
}

async function prepare(entry: HurlEntry, o: Options, variables: Variables, cookies: Cookies, host: HurlHost): Promise<Prepared> {
  const url = toUrl(render(entry.url, variables));
  if (entry.query.length) url.search += `${url.search ? '&' : ''}${encodePairs(entry.query, variables)}`;
  const headers: Headers = [...entry.headers.map((p): [string, string] => [render(p.name, variables), render(p.value, variables)]), ...o.headers];
  const has = (name: string) => all(headers, name).length > 0;
  const own = encodeCookies(entry.cookies, variables);
  if (own) headers.push(['Cookie', own]);
  const user = entry.auth ? `${render(entry.auth.name, variables)}:${render(entry.auth.value, variables)}` : o.user;
  if (user && !has('authorization')) headers.push(['Authorization', `Basic ${Buffer.from(user).toString('base64')}`]);
  let content: { data: Buffer; type?: string } | undefined;
  if (entry.body) content = await bodyOf(entry.body, variables, host);
  else if (entry.multipart.length) content = await multipart(entry, variables, host);
  else if (entry.form.length) content = { data: Buffer.from(encodePairs(entry.form, variables)), type: 'application/x-www-form-urlencoded' };
  if (content?.type && !has('content-type')) headers.push(['Content-Type', content.type]);
  return { method: entry.method, url, headers, body: content?.data, redirect: o.location, maxRedirects: o.redirects, trustRedirects: o.trusted, insecure: o.insecure, cookies };
}
const encodeCookies = (pairs: Pair[], variables: Variables) => pairs.map((p) => `${render(p.name, variables)}=${render(p.value, variables)}`).join('; ');

/** Un essai : envoie, retient les valeurs, vérifie. */
async function attempt(entry: HurlEntry, o: Options, step: HurlStep, variables: Variables, cookies: Cookies, host: HurlHost): Promise<void> {
  const request = await prepare(entry, o, variables, cookies, host);
  step.url = request.url.href.replace(/\/\/[^/@]*@/, '//');
  host.onStep(-1, step);
  const limit = o.maxTime ? AbortSignal.timeout(o.maxTime) : undefined;
  let got: Received;
  try {
    got = await exchange(request, limit ? AbortSignal.any([host.signal, limit]) : host.signal);
  } catch (e) {
    if (limit?.aborted && !host.signal.aborted) throw new Error(tr`Pas de réponse en ${o.maxTime / 1000} s (option max-time)`);
    throw e;
  }
  const { answer } = got;
  step.answer = answer;
  if (answer.incomplete) throw new Error(tr`Réponse incomplète : ${limit?.aborted && !host.signal.aborted ? tr`délai de l’option max-time dépassé` : answer.incomplete}`);
  const { response } = entry;
  if (!response) return;
  if (response.version) step.checks.push({ line: response.line, text: `HTTP/${response.version}`, ok: got.version === response.version, detail: tr`reçu : HTTP/${got.version}` });
  if (response.status !== undefined) step.checks.push({ line: response.line, text: tr`statut ${response.status}`, ok: answer.status === response.status, detail: tr`reçu : ${answer.status}` });
  // Une page d'erreur n'a pas les valeurs attendues : les chercher cacherait la vraie cause.
  if (step.checks.some((c) => !c.ok)) return;
  for (const { line, name, query, redact } of response.captures) {
    const key = render(name, variables);
    let value: unknown;
    try {
      value = read(query, got, variables, o.coerce);
    } catch (e) {
      throw new Error(tr`Ligne ${line} : « ${key} » n’a pas pu être lu. ${(e as Error).message}`);
    }
    if (value === undefined) throw new Error(tr`Ligne ${line} : « ${key} » n’a aucune valeur dans cette réponse`);
    variables.set(key, value);
    step.captures.push([key, redact ? '•••' : typeof value === 'string' && value.length <= MAX_SHOWN ? value : show(value)]);
  }
  for (const { line, name, value } of response.headers) {
    const key = render(name, variables);
    const found = all(answer.headers, key);
    const wanted = render(value, variables);
    step.checks.push({ line, text: `${key}: ${wanted}`, ok: found.includes(wanted), detail: tr`reçu : ${found.join(' | ') || tr`aucune valeur`}` });
  }
  for (const a of response.asserts) step.checks.push(await check(a, got, variables, o.coerce, host));
  if (response.body) step.checks.push(await checkBody(response.body, got, variables, host));
}

/** Lance les appels dans l'ordre, jusqu'au premier échec. */
export async function runHurl(entries: HurlEntry[], given: HurlHost): Promise<void> {
  // Rien ne part si la suite ne peut pas être lue.
  const broken = entries.find((e) => e.error);
  if (broken) throw new Error(broken.error);
  const fromEnv = Object.entries(process.env).flatMap(([k, v]) => {
    const name = /^HURL_(?:VARIABLE|SECRET)_(.+)$/.exec(k)?.[1];
    return name ? [[name, v] as const] : [];
  });
  const variables: Variables = new Map<string, unknown>([...fromEnv, ...Object.entries(given.variables)]);
  const cookies = new Cookies();
  for (const [index, entry] of entries.entries()) {
    const blank = (tries: number): HurlStep => ({ method: entry.method, url: entry.address, tries, captures: [], checks: [] });
    const host: HurlHost = { ...given, onStep: (_i, step) => given.onStep(index, { ...step }) };
    let step = blank(1);
    try {
      const o = optionsOf(entry.options, variables);
      if (o.skip) {
        given.onStep(index, { ...step, skipped: true, done: true });
        continue;
      }
      host.onStep(index, step);
      if (o.delay) await delay(o.delay, undefined, { signal: given.signal });
      for (;;) {
        try {
          await attempt(entry, o, step, variables, cookies, host);
          step.error = undefined;
        } catch (e) {
          step.error = (e as Error).message;
        }
        const ok = step.error === undefined && step.checks.every((c) => c.ok);
        if (ok || given.signal.aborted || (o.retry >= 0 && step.tries > o.retry)) break;
        await delay(o.interval, undefined, { signal: given.signal });
        step = blank(step.tries + 1);
      }
    } catch (e) {
      step.error = given.signal.aborted ? tr`Requête annulée` : (e as Error).message;
    }
    for (const c of step.checks) if (c.ok) c.detail = undefined;
    given.onStep(index, { ...step, done: true });
    if (step.error !== undefined || step.checks.some((c) => !c.ok)) return;
  }
}
