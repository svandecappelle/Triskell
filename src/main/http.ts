/** Envoi des requêtes d'un fichier .http ou .hurl, depuis la machine du dossier ouvert : « localhost » y est le serveur quand le dossier est distant. */
import { randomInt, randomUUID } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import http, { type IncomingMessage } from 'node:http';
import https from 'node:https';
import type { Transform } from 'node:stream';
import { createBrotliDecompress, createGunzip, createInflate, constants } from 'node:zlib';
import { fill, headerOf, type HttpAnswer, type HttpFile, type HttpRequest } from '../shared/http';
import { tr } from '../shared/i18n';

const MAX_BODY = 5 << 20;
const MAX_FILE = 50 << 20;
const MAX_REDIRECTS = 10;
const STOPPED = tr`arrêtée à votre demande`;

export type Headers = [name: string, value: string][];
/** Requête dont tout est connu. */
export interface Prepared {
  method: string;
  url: URL;
  headers: Headers;
  body?: Buffer;
  redirect: boolean;
  /** -1 : sans limite. */
  maxRedirects?: number;
  /** Donne aussi les secrets aux autres sites d'une redirection. */
  trustRedirects?: boolean;
  /** Accepte tout certificat. */
  insecure?: boolean;
  cookies?: CookieJar;
}
/** Cookies gardés d'un appel à l'autre. */
export interface CookieJar {
  store(url: URL, headers: Headers): void;
  /** Valeur de l'en-tête « Cookie » ; vide s'il n'y en a pas. */
  header(url: URL): string;
}

/** Valeurs calculées : « {{$uuid}} », « {{$processEnv NOM}} »… Le nom des autres IDE est accepté aussi. */
function special(name: string): string | undefined {
  const [word, ...args] = name.split(/\s+/);
  const variable = word === '$processEnv' ? args[0] : /^\$env\.(.+)$/.exec(name)?.[1];
  if (variable) {
    const value = process.env[variable];
    if (value === undefined) throw new Error(tr`La variable d’environnement « ${variable} » n’est pas définie`);
    return value;
  }
  if (word === '$randomInt') {
    const [min, max] = args.length ? args.map(Number) : [0, 1000];
    return Number.isSafeInteger(min) && Number.isSafeInteger(max) && min < max ? String(randomInt(min, max)) : undefined;
  }
  if (args.length) return undefined;
  if (['$uuid', '$guid', '$random.uuid'].includes(word)) return randomUUID();
  if (word === '$timestamp') return String(Math.floor(Date.now() / 1000));
  if (word === '$isoTimestamp') return new Date().toISOString();
  return undefined;
}

/** `file` : chemin vérifié d'un fichier nommé par « < chemin » dans le contenu. */
async function prepare(request: HttpRequest, { variables }: HttpFile, file: (name: string) => string): Promise<Prepared> {
  if (request.error) throw new Error(request.error);
  const value = (text: string) => fill(text, variables, special);
  const headers = request.headers.map(([name, v]): [string, string] => [name, value(v)]);
  if (request.method === 'CONNECT') throw new Error(tr`La méthode CONNECT n’est pas prise en charge`);

  let address = value(request.url);
  if (address.startsWith('/')) {
    const host = headerOf(headers, 'host');
    if (!host) throw new Error(tr`Adresse incomplète : ajoutez la machine, ou un en-tête « Host »`);
    address = host + address;
  }
  const url = toUrl(address);

  // « Basic nom motdepasse » : le codage demandé par HTTP est fait ici.
  for (const header of headers) {
    const [, user, password] = (header[0].toLowerCase() === 'authorization' && /^Basic\s+([^\s:]+)(?::|\s+)(.*)$/i.exec(header[1])) || [];
    if (user) header[1] = `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`;
  }

  const type = headerOf(headers, 'content-type') ?? '';
  const multipart = /^multipart\//i.test(type);
  let body: Buffer | undefined;
  if (request.body) {
    const parts: Buffer[] = [];
    const newline = multipart ? '\r\n' : '\n';
    // Un formulaire peut s'écrire un champ par ligne.
    const text = /x-www-form-urlencoded/i.test(type) ? request.body.replace(/\n\s*(?=&)/g, '') : request.body;
    for (const [i, line] of text.split('\n').entries()) {
      if (i) parts.push(Buffer.from(newline));
      const [, name] = /^<\s+(\S.*?)\s*$/.exec(line) ?? [];
      parts.push(name ? await readPart(file(value(name)), name) : Buffer.from(value(line)));
    }
    if (multipart) parts.push(Buffer.from(newline));
    body = Buffer.concat(parts);
  }
  return { method: request.method, url, headers, body, redirect: request.redirect };
}

export function toUrl(address: string): URL {
  if (address.startsWith('/')) throw new Error(tr`Adresse incomplète, sans machine : ${address}`);
  const whole = /^[a-z][a-z\d+.-]*:\/\//i.test(address) ? address : `http://${address}`;
  if (!URL.canParse(whole)) throw new Error(tr`Adresse invalide : ${address}`);
  const url = new URL(whole);
  if (!/^https?:$/.test(url.protocol)) throw new Error(tr`Seules les adresses http et https sont prises en charge : ${address}`);
  return url;
}

export async function readPart(path: string, name: string): Promise<Buffer> {
  const info = await stat(path).catch(() => undefined);
  if (!info?.isFile()) throw new Error(tr`Fichier introuvable : ${name}`);
  if (info.size > MAX_FILE) throw new Error(tr`Fichier trop volumineux (plus de 50 Mo) : ${name}`);
  return readFile(path);
}

const without = (headers: Headers, ...names: string[]) => headers.filter(([n]) => !names.includes(n.toLowerCase()));

/** En-têtes qui partent vraiment : ceux du fichier, et ceux qu'il laisse à Triskell. */
function complete({ url, headers, body, method, cookies }: Prepared): Headers {
  const defaults: Headers = [['Host', url.host], ['User-Agent', 'Triskell'], ['Accept', '*/*'], ['Accept-Encoding', 'gzip, deflate, br'], ['Connection', 'close']];
  if (url.username && !headerOf(headers, 'authorization')) {
    defaults.push(['Authorization', `Basic ${Buffer.from(`${decodeURIComponent(url.username)}:${decodeURIComponent(url.password)}`).toString('base64')}`]);
  }
  // Une longueur écrite à la main devient fausse dès que le contenu change.
  let own = without(headers, 'content-length', 'transfer-encoding');
  const kept = cookies?.header(url);
  if (kept) own = [...without(own, 'cookie'), ['Cookie', [kept, ...own.filter(([n]) => n.toLowerCase() === 'cookie').map(([, v]) => v)].join('; ')]];
  const length: Headers = body || /^(?:POST|PUT|PATCH)$/.test(method) ? [['Content-Length', String(body?.length ?? 0)]] : [];
  return [...defaults.filter(([n]) => headerOf(own, n.toLowerCase()) === undefined), ...own, ...length];
}

function explain(e: NodeJS.ErrnoException, url: URL): Error {
  const known: Record<string, string> = {
    ECONNREFUSED: tr`Connexion refusée par ${url.host} : le service est-il lancé ?`,
    ENOTFOUND: tr`Machine introuvable : ${url.hostname}`,
    EAI_AGAIN: tr`Machine introuvable : ${url.hostname} (le réseau ne répond pas)`,
    ECONNRESET: tr`${url.host} a coupé la connexion sans répondre`,
    ETIMEDOUT: tr`${url.host} ne répond pas`,
    ERR_INVALID_CHAR: tr`Un en-tête contient un caractère interdit`,
    EPROTO: tr`${url.host} ne répond pas en HTTPS : essayez http://`,
  };
  const code = e.code ?? '';
  if (Object.hasOwn(known, code)) return new Error(known[code]);
  if (/SELF_SIGNED|UNABLE_TO_(?:VERIFY|GET_ISSUER)/.test(code)) return new Error(tr`Certificat de ${url.host} refusé : il est auto-signé, ou son autorité n’est pas connue`);
  if (/CERT|SIGNATURE/.test(code)) return new Error(tr`Certificat de ${url.host} refusé : ${e.message}`);
  return new Error(e.message || code || tr`Échec de la requête`);
}

function connect({ method, url, body, insecure }: Prepared, headers: Headers, signal: AbortSignal): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const { request } = url.protocol === 'https:' ? https : http;
    // « agent: false » : une connexion par requête, sans rien garder ouvert ensuite.
    let sent;
    try {
      sent = request(url, { method, agent: false, setHost: false, signal, headers: headers.flat(), ...(insecure && { rejectUnauthorized: false }) });
    } catch (e) {
      return reject(explain(e as Error, url));
    }
    sent.on('response', resolve);
    // Un changement de protocole (WebSocket) n'a pas de contenu à montrer.
    sent.on('upgrade', (response, socket) => (socket.destroy(), response.destroy(), resolve(response)));
    sent.on('error', (e) => reject(signal.aborted ? new Error(tr`Requête annulée`) : explain(e, url)));
    sent.end(body);
  });
}

function decoder(encoding: string): Transform | undefined {
  // Une réponse coupée montre ce qui en est arrivé.
  const partial = { finishFlush: constants.Z_SYNC_FLUSH };
  if (encoding === 'gzip' || encoding === 'x-gzip') return createGunzip(partial);
  if (encoding === 'deflate') return createInflate(partial);
  if (encoding === 'br') return createBrotliDecompress({ finishFlush: constants.BROTLI_OPERATION_FLUSH });
  return undefined;
}

/** Lit le contenu ; arrêté ou coupé, il rend ce qui est arrivé. */
function read(response: IncomingMessage, signal: AbortSignal): Promise<{ data: Buffer; incomplete?: string }> {
  return new Promise((resolve) => {
    if (response.destroyed) return resolve({ data: Buffer.alloc(0), incomplete: signal.aborted ? STOPPED : undefined });
    const chunks: Buffer[] = [];
    let size = 0;
    const unpack = decoder((response.headers['content-encoding'] ?? '').trim().toLowerCase());
    const end = (incomplete?: string) => {
      resolve({ data: Buffer.concat(chunks), incomplete });
      response.destroy();
      unpack?.destroy();
    };
    const cut = () => end(signal.aborted ? STOPPED : tr`connexion coupée par le serveur`);
    response.on('error', cut).on('aborted', cut);
    (unpack ? response.pipe(unpack) : response)
      .on('data', (chunk: Buffer) => {
        const room = MAX_BODY - size;
        chunks.push(chunk.subarray(0, room));
        size += Math.min(chunk.length, room);
        if (chunk.length > room) end(tr`seuls les 5 premiers Mo sont montrés`);
      })
      .on('end', () => end());
    unpack?.on('error', () => end(tr`contenu compressé illisible`));
  });
}

/** Texte du contenu ; rien s'il est binaire. */
function decode(data: Buffer, type: string, whole: boolean): string | undefined {
  const charset = /charset\s*=\s*"?([^\s;"]+)/i.exec(type)?.[1];
  if (charset) {
    try {
      return new TextDecoder(charset).decode(data);
    } catch {
      // Jeu de caractères inconnu : traité comme s'il n'était pas annoncé.
    }
  }
  if (data.includes(0)) return undefined;
  try {
    // Coupé, le contenu peut finir au milieu d'un caractère.
    return new TextDecoder('utf-8', { fatal: true }).decode(data, { stream: !whole });
  } catch {
    return /^(?:image|audio|video|font)\/|octet-stream|zip|pdf/i.test(type) ? undefined : data.toString('latin1');
  }
}

/** L'adresse montrée ne répète pas un mot de passe. */
function shown(url: URL): string {
  const copy = new URL(url);
  copy.username = copy.password = '';
  return copy.href;
}
const pairs = (raw: string[]): Headers => Array.from({ length: raw.length / 2 }, (_, i) => [raw[2 * i], raw[2 * i + 1]]);

/** Envoie une requête d'un fichier .http. */
export async function sendHttp(request: HttpRequest, all: HttpFile, file: (name: string) => string, signal: AbortSignal): Promise<HttpAnswer> {
  return (await exchange(await prepare(request, all, file), signal)).answer;
}

/** `data` : contenu tel que reçu, une fois décompressé. */
export async function exchange(first: Prepared, signal: AbortSignal): Promise<{ answer: HttpAnswer; data: Buffer; version: string }> {
  let next = first;
  const limit = first.maxRedirects ?? MAX_REDIRECTS;
  const redirects: HttpAnswer['redirects'] = [];
  const start = performance.now();
  for (;;) {
    const sent = complete(next);
    const response = await connect(next, sent, signal);
    const status = response.statusCode!;
    const { location } = response.headers;
    next.cookies?.store(next.url, pairs(response.rawHeaders));
    if (next.redirect && location && [301, 302, 303, 307, 308].includes(status)) {
      response.destroy();
      if (redirects.length === limit) throw new Error(tr`Plus de ${limit} redirections à la suite, la dernière vers ${location}`);
      if (!URL.canParse(location, next.url)) throw new Error(tr`Redirection vers une adresse invalide : ${location}`);
      redirects.push({ status, url: shown(next.url) });
      next = follow(next, new URL(location, next.url), status);
      continue;
    }
    const { data, incomplete } = await read(response, signal);
    const headers = pairs(response.rawHeaders);
    const answer = {
      method: next.method, url: shown(next.url), sent, redirects, status, reason: response.statusMessage ?? '', headers,
      text: decode(data, headerOf(headers, 'content-type') ?? '', !incomplete), size: data.length, ms: Math.round(performance.now() - start), incomplete,
    };
    return { answer, data, version: response.httpVersion };
  }
}

/** Comme un navigateur : une page demandée après un formulaire l'est par GET, et un autre site ne reçoit aucun secret. */
function follow(from: Prepared, url: URL, status: number): Prepared {
  if (!/^https?:$/.test(url.protocol)) throw new Error(tr`Redirection vers une adresse qui n’est ni http ni https : ${url.href}`);
  let { method, body } = from;
  let headers = without(from.headers, 'host');
  if ((status === 303 && method !== 'HEAD') || (status <= 302 && method === 'POST')) {
    method = 'GET';
    body = undefined;
    headers = without(headers, 'content-type', 'content-encoding');
  }
  if (url.origin !== from.url.origin && !from.trustRedirects) headers = without(headers, 'authorization', 'cookie', 'proxy-authorization');
  else if (!url.username) [url.username, url.password] = [from.url.username, from.url.password];
  return { ...from, method, url, headers, body };
}
