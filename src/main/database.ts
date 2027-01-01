/** Bases PostgreSQL : celles des conteneurs, lues par leur propre psql (ni port publié, ni mot de passe à saisir), et celles des réglages. */
import { parseCsv } from '../shared/csv';
import type { DbFilter, DbOverview, DbResult, DbSchema, DbServer, DbSort, DbSource, DbStructure, DbTable, DbTableName, Task } from '../shared/types';
import { commandWords, docker, type Engine, inspect, namedAfter, programTask } from './docker';
import { exec } from './exec';
import { slash } from './paths';
import { tr } from '../shared/i18n';

const PAGE = 200;
const MAX_ROWS = 1000;
const MAX_EXPORT = 100_000;
const MAX_COLUMNS = 20_000;
const MAX_OUTPUT = 20 << 20;
const NULL = '\x01';
/** Une table verrouillée par un test arrêté ne doit pas bloquer la vue, ni la vue bloquer longtemps un test. */
const SESSION = { default_transaction_read_only: 'on', statement_timeout: '10000', lock_timeout: '1500', synchronize_seqscans: 'off' };
const READ_ONLY = Object.entries(SESSION).map(([k, v]) => `-c ${k}=${v}`).join(' ');
/** Utilisateur et mot de passe restent dans le conteneur. Premier argument : options de session. */
const PSQL = 'export PGPASSWORD="$POSTGRES_PASSWORD" PGCLIENTENCODING=UTF8 PGCONNECT_TIMEOUT=5 PGOPTIONS="$1"; shift; exec psql -X -w -U "${POSTGRES_USER:-postgres}" "$@"';

const identifier = (name: string) => `"${name.replace(/"/g, '""')}"`;
const literal = (value: string) => (value.includes('\\') ? `E'${value.replace(/\\/g, '\\\\').replace(/'/g, "''")}'` : `'${value.replace(/'/g, "''")}'`);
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
  if (r.code) throw Object.assign(new Error(explain(r.stderr)), { waited: /(lock|statement) timeout/.test(r.stderr) });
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

/** `text` : compare ce que psql affiche, pour un type sans égalité, comme json. */
const condition = ({ column, value, not }: DbFilter, text: boolean) => {
  const name = identifier(column);
  if (value === null) return `${name} is ${not ? 'not ' : ''}null`;
  return `${text ? `format('%s', ${name})` : name} ${not ? 'is distinct from' : '='} ${literal(value)}`;
};
function tableQuery({ schema, name }: DbTableName, sort: DbSort | undefined, filters: DbFilter[], text: boolean): string {
  const where = filters.length ? ` where ${filters.map((f) => condition(f, text)).join(' and ')}` : '';
  const order = sort ? ` order by ${identifier(sort.column)}${sort.desc ? ' desc' : ''} nulls last` : '';
  return `select * from ${identifier(schema)}.${identifier(name)}${where}${order}`;
}
/** Essaie l'égalité du type, qui profite des index, puis celle du texte. */
async function filtered<T>(filters: DbFilter[], run: (text: boolean) => Promise<T>): Promise<T> {
  try {
    return await run(false);
  } catch (e) {
    if (!filters.some((f) => f.value !== null) || (e as { waited?: boolean }).waited) throw e;
    return run(true);
  }
}

export async function dbRows(access: DbAccess, server: string, db: string, table: DbTableName, offset: number, sort?: DbSort, filters: DbFilter[] = []): Promise<DbResult> {
  const page = ` limit ${PAGE + 1} offset ${Math.max(0, Math.trunc(offset))}`;
  const { columns, rows } = await filtered(filters, (text) => query(access, server, db, tableQuery(table, sort, filters, text) + page));
  return { columns, rows: rows.slice(0, PAGE), more: rows.length > PAGE };
}

const names = (numbers: string, table: string) =>
  `(select json_agg(a.attname order by k.n) from unnest(${numbers}) with ordinality k(num, n) join pg_attribute a on a.attrelid = ${table} and a.attnum = k.num)`;
/** `to_jsonb(a)` : « attidentity » n'existe pas avant PostgreSQL 10. */
const STRUCTURE = `select json_build_object(
  'columns', (select json_agg(json_build_object('name', a.attname, 'type', format_type(a.atttypid, a.atttypmod), 'required', a.attnotnull,
      'default', case when to_jsonb(a)->>'attidentity' in ('a', 'd') then 'identity' else pg_get_expr(d.adbin, d.adrelid) end, 'comment', col_description(t.oid, a.attnum)) order by a.attnum)
    from pg_attribute a left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum where a.attrelid = t.oid and a.attnum > 0 and not a.attisdropped),
  'constraints', (select json_agg(json_build_object('name', o.conname, 'kind', o.contype, 'text', pg_get_constraintdef(o.oid),
      'columns', ${names('o.conkey', 'o.conrelid')},
      'target', case when o.contype = 'f' then (select json_build_object('schema', n.nspname, 'name', f.relname, 'columns', ${names('o.confkey', 'o.confrelid')})
        from pg_class f join pg_namespace n on n.oid = f.relnamespace where f.oid = o.confrelid) end) order by o.contype <> 'p', o.contype, o.conname)
    from pg_constraint o where o.conrelid = t.oid and o.contype in ('p', 'u', 'f', 'c', 'x')),
  'indexes', (select json_agg(json_build_object('name', i.relname, 'text', pg_get_indexdef(x.indexrelid)) order by i.relname)
    from pg_index x join pg_class i on i.oid = x.indexrelid where x.indrelid = t.oid))
from pg_class t join pg_namespace s on s.oid = t.relnamespace`;

export async function dbStructure(access: DbAccess, server: string, db: string, { schema, name }: DbTableName): Promise<DbStructure> {
  const { rows } = await query(access, server, db, `${STRUCTURE} where s.nspname = ${literal(schema)} and t.relname = ${literal(name)}`);
  if (!rows[0]?.[0]) throw new Error(tr`La table « ${name} » n’existe plus`);
  const { columns, constraints, indexes } = JSON.parse(rows[0][0]);
  return { columns: columns ?? [], constraints: constraints ?? [], indexes: indexes ?? [] };
}

export async function dbSchema(access: DbAccess, server: string, db: string): Promise<DbSchema> {
  const { rows } = await query(access, server, db, `select n.nspname, c.relname, a.attname, format_type(a.atttypid, a.atttypmod)
from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace
where c.relkind in ('r', 'p', 'v', 'm', 'f') and not c.relispartition and a.attnum > 0 and not a.attisdropped
  and n.nspname not in ('pg_catalog', 'information_schema') and n.nspname not like 'pg\\_t%'
order by 1, 2, a.attnum limit ${MAX_COLUMNS}`);
  return [...Map.groupBy(rows, ([schema, name]) => JSON.stringify([schema, name])).values()]
    .map((list) => ({ schema: list[0][0]!, name: list[0][1]!, columns: list.map((r) => ({ name: r[2]!, type: r[3]! })) }));
}

const SELECT = /^(\s|--.*\n|\/\*[\s\S]*?\*\/)*(select|with|values|table)\b/i;
function checked(sql: string): string {
  // psql lirait une commande à lui, comme « \! ».
  if (sql.trimStart().startsWith('\\')) throw new Error(tr`Les commandes de psql, comme \\d, se tapent dans psql`);
  return sql.replace(/[\s;]+$/, '');
}
/** Limitée par PostgreSQL lui-même. Un commentaire final ne doit pas cacher la parenthèse. */
const limited = (text: string, max: number, what = '*') => `select ${what} from (\n${text}\n) requete limit ${max + 1}`;
/** Numéro de ligne d'une erreur, dans la requête saisie : une ligne la précède, et psql, avant la version 17, en ajoute une autre. */
const realLine = (sql: string) => (e: unknown): never => {
  const lines = sql.split('\n');
  if (e instanceof Error) {
    e.message = e.message.replace(/^LINE (\d+): (.*)/m, (_, n, shown: string) => {
      const part = shown.replace(/^\.\.\.|\.\.\.$/g, '').trimEnd();
      const at = [n - 1, n - 2].find((l) => lines[l - 1]?.includes(part)) ?? Math.max(1, n - 1);
      return `LINE ${at}: ${shown}`;
    });
  }
  throw e;
};

/** Requête saisie : seules les premières lignes sont affichées. */
export async function dbQuery(access: DbAccess, server: string, db: string, sql: string, max = MAX_ROWS): Promise<DbResult> {
  const text = checked(sql);
  const wrapped = SELECT.test(text);
  const { columns, rows } = await query(access, server, db, wrapped ? limited(text, max) : text).catch(wrapped ? realLine(text) : (e) => Promise.reject(e));
  return { columns, rows: rows.slice(0, max), more: rows.length > max };
}

/** Toutes les lignes, ou presque. `json` : une ligne de JSON par ligne, écrite par PostgreSQL, qui connaît les types ; absent si la requête ne s'y prête pas. */
export async function dbExport(access: DbAccess, server: string, db: string, source: DbSource, json: boolean): Promise<DbResult & { json?: string[] }> {
  const run = async (sql: string) => {
    if (!json || !SELECT.test(sql)) return dbQuery(access, server, db, sql, MAX_EXPORT);
    const { rows } = await query(access, server, db, limited(sql, MAX_EXPORT, 'row_to_json(requete)')).catch(realLine(sql));
    return { columns: [], rows: [], json: rows.slice(0, MAX_EXPORT).map(([row]) => row!), more: rows.length > MAX_EXPORT };
  };
  if ('sql' in source) return run(checked(source.sql));
  const { table, sort, filters = [] } = source;
  return filtered(filters, (text) => run(tableQuery(table, sort, filters, text)));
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
