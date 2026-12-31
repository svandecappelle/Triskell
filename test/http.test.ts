/** Requêtes d'un fichier .http : lecture du format, envoi à un vrai serveur local, limites et agent SSH. L'affichage s'essaie dans e2e.test.ts. */
import { spawn } from 'node:child_process';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createServer as createTcp, type AddressInfo } from 'node:net';
import { brotliCompressSync, deflateSync, gzipSync } from 'node:zlib';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { join, slash } from '../src/main/paths';
import { createWorkspace } from '../src/main/workspace';
import { AGENT_READY } from '../src/shared/agent';
import { fill, type HttpAnswer, languageOfType, parseHttp, prettyJson, requestAt } from '../src/shared/http';
import { jsonLines } from '../src/shared/json-lines';
import { tempDir, until } from './fixture';

const only = (text: string) => parseHttp(text).requests[0];

test('lecture : séparateurs, noms, variables, en-têtes et contenu', () => {
  const file = parseHttp([
    '@base = http://localhost:8080', '# un commentaire', '', 'GET {{base}}/un', '  ?page=2', '  &tri=nom HTTP/1.1', 'Accept: application/json', '// commentaire', 'X-Vide:', '',
    '### Créer', '# @no-redirect', 'post {{base}}/deux HTTP/1.1', 'Content-Type: text/plain', '', 'ligne 1', '', '# pas un commentaire', '', '###', '# @name dernier', 'localhost:9000/trois', '', '### vide', '',
  ].join('\r\n'));
  expect(file.variables).toEqual({ base: 'http://localhost:8080' });
  expect(file.requests).toEqual([
    { line: 4, from: 1, to: 10, name: '', method: 'GET', url: '{{base}}/un?page=2&tri=nom', headers: [['Accept', 'application/json'], ['X-Vide', '']], body: '', redirect: true, error: undefined },
    { line: 13, from: 11, to: 19, name: 'Créer', method: 'POST', url: '{{base}}/deux', headers: [['Content-Type', 'text/plain']], body: 'ligne 1\n\n# pas un commentaire', redirect: false, error: undefined },
    { line: 22, from: 20, to: 23, name: 'dernier', method: 'GET', url: 'localhost:9000/trois', headers: [], body: '', redirect: true, error: undefined },
  ]);
  expect([1, 10, 11, 19, 22, 24].map((l) => requestAt(file, l)?.line)).toEqual([4, 4, 13, 13, 22, undefined]);
  expect(parseHttp('').requests).toEqual([]);
});

test('lecture : ce qui ne peut pas partir dit pourquoi', () => {
  expect(only('GET http://x\nAccept application/json').error).toMatch(/^Ligne 2 : en-tête attendu/);
  expect(only('GET http://x\n\n> {% client.test() %}').error).toMatch(/^Ligne 3 : les scripts/);
  expect(only('< {% x %}\nGET http://x').error).toMatch(/^Ligne 1 : les scripts/);
});

test('variables : imbriquées, inconnues, en boucle', () => {
  const none = () => undefined;
  expect(fill('{{a}}/{{ b }}', { a: '{{b}}!', b: 'x' }, none)).toBe('x!/x');
  expect(() => fill('{{c}}', {}, none)).toThrow('Variable inconnue : « c »');
  expect(() => fill('{{constructor}}', parseHttp('').variables, none)).toThrow('Variable inconnue');
  expect(() => fill('{{a}}', { a: '{{b}}', b: '{{a}}' }, none)).toThrow('se contient elle-même');
  expect(() => fill('{{$rien}}', {}, none)).toThrow('pas pris en charge');
});

test('JSON : aligné sans changer une valeur', () => {
  expect(prettyJson('{"n":12345678901234567890,"n":1.0,"v":{},"l":[ ],"t":[1,"a\\"{,",true]}')).toBe('{\n  "n": 12345678901234567890,\n  "n": 1.0,\n  "v": {},\n  "l": [],\n  "t": [\n    1,\n    "a\\"{,",\n    true\n  ]\n}');
  expect(prettyJson('{"coupé":')).toBeUndefined();
  const long = `["${'a\\n'.repeat(1_500_000)}"]`;
  expect(prettyJson(long)?.length).toBe(long.length + 4);
  expect(['application/json; charset=utf-8', 'application/problem+json', 'image/svg+xml', 'text/html', ''].map(languageOfType)).toEqual(['json', 'json', 'xml', 'html', 'plaintext']);
});

// ---- envoi ----
interface Seen {
  method: string;
  url: string;
  headers: IncomingMessage['headers'];
  body: Buffer;
}
let base = '';
let other = '';
let seen: Seen[] = [];
let open = 0;
const big = Buffer.alloc((5 << 20) + 10, 'é');
const answers: Record<string, (res: ServerResponse) => void> = {
  '/gzip': (res) => res.writeHead(200, { 'Content-Encoding': 'gzip' }).end(gzipSync('comprimé')),
  '/br': (res) => res.writeHead(200, { 'Content-Encoding': 'br' }).end(brotliCompressSync('comprimé')),
  '/deflate': (res) => res.writeHead(200, { 'Content-Encoding': 'deflate' }).end(deflateSync('comprimé')),
  '/gzip-faux': (res) => res.writeHead(200, { 'Content-Encoding': 'gzip' }).end('pas du gzip'),
  '/gzip-vide': (res) => res.writeHead(204, { 'Content-Encoding': 'gzip' }).end(),
  '/latin1': (res) => res.writeHead(200, { 'Content-Type': 'text/plain; charset=ISO-8859-1' }).end(Buffer.from('été', 'latin1')),
  '/binaire': (res) => res.writeHead(200, { 'Content-Type': 'image/png' }).end(Buffer.from([0x89, 0x50, 0, 1])),
  '/grand': (res) => res.end(big),
  '/bombe': (res) => res.writeHead(200, { 'Content-Encoding': 'gzip' }).end(gzipSync(Buffer.alloc(50 << 20, 'a'))),
  '/cookies': (res) => res.writeHead(200, 'Très bien'.normalize('NFD').replace(/[^ -~]/g, ''), [['Set-Cookie', 'a=1'], ['Set-Cookie', 'b=2']] as any).end(),
  '/302': (res) => res.writeHead(302, { Location: '/fin' }).end('ailleurs'),
  '/307': (res) => res.writeHead(307, { Location: `${other}/fin` }).end(),
  '/boucle': (res) => res.writeHead(302, { Location: '/boucle' }).end(),
  '/fichier': (res) => res.writeHead(302, { Location: 'file:///etc/passwd' }).end(),
  '/coupe': (res) => (res.writeHead(200, { 'Content-Length': '100' }), res.write('début'), setTimeout(() => res.destroy(), 50)),
  '/flux': (res) => (res.writeHead(200, { 'Content-Type': 'text/event-stream' }), void res.write('data: 1\n\n')),
  '/muet': () => {},
};
const server = createServer((req, res) => {
  const chunks: Buffer[] = [];
  open++;
  res.on('close', () => open--);
  req.on('data', (d) => chunks.push(d)).on('end', () => {
    seen.push({ method: req.method!, url: req.url!, headers: req.headers, body: Buffer.concat(chunks) });
    (answers[req.url!] ?? ((r) => r.end('ok')))(res);
  });
});
server.on('upgrade', (_req, socket) => socket.end('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n'));

const dir = slash(tempDir('triskell-http-'));
const root = `${dir}/projet`;
const { methods, control } = createWorkspace({ emit: () => {}, trash: async () => {}, userSettings: () => ({}) });
let id = 0;
const send = (text: string, path = `${root}/api/essai.http`): Promise<HttpAnswer> => {
  seen = [];
  return methods.httpSend(++id, path, text, only(text)?.line ?? 1);
};

beforeAll(async () => {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as AddressInfo;
  base = `http://127.0.0.1:${port}`;
  other = `http://localhost:${port}`;
  mkdirSync(join(root, 'api'), { recursive: true });
  writeFileSync(`${root}/api/image.bin`, Buffer.from([0, 255, 13, 10]));
  writeFileSync(`${dir}/secret.txt`, 'secret');
  control.open(root, true);
});
afterAll(() => {
  control.close();
  server.closeAllConnections();
  server.close();
});

test('envoi : méthode, en-têtes, contenu et valeurs calculées', async () => {
  process.env.TRISKELL_ESSAI = 'jeton';
  const a = await send(`@id = 7\nPUT ${base}/a b/{{id}}\nAuthorization: Bearer {{$processEnv TRISKELL_ESSAI}}\nX-Env: {{$env.TRISKELL_ESSAI}}\nX-Id: {{$uuid}} {{$timestamp}} {{$randomInt 5 6}}\nContent-Length: 3\nContent-Type: application/json\n\n{"id": {{id}}, "é": 1}`);
  expect(a).toMatchObject({ method: 'PUT', url: `${base}/a%20b/7`, status: 200, reason: 'OK', text: 'ok', size: 2, redirects: [], incomplete: undefined });
  expect(seen[0].body.toString()).toBe('{"id": 7, "é": 1}');
  expect(seen[0].headers).toMatchObject({ authorization: 'Bearer jeton', 'x-env': 'jeton', 'content-length': '18', 'user-agent': 'Triskell' });
  expect(seen[0].headers['x-id']).toMatch(/^[\da-f-]{36} \d{10} 5$/);
  // Ce qui est montré est ce qui est arrivé.
  expect(Object.fromEntries(a.sent.map(([n, v]) => [n.toLowerCase(), v]))).toEqual(seen[0].headers);
  // Un GET peut avoir un contenu, un POST peut n'en avoir aucun.
  await send(`GET ${base}/x\n\nrequête`);
  expect([seen[0].method, seen[0].body.toString()]).toEqual(['GET', 'requête']);
  await send(`POST ${base}/x`);
  expect(seen[0].headers['content-length']).toBe('0');
  expect(await send(`HEAD ${base}/gzip`)).toMatchObject({ status: 200, text: '', size: 0, incomplete: undefined });
});

test('envoi : écritures abrégées des adresses, mots de passe et formulaires', async () => {
  await send(`${base.slice(7)}/court`);
  expect(seen[0].url).toBe('/court');
  await send(`GET /relatif\nHost: ${base.slice(7)}`);
  expect([seen[0].url, seen[0].headers.host]).toEqual(['/relatif', base.slice(7)]);
  const basic = `Basic ${Buffer.from('moi:mot de passe').toString('base64')}`;
  for (const value of ['moi mot de passe', 'moi:mot de passe', basic.slice(6)]) {
    await send(`GET ${base}/x\nAuthorization: Basic ${value}`);
    expect(seen[0].headers.authorization).toBe(basic);
  }
  const a = await send(`GET ${base.replace('//', '//moi:mot%20de%20passe@')}/x`);
  expect([seen[0].headers.authorization, a.url]).toEqual([basic, `${base}/x`]);
  await send(`POST ${base}/x\nContent-Type: application/x-www-form-urlencoded\n\na=1\n&b=2`);
  expect(seen[0].body.toString()).toBe('a=1&b=2');
});

test('envoi : fichiers du projet seulement', async () => {
  await send(`POST ${base}/x\n\n< ./image.bin`);
  expect([...seen[0].body]).toEqual([0, 255, 13, 10]);
  await send(`POST ${base}/x\nContent-Type: multipart/form-data; boundary=B\n\n--B\nContent-Disposition: form-data; name="f"\n\n< image.bin\n--B--`);
  expect(seen[0].body.toString('latin1')).toBe('--B\r\nContent-Disposition: form-data; name="f"\r\n\r\n\0\xff\r\n\r\n--B--\r\n');
  seen = [];
  await expect(send(`POST ${base}/x\n\n< ../../secret.txt`)).rejects.toThrow('hors des dossiers ouverts');
  await expect(send(`POST ${base}/x\n\n< ${dir}/secret.txt`)).rejects.toThrow('hors des dossiers ouverts');
  await expect(send(`POST ${base}/x\n\n< absent.txt`)).rejects.toThrow('Fichier introuvable : absent.txt');
  await expect(send(`POST ${base}/x\n\n< image.bin`, '')).rejects.toThrow('Enregistrez d’abord');
  let linked = true;
  try {
    symlinkSync(`${dir}/secret.txt`, `${root}/api/lien.txt`);
  } catch {
    linked = false; // Windows réserve les liens au mode développeur.
  }
  if (linked) await expect(send(`POST ${base}/x\n\n< lien.txt`)).rejects.toThrow('hors des dossiers ouverts');
  expect(seen).toEqual([]);
});

test('réponse : compression, encodage, binaire, taille et connexion coupée', async () => {
  for (const path of ['gzip', 'br', 'deflate']) expect(await send(`GET ${base}/${path}`)).toMatchObject({ text: 'comprimé', size: 9, incomplete: undefined });
  expect(await send(`GET ${base}/gzip-faux`)).toMatchObject({ status: 200, incomplete: 'contenu compressé illisible' });
  expect(await send(`GET ${base}/gzip-vide`)).toMatchObject({ status: 204, text: '', incomplete: undefined });
  expect(await send(`GET ${base}/latin1`)).toMatchObject({ text: 'été', size: 3 });
  expect(await send(`GET ${base}/binaire`)).toMatchObject({ text: undefined, size: 4 });
  for (const path of ['grand', 'bombe']) {
    const a = await send(`GET ${base}/${path}`);
    expect([a.size, a.incomplete]).toEqual([5 << 20, 'seuls les 5 premiers Mo sont montrés']);
    expect(a.text).not.toContain('\ufffd');
  }
  expect((await send(`GET ${base}/cookies`)).headers.filter(([n]) => n === 'Set-Cookie')).toEqual([['Set-Cookie', 'a=1'], ['Set-Cookie', 'b=2']]);
  expect(await send(`GET ${base}/coupe`)).toMatchObject({ text: 'début', incomplete: 'connexion coupée par le serveur' });
  expect(await send(`GET ${base}/ws\nConnection: Upgrade\nUpgrade: websocket`)).toMatchObject({ status: 101, text: '' });
});

test('redirections : suivies sans donner les secrets à un autre site, ou montrées', async () => {
  const secret = 'Authorization: Bearer x\nCookie: a=1\nContent-Type: text/plain\n\ncontenu';
  expect(await send(`POST ${base}/302\n${secret}`)).toMatchObject({ method: 'GET', url: `${base}/fin`, status: 200, redirects: [{ status: 302, url: `${base}/302` }] });
  expect([seen[1].method, seen[1].body.length, seen[1].headers.authorization, seen[1].headers['content-type']]).toEqual(['GET', 0, 'Bearer x', undefined]);
  expect(await send(`POST ${base}/307\n${secret}`)).toMatchObject({ method: 'POST', url: `${other}/fin` });
  expect([seen[1].method, seen[1].body.toString(), seen[1].headers.authorization, seen[1].headers.cookie, seen[1].headers.host]).toEqual(['POST', 'contenu', undefined, undefined, other.slice(7)]);
  expect(await send(`# @no-redirect\nGET ${base}/302`)).toMatchObject({ status: 302, text: 'ailleurs', redirects: [] });
  await expect(send(`GET ${base}/boucle`)).rejects.toThrow('Plus de 10 redirections');
  await expect(send(`GET ${base}/fichier`)).rejects.toThrow('ni http ni https');
});

test('échecs : expliqués en clair', async () => {
  const closed = createTcp();
  await new Promise<void>((r) => closed.listen(0, '127.0.0.1', r));
  const { port } = closed.address() as AddressInfo;
  await new Promise((r) => closed.close(r));
  await expect(send(`GET http://127.0.0.1:${port}/`)).rejects.toThrow(`Connexion refusée par 127.0.0.1:${port}`);
  await expect(send(`GET http://localhost:${port}/`)).rejects.toThrow('Connexion refusée');
  await expect(send(`GET ${base.replace('http', 'https')}/`)).rejects.toThrow('essayez http://');
  await expect(send('GET ftp://x/')).rejects.toThrow('http et https');
  await expect(send('GET /x')).rejects.toThrow('Adresse incomplète');
  await expect(send(`CONNECT ${base}`)).rejects.toThrow('CONNECT');
  await expect(send(`GET ${base}/x\nX-Mauvais: \u20ac`)).rejects.toThrow('caractère interdit');
  await expect(send(`GET ${base}/{{$processEnv TRISKELL_ABSENTE}}`)).rejects.toThrow('« TRISKELL_ABSENTE » n’est pas définie');
  await expect(send('# rien')).rejects.toThrow('Aucune requête');
  control.addFolder(`${dir}/projet`, false);
  try {
    await expect(send(`GET ${base}/x`)).rejects.toThrow('non approuvé');
  } finally {
    control.open(root, true);
  }
});

test('annulation : avant la réponse, pendant un flux, à la fermeture du dossier', async () => {
  const started = async (path: string) => {
    const pending = send(`GET ${base}${path}`);
    pending.catch(() => {});
    await until(() => seen.length === 1, path);
    await new Promise((r) => setTimeout(r, 100));
    return pending;
  };
  const wait = (path: string, stop: () => void) => {
    const result = started(path);
    void until(() => seen.length === 1, path).then(() => setTimeout(stop, 100));
    return result;
  };
  await expect(wait('/muet', () => methods.httpCancel(id))).rejects.toThrow('Requête annulée');
  expect(await wait('/flux', () => methods.httpCancel(id))).toMatchObject({ text: 'data: 1\n\n', incomplete: 'arrêtée à votre demande' });
  await expect(wait('/muet', () => control.open(root, true))).rejects.toThrow('Requête annulée');
  await until(() => open === 0, 'connexions fermées');
});

test('dossier distant : la requête part de l’agent SSH', async () => {
  const agent = spawn(process.execPath, [join(__dirname, '..', 'dist', 'agent.js')], { stdio: ['pipe', 'pipe', 'inherit'], env: { ...process.env, TRISKELL_NO_SHELL_ENV: '1', TRISKELL_ESSAI: 'du serveur' } });
  const replies: any[] = [];
  let ready = false;
  const receive = jsonLines((msg) => replies.push(msg));
  agent.stdout.setEncoding('utf8').on('data', (d: string) => {
    const start = ready ? 0 : d.indexOf(AGENT_READY) + AGENT_READY.length + 1;
    ready ||= d.includes(AGENT_READY);
    if (ready) receive(d.slice(start));
  });
  const ask = (n: number, method: string, ...args: unknown[]) => void agent.stdin.write(`${JSON.stringify({ id: n, method, args })}\n`);
  const reply = (n: number) => until(() => replies.find((a) => a.id === n), `réponse ${n}`);
  try {
    await until(() => ready, 'agent prêt');
    ask(1, 'open', root, true);
    await reply(1);
    seen = [];
    ask(2, 'httpSend', 1, `${root}/api/essai.http`, `GET ${base}/x\nX-Env: {{$processEnv TRISKELL_ESSAI}}`, 1);
    expect(await reply(2)).toMatchObject({ result: { status: 200, text: 'ok' } });
    expect(seen[0].headers['x-env']).toBe('du serveur');
    // L'agent répond pendant qu'une requête attend.
    ask(3, 'httpSend', 2, '', `GET ${base}/muet`, 1);
    await until(() => seen.length === 2, 'requête en attente');
    ask(4, 'httpCancel', 2);
    await reply(4);
    expect(await reply(3)).toMatchObject({ error: 'Requête annulée' });
  } finally {
    agent.stdin.end();
    agent.kill();
  }
});
