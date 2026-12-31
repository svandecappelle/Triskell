/** Bases PostgreSQL : celles des conteneurs, lues par leur propre psql (ni port publié, ni mot de passe à saisir), et celles des réglages. */
import { parseCsv } from '../shared/csv';
import type { DbOverview, DbResult, DbServer, DbTable, Task } from '../shared/types';
import { commandWords, docker, type Engine, inspect, namedAfter, programTask } from './docker';
import { exec } from './exec';
import { slash } from './paths';
import { tr } from '../shared/i18n';

const PAGE = 200;
const MAX_ROWS = 1000;
const MAX_OUTPUT = 20 << 20;
const NULL = '\x01';
/** Une table verrouillée par un test arrêté ne doit pas bloquer la vue, ni la vue bloquer longtemps un test. */
const SESSION = { default_transaction_read_only: 'on', statement_timeout: '10000', lock_timeout: '1500', synchronize_seqscans: 'off' };
const READ_ONLY = Object.entries(SESSION).map(([k, v]) => `-c ${k}=${v}`).join(' ');
/** Utilisateur et mot de passe restent dans le conteneur. Premier argument : options de session. */
const PSQL = 'export PGPASSWORD="$POSTGRES_PASSWORD" PGCLIENTENCODING=UTF8 PGCONNECT_TIMEOUT=5 PGOPTIONS="$1"; shift; exec psql -X -w -U "${POSTGRES_USER:-postgres}" "$@"';

const identifier = (name: string) => `"${name.replace(/"/g, '""')}"`;
/** Sous cette forme, psql ne prend pas le nom pour une adresse de connexion. */
const database = (name: string) => `dbname='${name.replace(/[\\']/g, '\\$&')}'`;

/** Où chercher les bases : le moteur de conteneurs, et les commandes psql du réglage « databases », par nom. */
export interface DbAccess {
  engine: Engine;
  commands: Record<string, unknown>;
}

/** Commande psql des réglages. Triskell y ajoute la base et ses options ; une adresse complète les contredirait. */
function configured({ commands }: DbAccess, server: string): string[] | undefined {
  if (!Object.hasOwn(commands, server)) return undefined;
  const argv = commandWords(commands[server], `databases.${server}`);
  if (!argv.length) throw new Error(tr`Réglages : « databases.${server} » est vide`);
  if (argv.some((a) => /^postgres(ql)?:\/\//.test(a))) throw new Error(tr`Réglages : dans « databases.${server} », remplacez l’adresse par les options -h, -p et -U de psql`);
  return argv;
}

/**
 * Bases des réglages, puis conteneurs PostgreSQL démarrés ; `own` : celui de ce dossier, lancé par son docker compose, ou dont le nom contient celui du dossier.
 * À défaut, la seule base des réglages. Dans le doute (plusieurs copies du même projet), aucun n'est désigné : l'utilisateur choisit.
 */
/** `roots` : dossiers ouverts. */
export async function dbServers(access: DbAccess, ...roots: string[]): Promise<DbServer[]> {
  const names = Object.keys(access.commands);
  // Sans Docker ni Podman, les bases des réglages restent lisibles.
  const running = await inspect(access.engine, true).catch((e) => {
    if (names.length) return [];
    throw e;
  });
  const all = running.filter(({ name, image }) => !names.includes(name) && /postgres|postgis|timescale|pgvector/i.test(`${image} ${name}`));
  const named = namedAfter(...roots);
  const composed = all.filter(({ dir }) => !!dir && roots.includes(slash(dir)));
  const own = composed.length ? composed : all.filter(({ name, dir }) => !dir && named(name));
  const chosen = own.length === 1 ? own[0].name : !own.length && names.length === 1 ? names[0] : undefined;
  return [...names, ...all.map(({ name }) => name)].map((name) => ({ name, own: name === chosen }))
    .sort((a, b) => Number(b.own) - Number(a.own) || Number(names.includes(b.name)) - Number(names.includes(a.name)) || a.name.localeCompare(b.name));
}

/** `FETCH_COUNT` : sinon psql garde tout le résultat en mémoire avant d'écrire. */
async function query(access: DbAccess, server: string, db: string, sql: string): Promise<{ columns: string[]; rows: (string | null)[][] }> {
  const command = configured(access, server);
  if (!command && !/^[a-z\d][\w.-]*$/i.test(server)) throw new Error(tr`Conteneur invalide : ${server}`);
  const stop = new AbortController();
  let size = 0;
  const watch = (text: string) => {
    if ((size += text.length) > MAX_OUTPUT) stop.abort();
  };
  const options = ['-q', '-d', database(db), '--csv', '-P', `null=${NULL}`, '-v', 'ON_ERROR_STOP=1', '-v', 'FETCH_COUNT=100'];
  // Une commande des réglages peut passer par « podman exec » ou « ssh », qui perdent l'environnement : la session est réglée en SQL.
  const r = command
    ? await exec(command[0], [...command.slice(1), '-X', '-w', ...options, '-c', Object.entries(SESSION).map(([k, v]) => `set ${k} = ${v}`).join('; '), '-c', sql], { signal: stop.signal, onStdout: watch, env: { PGCLIENTENCODING: 'UTF8', PGCONNECT_TIMEOUT: '5' } }).catch((e) => {
      if (e.code === 'ENOENT') throw new Error(tr`« ${command[0]} », demandé par le réglage « databases.${server} », est introuvable sur cette machine`);
      throw e;
    })
    : await docker(access.engine, ['exec', '-i', server, 'sh', '-c', PSQL, 'sh', READ_ONLY, ...options, '-c', sql], stop.signal, watch);
  if (stop.signal.aborted) throw new Error(tr`Résultat trop volumineux : ajoutez LIMIT, ou choisissez moins de colonnes`);
  if (r.code) throw new Error(explain(r.stderr));
  const [columns = [], ...rows] = parseCsv(r.stdout);
  return { columns, rows: rows.map((row) => row.map((v) => (v === NULL ? null : v))) };
}

function explain(error: string): string {
  const text = error.trim().replace(/^(psql: error: |ERROR: +)/, '');
  if (/lock timeout/.test(text)) return tr`Table verrouillée par une transaction en cours : elle sera lisible quand le test l’aura terminée.`;
  if (/read-only transaction/.test(text)) return tr`Cette vue est en lecture seule : pour modifier la base, ouvrez psql.\n${text}`;
  if (/statement timeout/.test(text)) return tr`Requête arrêtée après 10 secondes.`;
  if (/no password supplied/.test(text)) return tr`Mot de passe absent : mettez-le dans le fichier de psql, ~/.pgpass.\n${text}`;
  return text || tr`psql n’a pas répondu`;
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
export async function dbOverview(access: DbAccess, server: string, wanted?: string): Promise<DbOverview> {
  const list = await query(access, server, 'postgres', "select datname from pg_database where datallowconn and not datistemplate order by datname = 'postgres', datname");
  const databases = list.rows.map(([name]) => name!);
  const db = databases.find((d) => d === wanted) ?? databases[0];
  if (!db) return { databases, db: '', tables: [], pending: 0 };
  // Une table verrouillée empêche de compter, pas de lister.
  const { rows } = await query(access, server, db, tables(COUNT)).catch(() => query(access, server, db, tables('null')));
  return {
    databases,
    db,
    tables: rows.map(([schema, name, kind, count]): DbTable => ({ schema: schema!, name: name!, view: kind === 'v' || kind === 'm', rows: count === null ? null : Number(count) })),
    pending: Number(rows[0]?.[4] ?? 0),
  };
}

export async function dbRows(access: DbAccess, server: string, db: string, table: { schema: string; name: string }, offset: number, sort?: { column: string; desc: boolean }): Promise<DbResult> {
  const order = sort ? ` order by ${identifier(sort.column)}${sort.desc ? ' desc' : ''} nulls last` : '';
  const { columns, rows } = await query(access, server, db, `select * from ${identifier(table.schema)}.${identifier(table.name)}${order} limit ${PAGE + 1} offset ${Math.max(0, Math.trunc(offset))}`);
  return { columns, rows: rows.slice(0, PAGE), more: rows.length > PAGE };
}

/** Requête saisie : seules les premières lignes sont affichées. */
export async function dbQuery(access: DbAccess, server: string, db: string, sql: string): Promise<DbResult> {
  // psql lirait une commande à lui, comme « \! ».
  if (sql.trimStart().startsWith('\\')) throw new Error(tr`Les commandes de psql, comme \\d, se tapent dans psql`);
  const text = sql.replace(/[\s;]+$/, '');
  // Limitée par PostgreSQL lui-même. Un commentaire final ne doit pas cacher la parenthèse.
  const limited = /^(\s|--.*\n|\/\*[\s\S]*?\*\/)*(select|with|values|table)\b/i.test(text) ? `select * from (\n${text}\n) requete limit ${MAX_ROWS + 1}` : text;
  const { columns, rows } = await query(access, server, db, limited);
  return { columns, rows: rows.slice(0, MAX_ROWS), more: rows.length > MAX_ROWS };
}

/** psql dans un terminal, sans la lecture seule. */
export function dbShell(access: DbAccess, root: string, server: string, db: string): Task {
  const command = configured(access, server);
  // Dans un conteneur, un terminal demande « -t ».
  const argv = command
    ? [...command.map((a, i) => (a === '-i' && command[i - 1] === 'exec' ? '-it' : a)), '-X', '-d', database(db)]
    : [...access.engine.argv, 'exec', '-it', server, 'sh', '-c', PSQL, 'sh', '', '-d', database(db)];
  return programTask({ name: `psql ${db}`, cwd: root, container: true }, argv);
}
