/** Fichiers .hurl : lecture du format, JSONPath, puis appels enchaînés vers un vrai serveur local et par l'agent SSH. L'affichage s'essaie dans e2e.test.ts. */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { Cookies } from '../src/main/hurl';
import { join, slash } from '../src/main/paths';
import { createWorkspace } from '../src/main/workspace';
import { AGENT_READY } from '../src/shared/agent';
import { entryAt, type HurlStep, parseHurl } from '../src/shared/hurl';
import { jsonLines } from '../src/shared/json-lines';
import { jsonPath, parseJson, writeJson } from '../src/shared/jsonpath';
import { tempDir, until } from './fixture';

const failure = (text: string) => {
  const { entries, error } = parseHurl(text);
  return error ?? entries.at(-1)?.error;
};

test('lecture : appels, sections, réponse, commentaires et lignes', () => {
  const file = parseHurl([
    '# Connexion', 'POST http://x/{{chemin}}?a=1 # suite', 'Accept: */*', 'X-Diese: a\\#b', '[Options]', 'retry: 2', '[Query]', 'q: deux mots', '', '{"nom": "{{ nom }}", "n": {{n}}, "l": [1, "}"]}', '',
    'HTTP/1.1 201', 'Content-Type: application/json', '[Captures]', 'jeton: jsonpath "$.jeton" redact', '[Asserts]', 'header "X" not contains "y" # non', 'jsonpath "$.l" count == 3', '`ok`', '',
    '# Lecture', '', 'GET http://x/fin', 'HTTP *', '', '# fin', '',
  ].join('\r\n'));
  expect(file.error).toBeUndefined();
  expect(file.entries.map((e) => [e.line, e.from, e.to, e.method, e.address, e.error])).toEqual([[2, 1, 19, 'POST', 'http://x/{{chemin}}?a=1', undefined], [23, 20, 27, 'GET', 'http://x/fin', undefined]]);
  const [first, second] = file.entries;
  expect(first.url).toEqual(['http://x/', { name: 'chemin', filters: [] }, '?a=1']);
  expect(first.headers.map((p) => [p.name.join(''), p.value.join('')])).toEqual([['Accept', '*/*'], ['X-Diese', 'a#b']]);
  expect(first.query).toEqual([{ line: 8, name: ['q'], value: ['deux mots'] }]);
  expect(first.body).toEqual({ kind: 'json', json: ['{"nom": "', { expression: { name: 'nom', filters: [] }, quoted: true }, '", "n": ', { expression: { name: 'n', filters: [] }, quoted: false }, ', "l": [1, "}"]}'] });
  expect(first.response).toMatchObject({ line: 12, version: '1.1', status: 201, captures: [{ line: 15, name: ['jeton'], redact: true }], body: { line: 19, body: { kind: 'text', text: ['ok'] } } });
  expect(first.response!.asserts.map((a) => [a.line, a.source, a.not, a.predicate, a.query.filters.map((f) => f.name)])).toEqual([[17, 'header "X" not contains "y"', true, 'contains', []], [18, 'jsonpath "$.l" count == 3', false, '==', ['count']]]);
  expect(second.response).toMatchObject({ status: undefined, version: undefined });
  expect([1, 19, 20, 27, 28].map((l) => entryAt(file, l)?.line)).toEqual([2, 2, 23, 23, undefined]);
  expect(parseHurl('# rien\n')).toEqual({ entries: [], error: undefined });
});

test('lecture : ce qui n’est pas compris ou pas pris en charge est dit, avec sa ligne', () => {
  const after = (text: string) => failure(`GET http://x\n${text}`);
  expect(failure('bonjour')).toMatch(/^Ligne 1 : appel attendu/);
  expect(failure('HTTP 200')).toMatch(/^Ligne 1 : réponse sans appel/);
  expect(after('HTTP 200\n[Asserts]\nxpath "//a" exists')).toBe('Ligne 4 : « xpath » n’est pas pris en charge');
  expect(after('HTTP 200\n[Asserts]\nstatus ressemble 3')).toBe('Ligne 4 : « ressemble » n’est pas pris en charge');
  expect(after('HTTP 200\n[Asserts]\nstatus ==')).toBe('Ligne 4 : valeur attendue après « == »');
  expect(after('HTTP 200\n[Asserts]\nstatus == 200 201')).toMatch(/^Ligne 4 : « 201 » n’est pas attendu/);
  expect(after('[Options]\nproxy: x')).toBe('Ligne 3 : l’option « proxy » n’est pas prise en charge');
  expect(after('[Asserts]\nstatus == 200')).toMatch(/^Ligne 2 : \[Asserts\] vient après/);
  expect(after('[Rien]')).toBe('Ligne 2 : section inconnue : [Rien]');
  expect(after('\n{"a": }')).toBe('Ligne 3 : JSON invalide');
  expect(after('```\nsans fin')).toBe('Ligne 2 : ``` de fin introuvable');
  expect(after('X: {{a b}}')).toMatch(/^Ligne 2 : « \{\{a b}} » n’est pas compris/);
  // Ce qui précède l'erreur reste lisible.
  expect(parseHurl('GET http://x\n\nGET http://y\n???').entries.map((e) => !!e.error)).toEqual([false, true]);
});

test('JSONPath : chemins, tranches, filtres et grands nombres', () => {
  const data = parseJson('{"livres":[{"t":"A","prix":8,"tags":["x"]},{"t":"B","prix":12.5},{"t":"C","prix":22,"isbn":null}],"é":{"a-b":1},"id":12345678901234567890}');
  const cases: [string, unknown[]][] = [
    ['$.livres[0].t', ['A']], ['$.livres[-1].t', ['C']], ['$.livres[9]', []], ['$.absent.x', []], ["$['livres'][1]['t']", ['B']], ['$["é"].a-b', [1]], ['$.é["a-b"]', [1]],
    ['$.livres[*].t', ['A', 'B', 'C']], ['$..t', ['A', 'B', 'C']], ['$.livres[0,2].t', ['A', 'C']], ['$.livres[1:].t', ['B', 'C']], ['$.livres[:-1].t', ['A', 'B']], ['$.livres[::-1].t', ['C', 'B', 'A']],
    ['$.livres[?@.prix < 10].t', ['A']], ['$.livres[?(@.prix > 10 && @.t != "C")].t', ['B']], ['$.livres[?@.isbn].t', ['C']], ['$.livres[?!@.isbn].t', ['A', 'B']], ["$.livres[?@.t == 'A' || @.prix >= 22].t", ['A', 'C']],
    ['$.livres[?length(@.tags) == 1].t', ['A']], ['$.livres[?match(@.t, "[AB]")].t', ['A', 'B']], ['$.id', [12345678901234567890n]],
  ];
  for (const [path, wanted] of cases) expect([path, jsonPath(path, data)]).toEqual([path, wanted]);
  for (const path of ['livres', '$.', '$[', '$.a b', '$[?@.a ==]']) expect(() => jsonPath(path, data), path).toThrow('JSONPath non compris');
  expect(writeJson(jsonPath('$.id', data))).toBe('[12345678901234567890]');
});

test('cookies : domaine, chemin, durée et suppression', () => {
  const jar = new Cookies();
  const at = (u: string) => jar.header(new URL(u));
  jar.store(new URL('http://api.test.fr/v1/connexion'), [['Set-Cookie', 'a=1'], ['set-cookie', 'b=2; Domain=.test.fr; Path=/'], ['Set-Cookie', 'c=3; Domain=autre.fr'], ['Set-Cookie', 'd=4; Domain=fr'], ['Set-Cookie', 's=5; Path=/; Secure'], ['Set-Cookie', 'e=6; Max-Age=0']]);
  expect(at('http://api.test.fr/v1/x')).toBe('a=1; b=2');
  expect(at('http://api.test.fr/v10')).toBe('b=2');
  expect(at('https://api.test.fr/')).toBe('b=2; s=5');
  expect(at('http://www.test.fr/v1/x')).toBe('b=2');
  expect(at('http://montest.fr/')).toBe('');
  expect(at('http://autre.fr/')).toBe('');
  jar.store(new URL('http://api.test.fr/'), [['Set-Cookie', 'b=; Domain=test.fr; Path=/; Max-Age=-1']]);
  expect(at('http://api.test.fr/')).toBe('');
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
let ready = 0;
const json = (res: ServerResponse, value: unknown, status = 200, headers = {}) => void res.writeHead(status, { 'Content-Type': 'application/json', ...headers }).end(typeof value === 'string' ? value : JSON.stringify(value));
const answers: Record<string, (res: ServerResponse, req: Seen) => void> = {
  '/connexion': (res) => json(res, '{"jeton":"abc\\"1","id":12345678901234567890,"roles":["admin","lecteur"],"vide":[],"rien":null,"prix":1.5}', 200, { 'Set-Cookie': 'session=s1; Path=/; HttpOnly; Max-Age=60' }),
  '/moi': (res, req) => (req.headers.authorization === 'Bearer abc"1' ? json(res, { nom: 'Zoé', né: '2020-01-02T03:04:05Z' }) : json(res, { erreur: 'non' }, 401)),
  '/pret': (res) => json(res, { essai: ++ready }, ready < 3 ? 503 : 200),
  '/ailleurs': (res) => res.writeHead(302, { Location: `${other}/fin`, 'Set-Cookie': 'pas=1; Path=/' }).end(),
  '/binaire': (res) => res.end(Buffer.from([0xef, 0xbb, 0, 1])),
  '/muet': () => {},
};
const server = createServer((req, res) => {
  const chunks: Buffer[] = [];
  open++;
  res.on('close', () => open--);
  req.on('data', (d) => chunks.push(d)).on('end', () => {
    const got = { method: req.method!, url: req.url!, headers: req.headers, body: Buffer.concat(chunks) };
    seen.push(got);
    (answers[req.url!] ?? ((r) => r.end('ok')))(res, got);
  });
});

const dir = slash(tempDir('triskell-hurl-'));
const root = `${dir}/projet`;
let settings: Record<string, unknown> = {};
const events: { id: number; index: number; step: HurlStep }[] = [];
const ends: number[] = [];
const { methods, control } = createWorkspace({ emit: (event, payload) => void (event === 'hurl-step' && ((payload as any).step ? events.push(payload as any) : ends.push((payload as any).id))), trash: async () => {}, userSettings: () => settings });
let id = 0;
/** Lance le fichier, et rend le dernier état de chaque appel. */
async function run(text: string, count = Infinity, path = `${root}/api/essai.hurl`): Promise<HurlStep[]> {
  const mine = ++id;
  await methods.hurlRun(mine, path, text.replaceAll('$BASE', base), count);
  expect(ends.at(-1)).toBe(mine);
  const steps: HurlStep[] = [];
  for (const e of events) if (e.id === mine) steps[e.index] = e.step;
  return steps;
}
const failed = (s: HurlStep) => s.checks.filter((c) => !c.ok).map((c) => `${c.line} ${c.text} → ${c.detail}`);
const LOGIN = 'POST $BASE/connexion\nHTTP 200\n[Captures]\njeton: jsonpath "$.jeton"\n';

beforeAll(async () => {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as AddressInfo;
  base = `http://127.0.0.1:${port}`;
  other = `http://localhost:${port}`;
  mkdirSync(join(root, 'api'), { recursive: true });
  writeFileSync(`${root}/api/photo.png`, Buffer.from([1, 2, 3]));
  writeFileSync(`${dir}/secret.txt`, 'secret');
  control.open(root, true);
});
beforeEach(() => {
  seen = [];
  settings = {};
  ready = 0;
});
afterAll(() => {
  control.close();
  server.closeAllConnections();
  server.close();
});

test('enchaînement : valeurs et cookies d’une réponse servent aux appels suivants', async () => {
  const steps = await run(`${LOGIN}id: jsonpath "$.id"
roles: jsonpath "$.roles"
secret: jsonpath "$.jeton" redact
session: cookie "session"

GET $BASE/moi
Authorization: Bearer {{jeton}}
HTTP 200
[Captures]
nom: jsonpath "$.nom"
[Asserts]
jsonpath "$.nom" == "Zoé"

POST $BASE/articles
{"auteur": "{{nom}}", "jeton": "{{jeton}}", "id": {{id}}, "roles": {{roles}}, "premier": "{{roles first}}"}
`);
  expect(steps.map((s) => [s.done, s.error, s.answer?.status, failed(s)])).toEqual([[true, undefined, 200, []], [true, undefined, 200, []], [true, undefined, 200, []]]);
  expect(steps[0].captures).toEqual([['jeton', 'abc"1'], ['id', '12345678901234567890'], ['roles', '["admin","lecteur"]'], ['secret', '•••'], ['session', 's1']]);
  expect(seen.map((s) => s.headers.cookie)).toEqual([undefined, 'session=s1', 'session=s1']);
  // Guillemet échappé, grand nombre intact.
  expect(seen[2].body.toString()).toBe('{"auteur": "Zoé", "jeton": "abc\\"1", "id": 12345678901234567890, "roles": ["admin","lecteur"], "premier": "admin"}');
  expect(seen[2].headers['content-type']).toBe('application/json');
  // Jusqu'au deuxième seulement ; un lancement ne garde rien du précédent.
  seen = [];
  expect(await run(`${LOGIN}\nGET $BASE/moi\nAuthorization: Bearer {{jeton}}\n\nGET $BASE/x`, 2)).toHaveLength(2);
  expect(seen.map((s) => [s.url, s.headers.cookie])).toEqual([['/connexion', undefined], ['/moi', 'session=s1']]);
});

test('arrêt au premier échec, avec ce qui a été reçu', async () => {
  const next = '\nGET $BASE/suite';
  let steps = await run(`GET $BASE/moi\nHTTP 200\n[Captures]\nnom: jsonpath "$.nom"\n${next}`);
  expect([steps.length, steps[0].error, failed(steps[0])]).toEqual([1, undefined, ['2 statut 200 → reçu : 401']]);
  steps = await run(`GET $BASE/connexion\nHTTP 200\n[Captures]\nx: jsonpath "$.absent"\n${next}`);
  expect([steps.length, steps[0].error]).toEqual([1, 'Ligne 4 : « x » n’a aucune valeur dans cette réponse']);
  steps = await run(`GET $BASE/{{jeton}}\n${next}`);
  expect([steps.length, steps[0].error]).toEqual([1, expect.stringContaining('Variable inconnue : « jeton »')]);
  steps = await run(`GET $BASE/x\nHTTP 200\n[Captures]\nx: jsonpath "$.a"`);
  expect(steps[0].error).toBe('Ligne 4 : « x » n’a pas pu être lu. La réponse n’est pas du JSON');
  // Une erreur de lecture n'empêche que ce qui la contient.
  seen = [];
  await expect(run('GET $BASE/x\n\nGET $BASE/y\n[Rien]')).rejects.toThrow('Ligne 4 : section inconnue');
  expect(seen).toEqual([]);
  expect(await run('GET $BASE/x\n\nGET $BASE/y\n[Rien]', 1)).toHaveLength(1);
  expect(seen).toHaveLength(1);
});

test('vérifications : valeurs, filtres et comparaisons', async () => {
  const good = `status == 200
status < 300
version == "1.1"
url endsWith "/connexion"
header "content-type" == "application/json"
header "X-Rien" not exists
cookie "session" == "s1"
cookie "session[Max-Age]" == 60
cookie "session[HttpOnly]" exists
cookie "session[Secure]" not exists
duration < 60000
body contains "jeton"
body matches /"id":\\d+/
regex /"prix":([\\d.]+)/ toFloat == 1.5
bytes count > 10
sha256 == hex,${'$SHA'};
jsonpath "$.jeton" == "abc\\"1"
jsonpath "$.id" == 12345678901234567890
jsonpath "$.id" isInteger
jsonpath "$.rien" == null
jsonpath "$.rien" exists
jsonpath "$.absent" not exists
jsonpath "$.roles" count == 2
jsonpath "$.roles" contains "admin"
jsonpath "$.roles" not contains "autre"
jsonpath "$.roles[*]" isList
jsonpath "$.roles" nth 1 replaceRegex /l(e)/ "L$1" == "Lecteur"
jsonpath "$.vide" isEmpty
jsonpath "$.prix" isFloat
jsonpath "$.jeton" split "c" first == "ab"
jsonpath "$.jeton" utf8Encode base64Encode base64Decode utf8Decode urlEncode == "abc%221"
jsonpath "$.jeton" isUuid`.split('\n');
  const [sent] = await run('GET $BASE/connexion');
  const lines = good.join('\n').replace('$SHA', createHash('sha256').update(sent.answer!.text!).digest('hex'));
  const [step] = await run(`GET $BASE/connexion\nHTTP 200\n[Asserts]\n${lines}`);
  expect(failed(step)).toEqual([`${3 + good.length} jsonpath "$.jeton" isUuid → reçu : "abc\\"1"`]);
  const [wrong] = await run(`GET $BASE/connexion\nHTTP/2 200\nContent-Type: text/html\n[Options]`.replace('\n[Options]', '\n[Asserts]\njsonpath "$.id" == 1\njsonpath "$.absent" not == 1\njsonpath "$.roles" > 3\njsonpath "$.jeton" toInt == 3\nstatus == {{inconnue}}'));
  expect(failed(wrong)).toEqual(['2 HTTP/2 → reçu : HTTP/1.1']);
  const [others] = await run(`GET $BASE/connexion\nHTTP 200\nContent-Type: text/html\n[Asserts]\njsonpath "$.id" == 1\njsonpath "$.absent" not == 1\njsonpath "$.roles" > 3\njsonpath "$.jeton" toInt == 3\nstatus == {{inconnue}}`);
  expect(failed(others)).toEqual([
    '3 Content-Type: text/html → reçu : application/json', '5 jsonpath "$.id" == 1 → reçu : 12345678901234567890', '6 jsonpath "$.absent" not == 1 → aucune valeur',
    '7 jsonpath "$.roles" > 3 → ["admin","lecteur"] et 3 ne se comparent pas', '8 jsonpath "$.jeton" toInt == 3 → Le filtre « toInt » ne s’applique pas à "abc\\"1"', expect.stringMatching(/^9 .*Variable inconnue/),
  ]);
});

test('contenu attendu : texte, JSON à l’identique, octets', async () => {
  for (const [path, body] of [['x', '`ok`'], ['x', '```\nok```'], ['binaire', 'hex,efbb 0001;'], ['binaire', 'base64,77sAAQ==;']]) expect(failed((await run(`GET $BASE/${path}\nHTTP 200\n${body}`))[0]), body).toEqual([]);
  expect(failed((await run('GET $BASE/moi\nHTTP 401\n{ "erreur": "non" }'))[0])[0]).toContain('espaces ou ordre différents');
  expect(failed((await run('GET $BASE/x\nHTTP 200\n`non`'))[0])).toEqual(['3 contenu de la réponse → reçu : "ok"']);
});

test('contenus envoyés : formulaire, fichiers, GraphQL, XML, texte, identifiants', async () => {
  const sent = async (text: string) => {
    seen = [];
    const steps = await run(text);
    expect(steps.map((s) => s.error)).toEqual(steps.map(() => undefined));
    return seen[0];
  };
  let s = await sent('POST $BASE/f?z=0\n[Query]\nq: a&b\n[Form]\nnom: Zoé B\nx: 1=2\n[Cookies]\nc: v\n[BasicAuth]\nmoi: mot de passe');
  expect([s.url, s.body.toString(), s.headers['content-type'], s.headers.cookie]).toEqual(['/f?z=0&q=a%26b', 'nom=Zo%C3%A9%20B&x=1%3D2', 'application/x-www-form-urlencoded', 'c=v']);
  expect(s.headers.authorization).toBe(`Basic ${Buffer.from('moi:mot de passe').toString('base64')}`);
  s = await sent('POST $BASE/f\n[Multipart]\nchamp: valeur\nphoto: file,photo.png;\nautre: file,photo.png; text/plain');
  const boundary = /boundary=(.+)/.exec(s.headers['content-type']!)![1];
  expect(s.body.toString('latin1').split(`--${boundary}`)).toEqual([
    '', '\r\nContent-Disposition: form-data; name="champ"\r\n\r\nvaleur\r\n', '\r\nContent-Disposition: form-data; name="photo"; filename="photo.png"\r\nContent-Type: image/png\r\n\r\n\x01\x02\x03\r\n',
    '\r\nContent-Disposition: form-data; name="autre"; filename="photo.png"\r\nContent-Type: text/plain\r\n\r\n\x01\x02\x03\r\n', '--\r\n',
  ]);
  s = await sent('POST $BASE/g\n```graphql\nquery ($id: Int) { x(id: $id) }\nvariables {"id": 1}\n```');
  expect(JSON.parse(s.body.toString())).toEqual({ query: 'query ($id: Int) { x(id: $id) }\n', variables: { id: 1 } });
  s = await sent('POST $BASE/x\nContent-Type: application/xml\n<?xml version="1.0"?>\n<a b=">"><a/>\n\ntexte</a>\nHTTP 200');
  expect(s.body.toString()).toBe('<?xml version="1.0"?>\n<a b=">"><a/>\n\ntexte</a>');
  expect((await sent('POST $BASE/x\n```\nligne 1\n# 2\n```')).body.toString()).toBe('ligne 1\n# 2\n');
  expect([...(await sent('POST $BASE/x\nfile,photo.png;')).body]).toEqual([1, 2, 3]);
  seen = [];
  expect((await run('POST $BASE/x\nfile,../../secret.txt;'))[0].error).toContain('hors des dossiers ouverts');
  expect((await run('POST $BASE/x\n[Multipart]\nf: file,../../secret.txt;'))[0].error).toContain('hors des dossiers ouverts');
  expect(seen).toEqual([]);
});

test('options : redirections, essais répétés, appel passé, variable, délai', async () => {
  expect((await run('GET $BASE/ailleurs\nHTTP 302'))[0].answer).toMatchObject({ status: 302, redirects: [] });
  seen = [];
  const [moved] = await run('GET $BASE/ailleurs\nAuthorization: Bearer x\n[Options]\nlocation: true\nHTTP 200\n[Asserts]\nurl endsWith "/fin"');
  expect(failed(moved)).toEqual([]);
  expect([seen[1].headers.authorization, seen[1].headers.cookie]).toEqual([undefined, undefined]);
  seen = [];
  await run('GET $BASE/ailleurs\nAuthorization: Bearer x\n[Options]\nlocation-trusted: true');
  expect(seen[1].headers.authorization).toBe('Bearer x');
  expect((await run('GET $BASE/ailleurs\n[Options]\nlocation: true\nmax-redirs: 0'))[0].error).toContain('Plus de 0 redirections');

  const [retried] = await run('GET $BASE/pret\n[Options]\nretry: 5\nretry-interval: 10ms\nHTTP 200');
  expect([retried.tries, retried.answer!.text, failed(retried)]).toEqual([3, '{"essai":3}', []]);
  ready = -10;
  const [given] = await run('GET $BASE/pret\n[Options]\nretry: 1\nretry-interval: 10\nHTTP 200');
  expect([given.tries, failed(given)]).toEqual([2, ['5 statut 200 → reçu : 503']]);

  seen = [];
  const steps = await run('GET $BASE/a\n[Options]\nskip: true\n\nGET $BASE/{{v}}\n[Options]\nvariable: v=12\nheader: X-A: b\nuser: moi:x\n\nGET $BASE/{{v}}\n');
  expect([steps.map((s) => !!s.skipped), seen.map((s) => s.url), seen[0].headers['x-a']]).toEqual([[true, false, false], ['/12', '/12'], 'b']);
  expect((await run('GET $BASE/muet\n[Options]\nmax-time: 200ms'))[0].error).toBe('Pas de réponse en 0.2 s (option max-time)');
  expect((await run('GET $BASE/x\n[Options]\nretry: beaucoup'))[0].error).toBe('Ligne 3 : « retry » attend un nombre entier, pas « beaucoup »');
});

test('variables : réglages, environnement, et fichiers .http', async () => {
  process.env.HURL_VARIABLE_depuis_env = 'env';
  settings = { httpVariables: { hote: base, port: 80, essai: true } };
  await run('GET {{hote}}/{{depuis_env}}/{{port}}/{{essai}}');
  expect(seen[0].url).toBe('/env/80/true');
  await methods.httpSend(++id, '', '@port = 81\nGET {{hote}}/{{port}}', 2);
  expect(seen[1].url).toBe('/81');
  await expect(methods.httpSend(++id, '', 'GET {{hote}}/{{constructor}}', 1)).rejects.toThrow('Variable inconnue');
});

test('annulation : l’appel en cours s’arrête et la suite ne part pas', async () => {
  const pending = run('GET $BASE/x\n\nGET $BASE/muet\n[Options]\nretry: -1\n\nGET $BASE/y');
  await until(() => seen.length === 2, 'appel en attente');
  methods.httpCancel(id);
  const steps = await pending;
  expect([steps.length, steps[1].error, steps[1].done]).toEqual([2, 'Requête annulée', true]);
  await until(() => open === 0, 'connexions fermées');
  // Pendant l'attente entre deux essais aussi.
  ready = -100;
  const waiting = run('GET $BASE/pret\n[Options]\nretry: -1\nretry-interval: 1m\nHTTP 200');
  await until(() => events.some((e) => e.id === id && e.step.checks.length > 0) || seen.length === 3, 'premier essai');
  await new Promise((r) => setTimeout(r, 200));
  methods.httpCancel(id);
  expect((await waiting)[0].error).toBe('Requête annulée');
  control.addFolder(root, false);
  try {
    await expect(run('GET $BASE/x')).rejects.toThrow('non approuvé');
  } finally {
    control.open(root, true);
  }
});

test('dossier distant : les appels partent de l’agent SSH et s’annoncent un à un', async () => {
  const agent = spawn(process.execPath, [join(__dirname, '..', 'dist', 'agent.js')], { stdio: ['pipe', 'pipe', 'inherit'], env: { ...process.env, TRISKELL_NO_SHELL_ENV: '1', HURL_VARIABLE_ou: 'serveur' } });
  const replies: any[] = [];
  let started = false;
  const receive = jsonLines((msg) => replies.push(msg));
  agent.stdout.setEncoding('utf8').on('data', (d: string) => {
    const start = started ? 0 : d.indexOf(AGENT_READY) + AGENT_READY.length + 1;
    started ||= d.includes(AGENT_READY);
    if (started) receive(d.slice(start));
  });
  const ask = (n: number, method: string, ...args: unknown[]) => {
    agent.stdin.write(`${JSON.stringify({ id: n, method, args })}\n`);
    return until(() => replies.find((a) => a.id === n), `réponse ${n}`);
  };
  try {
    await until(() => started, 'agent prêt');
    await ask(1, 'open', root, true);
    seen = [];
    expect((await ask(2, 'hurlRun', 9, `${root}/api/essai.hurl`, `${LOGIN}\nGET $BASE/{{ou}}/{{jeton urlEncode}}`.replaceAll('$BASE', base), 2)).error).toBeUndefined();
    expect(seen.map((s) => s.url)).toEqual(['/connexion', '/serveur/abc%221']);
    const steps = replies.filter((r) => r.event === 'hurl-step').map((r) => r.payload ?? r.args?.[0]);
    expect(steps.filter((s: any) => s.step?.done).map((s: any) => [s.id, s.index, s.step.answer.status])).toEqual([[9, 0, 200], [9, 1, 200]]);
  } finally {
    agent.stdin.end();
    agent.kill();
  }
});
