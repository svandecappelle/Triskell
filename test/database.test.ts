/** Lecture de psql ; les requêtes elles-mêmes demandent un vrai PostgreSQL. */
import { execFileSync } from 'node:child_process';
import { chmodSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { dbQuery, dbRows, dbServers, dbShell } from '../src/main/database';
import { parseCsv } from '../src/shared/csv';
import { pretty } from '../src/shared/text';
import { tempDir } from './fixture';

afterEach(() => vi.unstubAllEnvs());
/** Faux docker : répond `out`, ou ses arguments en CSV. */
function docker(script: string): void {
  const dir = tempDir('triskell-docker-');
  writeFileSync(join(dir, 'docker'), `#!/bin/sh\n${script}\n`);
  chmodSync(join(dir, 'docker'), 0o755);
  vi.stubEnv('PATH', `${dir}${delimiter}${process.env.PATH}`);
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

test('conteneurs PostgreSQL : celui du dossier d’abord', async () => {
  docker("printf 'web\\tcaddy:2\\npostgres_autre\\tregistre/equipe/image:1\\npostgres_blog\\tregistre/equipe/postgres-18:master\\nbase\\tpostgis/postgis\\n'");
  expect(await dbServers('/x/blog')).toEqual([{ name: 'postgres_blog', own: true }, { name: 'base', own: false }, { name: 'postgres_autre', own: false }]);
  const own = async (root: string) => (await dbServers(root)).filter((s) => s.own).map((s) => s.name);
  docker("printf 'postgres_blog_12345\\tx/postgres\\t\\npg_blogueurs\\tx/postgres\\t\\n'");
  expect(await own('/x/blog')).toEqual(['postgres_blog_12345']);
  // Deux copies du même projet : rien n'est deviné.
  docker("printf 'postgres_blog_00000\\tx/postgres\\npostgres_blog_12345\\tx/postgres\\n'");
  expect(await own('/x/blog')).toEqual([]);
  // docker compose dit de quel dossier vient le conteneur.
  docker("printf 'blog-db-1\\tpostgres:18\\t/autre/blog\\nbase-1\\tpostgres:18\\t/x/blog\\n'");
  expect(await own('/x/blog')).toEqual(['base-1']);
  expect(await own('/y/blog')).toEqual([]);
  docker("echo 'permission denied' >&2; exit 1");
  await expect(dbServers('/x')).rejects.toThrow('permission denied');
  vi.stubEnv('PATH', '/absent');
  await expect(dbServers('/x')).rejects.toThrow('Docker est introuvable');
});

test('requêtes : noms protégés, lecture seule, limite, erreurs expliquées', async () => {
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
  const out = execFileSync('/bin/sh', ['-c', dbShell('/x', 'c', "l'été").command], { encoding: 'utf8' });
  expect(out).toMatch(/^\[exec\]\n\[-it\]\n\[c\]\n\[sh\]\n\[-c\]\n/);
  expect(out).toMatch(/\n\[\]\n\[-d\]\n\[dbname='l\\'été'\]\n$/);
});
