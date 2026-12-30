/** Lecture de psql ; les requêtes elles-mêmes demandent un vrai PostgreSQL. */
import { execFileSync } from 'node:child_process';
import { chmodSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import * as database from '../src/main/database';
import { engine } from '../src/main/docker';
import { WINDOWS } from '../src/main/paths';
import { parseCsv } from '../src/shared/csv';
import { pretty } from '../src/shared/text';
import { fakeDocker, fakeProgram, sealedPath } from './fake-docker';
import { tempDir } from './fixture';

const access = (commands: Record<string, unknown> = {}) => ({ engine: engine(''), commands });
const dbServers = (...roots: string[]) => database.dbServers(access(), ...roots);
const dbQuery = (server: string, db: string, sql: string) => database.dbQuery(access(), server, db, sql);
const dbRows = (server: string, db: string, table: { schema: string; name: string }, offset: number, sort?: { column: string; desc: boolean }) => database.dbRows(access(), server, db, table, offset, sort);

afterEach(() => vi.unstubAllEnvs());
/** Lu une fois : chaque test remplace celui de Triskell. */
const { PATH } = process.env;
/** Faux docker, seul dans le PATH ; lui trouve les programmes du poste. */
function docker(script: string): void {
  const dir = tempDir('triskell-docker-');
  writeFileSync(join(dir, 'docker'), `#!/bin/sh\nPATH='${PATH}'\n${script}\n`);
  chmodSync(join(dir, 'docker'), 0o755);
  vi.stubEnv('PATH', sealedPath(dir));
}

test('CSV de psql : guillemets, retours à la ligne, cases vides', () => {
  expect(parseCsv('a,b\n1,"x,""y""\nz"\n,\n"",é\n')).toEqual([['a', 'b'], ['1', 'x,"y"\nz'], ['', ''], ['', 'é']]);
  expect(parseCsv('a\n\n1')).toEqual([['a'], [''], ['1']]);
  expect(parseCsv('a,')).toEqual([['a', '']]);
  expect(parseCsv('')).toEqual([]);
  const start = Date.now();
  expect(parseCsv('"a""b",c\n'.repeat(200_000))).toHaveLength(200_000);
  expect(Date.now() - start).toBeLessThan(2000);
});

test('JSON mis en forme sans arrondir les grands nombres', () => {
  expect(pretty('{"n":12345678901234567890,"l":[1, {"a":"x{,:\\"}"}],"v":{ },"b":true}')).toBe('{\n  "n": 12345678901234567890,\n  "l": [\n    1,\n    {\n      "a": "x{,:\\"}"\n    }\n  ],\n  "v": {},\n  "b": true\n}');
  expect(pretty('{pas du json')).toBe('{pas du json');
});

/** Conteneurs en marche : nom, image, dossier de docker compose. */
function running(...list: [name: string, image: string, dir?: string][]) {
  const fake = fakeDocker(list.map(([name, image, dir]) => ({ name, image, dir, status: 'running' })));
  vi.stubEnv('PATH', sealedPath(fake.bin));
  return fake;
}

test('conteneurs PostgreSQL : celui du dossier d’abord', async () => {
  running(['web', 'caddy:2'], ['postgres_autre', 'registre/equipe/image:1'], ['postgres_blog', 'registre/equipe/postgres-18:master'], ['base', 'postgis/postgis']);
  expect(await dbServers('/x/blog')).toEqual([{ name: 'postgres_blog', own: true }, { name: 'base', own: false }, { name: 'postgres_autre', own: false }]);
  const own = async (root: string) => (await dbServers(root)).filter((s) => s.own).map((s) => s.name);
  running(['postgres_blog_12345', 'x/postgres'], ['pg_blogueurs', 'x/postgres']);
  expect(await own('/x/blog')).toEqual(['postgres_blog_12345']);
  // Deux copies du même projet : rien n'est deviné.
  running(['postgres_blog_00000', 'x/postgres'], ['postgres_blog_12345', 'x/postgres']);
  expect(await own('/x/blog')).toEqual([]);
  // docker compose dit de quel dossier vient le conteneur.
  running(['blog-db-1', 'postgres:18', '/autre/blog'], ['base-1', 'postgres:18', '/x/blog']);
  expect(await own('/x/blog')).toEqual(['base-1']);
  expect(await own('/y/blog')).toEqual([]);
  running().fail('permission denied');
  await expect(dbServers('/x')).rejects.toThrow('permission denied');
  vi.stubEnv('PATH', '/absent');
  await expect(dbServers('/x')).rejects.toThrow('Ni Docker ni Podman');
});

test('bases des réglages : listées même sans Docker, commande psql, lecture seule, terminal', async () => {
  running(['postgres_blog', 'postgres:18'], ['locale', 'postgres:18'], ['base', 'postgres:18']);
  const one = access({ locale: 'psql -h localhost' });
  // Celui du dossier garde la priorité ; à nom égal, le réglage l'emporte.
  expect(await database.dbServers(one, '/x/blog')).toEqual([{ name: 'postgres_blog', own: true }, { name: 'locale', own: false }, { name: 'base', own: false }]);
  expect((await database.dbServers(one, '/x/autre'))[0]).toEqual({ name: 'locale', own: true });
  expect((await database.dbServers(access({ a: 'psql', b: 'psql' }), '/x/autre')).some((s) => s.own)).toBe(false);

  const bin = tempDir('triskell-psql-');
  fakeProgram(bin, 'psql', `console.log(['arguments', ...process.argv.slice(2).map((a) => '"' + a + '"')].join('\\n'));`);
  vi.stubEnv('PATH', sealedPath(bin));
  expect(await database.dbServers({ ...one, engine: engine('absent-1') }, '/x')).toEqual([{ name: 'locale', own: true }]);
  const args = (await database.dbQuery(access({ 'Ma base': ['psql', '-h', 'un hôte'] }), 'Ma base', 'd', 'show x')).rows.map((r) => r[0]);
  expect(args.slice(0, 7)).toEqual(['-h', 'un hôte', '-X', '-w', '-q', '-d', "dbname='d'"]);
  expect(args.slice(-4)).toEqual(['-c', 'set default_transaction_read_only = on; set statement_timeout = 10000; set lock_timeout = 1500; set synchronize_seqscans = off', '-c', 'show x']);
  expect(database.dbShell(access({ a: 'psql -U moi' }), '/x', 'a', 'd').command).toMatch(/^exec psql -U moi -X -d /);
  expect(database.dbShell(access({ a: 'podman exec -i base psql -U moi' }), '/x', 'a', 'd').command).toMatch(/^exec podman exec -it base psql -U moi -X -d /);
  const refused = (value: unknown) => database.dbQuery(access({ a: value }), 'a', 'd', 'select 1');
  await expect(refused('psql postgresql://moi@hote/base')).rejects.toThrow('-h, -p et -U');
  await expect(refused('')).rejects.toThrow('« databases.a » est vide');
  await expect(refused(3)).rejects.toThrow('« databases.a » doit être une commande');
  await expect(refused('absent-1')).rejects.toThrow('« absent-1 », demandé par le réglage « databases.a »');
});

// Ce faux docker est un script sh, et un .cmd ne recevrait pas un SQL de plusieurs lignes.
test.skipIf(WINDOWS)('requêtes : noms protégés, lecture seule, limite, erreurs expliquées', async () => {
  // Dernier argument : le SQL.
  docker('for a; do last=$a; done; printf "sql\\n\\"%s\\"\\n\\001\\n" "$(printf %s "$last" | sed "s/\\"/\\"\\"/g")"');
  const sql = async (r: Promise<{ rows: (string | null)[][] }>) => (await r).rows[0][0];
  expect((await dbQuery('c', 'd', 'show x')).rows).toEqual([['show x'], [null]]);
  expect(await sql(dbRows('c', 'd', { schema: 's', name: 'a"; drop' }, 200, { column: 'B', desc: true }))).toBe('select * from "s"."a""; drop" order by "B" desc nulls last limit 201 offset 200');
  expect(await sql(dbQuery('c', 'd', '-- note\nselect 1 -- fin ; '))).toBe('select * from (\n-- note\nselect 1 -- fin\n) requete limit 1001');
  await expect(dbQuery('c', 'd', ' \\! ls')).rejects.toThrow('se tapent dans psql');
  await expect(dbQuery('-v', 'd', 'select 1')).rejects.toThrow('invalide');
  docker('case "$*" in *default_transaction_read_only=on*) echo "ERROR:  cannot execute DELETE in a read-only transaction" >&2; exit 1;; esac');
  await expect(dbQuery('c', 'd', 'delete from x')).rejects.toThrow('lecture seule');
  docker('yes "ligne assez longue pour depasser la limite"');
  await expect(dbQuery('c', 'd', 'select 1')).rejects.toThrow('trop volumineux');
  docker('for a; do echo "[$a]"; done');
  const out = execFileSync('/bin/sh', ['-c', database.dbShell(access(), '/x', 'c', "l'été").command], { encoding: 'utf8' });
  expect(out).toMatch(/^\[exec\]\n\[-it\]\n\[c\]\n\[sh\]\n\[-c\]\n/);
  expect(out).toMatch(/\n\[\]\n\[-d\]\n\[dbname='l\\'été'\]\n$/);
});
