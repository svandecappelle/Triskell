/** Bases PostgreSQL des conteneurs Docker, lues par le psql du conteneur : ni port publié, ni mot de passe à saisir. */
import { basename } from 'node:path';
import { parseCsv } from '../shared/csv';
import { quote } from '../shared/text';
import type { DbOverview, DbResult, DbServer, DbTable, Task } from '../shared/types';
import { exec, type ExecResult } from './exec';

const PAGE = 200;
const MAX_ROWS = 1000;
const MAX_OUTPUT = 20 << 20;
const NULL = '\x01';
/** Une table verrouillée par un test arrêté ne doit pas bloquer la vue, ni la vue bloquer longtemps un test. */
const READ_ONLY = '-c default_transaction_read_only=on -c statement_timeout=10000 -c lock_timeout=1500 -c synchronize_seqscans=off';
/** Utilisateur et mot de passe restent dans le conteneur. Premier argument : options de session. */
const PSQL = 'export PGPASSWORD="$POSTGRES_PASSWORD" PGCLIENTENCODING=UTF8 PGCONNECT_TIMEOUT=5 PGOPTIONS="$1"; shift; exec psql -X -w -U "${POSTGRES_USER:-postgres}" "$@"';

const identifier = (name: string) => `"${name.replace(/"/g, '""')}"`;
/** Sous cette forme, psql ne prend pas le nom pour une adresse de connexion. */
const database = (name: string) => `dbname='${name.replace(/[\\']/g, '\\$&')}'`;

async function docker(args: string[], signal?: AbortSignal, onStdout?: (text: string) => void): Promise<ExecResult> {
  try {
    return await exec('docker', args, { signal, onStdout });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') throw new Error('Docker est introuvable sur cette machine');
    throw e;
  }
}

/**
 * Conteneurs PostgreSQL démarrés ; `own` : celui de ce dossier, lancé par son docker compose, ou dont le nom contient celui du dossier.
 * Dans le doute (plusieurs copies du même projet), aucun n'est désigné : l'utilisateur choisit.
 */
export async function dbServers(root: string): Promise<DbServer[]> {
  const r = await docker(['ps', '--format', '{{.Names}}\t{{.Image}}\t{{.Label "com.docker.compose.project.working_dir"}}']);
  if (r.code) throw new Error(r.stderr.trim() || 'Docker ne répond pas');
  const all = r.stdout.split('\n').map((l) => l.split('\t')).filter(([name, image]) => image && /postgres|postgis|timescale|pgvector/i.test(`${image} ${name}`));
  const words = (text: string) => `-${text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-')}-`;
  const folder = words(basename(root));
  const composed = all.filter(([, , dir]) => dir === root);
  const own = composed.length ? composed : all.filter(([name, , dir]) => !dir && words(name).includes(folder));
  return all.map(([name]) => ({ name, own: own.length === 1 && own[0][0] === name }))
    .sort((a, b) => Number(b.own) - Number(a.own) || a.name.localeCompare(b.name));
}

/** `FETCH_COUNT` : sinon psql garde tout le résultat en mémoire avant d'écrire. */
async function query(server: string, db: string, sql: string): Promise<{ columns: string[]; rows: (string | null)[][] }> {
  if (!/^[a-z\d][\w.-]*$/i.test(server)) throw new Error(`Conteneur invalide : ${server}`);
  const stop = new AbortController();
  let size = 0;
  const r = await docker(['exec', '-i', server, 'sh', '-c', PSQL, 'sh', READ_ONLY, '-q', '-d', database(db), '--csv', '-P', `null=${NULL}`, '-v', 'ON_ERROR_STOP=1', '-v', 'FETCH_COUNT=100', '-c', sql], stop.signal, (text) => {
    if ((size += text.length) > MAX_OUTPUT) stop.abort();
  });
  if (stop.signal.aborted) throw new Error('Résultat trop volumineux : ajoutez LIMIT, ou choisissez moins de colonnes');
  if (r.code) throw new Error(explain(r.stderr));
  const [columns = [], ...rows] = parseCsv(r.stdout);
  return { columns, rows: rows.map((row) => row.map((v) => (v === NULL ? null : v))) };
}

function explain(error: string): string {
  const text = error.trim().replace(/^(psql: error: |ERROR: +)/, '');
  if (/lock timeout/.test(text)) return 'Table verrouillée par une transaction en cours : elle sera lisible quand le test l’aura terminée.';
  if (/read-only transaction/.test(text)) return `Cette vue est en lecture seule : pour modifier la base, ouvrez psql.\n${text}`;
  if (/statement timeout/.test(text)) return 'Requête arrêtée après 10 secondes.';
  return text || 'psql n’a pas répondu';
}

const tables = (rows: string) => `select n.nspname, c.relname, c.relkind, ${rows},
  (select count(*) from pg_stat_activity where datname = current_database() and backend_xid is not null and pid <> pg_backend_pid())
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where c.relkind in ('r', 'p', 'v', 'm', 'f') and not c.relispartition and n.nspname not in ('pg_catalog', 'information_schema') and n.nspname not like 'pg\\_t%'
order by n.nspname <> 'public', 1, 2`;
/** Compte exact jusqu'à 10 000 : les statistiques de PostgreSQL ont du retard sur un test en cours. */
const COUNT = `case when c.relkind in ('r', 'p', 'm') and c.relispopulated then
  (xpath('/row/n/text()', query_to_xml(format('select count(*) as n from (select 1 from %I.%I limit 10001) x', n.nspname, c.relname), false, true, '')))[1]::text end`;

/** Bases du conteneur, et tables de l'une d'elles : `wanted`, ou la première qui n'est pas celle de service. */
export async function dbOverview(server: string, wanted?: string): Promise<DbOverview> {
  const list = await query(server, 'postgres', "select datname from pg_database where datallowconn and not datistemplate order by datname = 'postgres', datname");
  const databases = list.rows.map(([name]) => name!);
  const db = databases.find((d) => d === wanted) ?? databases[0];
  if (!db) return { databases, db: '', tables: [], pending: 0 };
  // Une table verrouillée empêche de compter, pas de lister.
  const { rows } = await query(server, db, tables(COUNT)).catch(() => query(server, db, tables('null')));
  return {
    databases,
    db,
    tables: rows.map(([schema, name, kind, count]): DbTable => ({ schema: schema!, name: name!, view: kind === 'v' || kind === 'm', rows: count === null ? null : Number(count) })),
    pending: Number(rows[0]?.[4] ?? 0),
  };
}

export async function dbRows(server: string, db: string, table: { schema: string; name: string }, offset: number, sort?: { column: string; desc: boolean }): Promise<DbResult> {
  const order = sort ? ` order by ${identifier(sort.column)}${sort.desc ? ' desc' : ''} nulls last` : '';
  const { columns, rows } = await query(server, db, `select * from ${identifier(table.schema)}.${identifier(table.name)}${order} limit ${PAGE + 1} offset ${Math.max(0, Math.trunc(offset))}`);
  return { columns, rows: rows.slice(0, PAGE), more: rows.length > PAGE };
}

/** Requête saisie : seules les premières lignes sont affichées. */
export async function dbQuery(server: string, db: string, sql: string): Promise<DbResult> {
  // psql lirait une commande à lui, comme « \! ».
  if (sql.trimStart().startsWith('\\')) throw new Error('Les commandes de psql, comme \\d, se tapent dans psql');
  const text = sql.replace(/[\s;]+$/, '');
  // Limitée par PostgreSQL lui-même. Un commentaire final ne doit pas cacher la parenthèse.
  const limited = /^(\s|--.*\n|\/\*[\s\S]*?\*\/)*(select|with|values|table)\b/i.test(text) ? `select * from (\n${text}\n) requete limit ${MAX_ROWS + 1}` : text;
  const { columns, rows } = await query(server, db, limited);
  return { columns, rows: rows.slice(0, MAX_ROWS), more: rows.length > MAX_ROWS };
}

/** psql dans un terminal, sans la lecture seule. */
export function dbShell(root: string, server: string, db: string): Task {
  return { name: `psql ${db}`, command: ['exec docker', 'exec', '-it', quote(server), 'sh', '-c', quote(PSQL), 'sh', "''", '-d', quote(database(db))].join(' '), cwd: root, source: 'settings' };
}
