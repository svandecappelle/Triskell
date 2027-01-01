/** Onglet SQL : tables, contenu et structure d'une base PostgreSQL lancée dans Docker, suivis pendant les tests. */
import { rowDiff } from '../shared/row-diff';
import { pretty } from '../shared/text';
import type { DbConstraint, DbFilter, DbOverview, DbResult, DbSchema, DbServer, DbSort, DbSource, DbStructure, DbTable, DbTableName } from '../shared/types';
import { api, workspace } from './context';
import { completeSql, SqlInput } from './sql-input';
import { attempt, cleanError, contextMenu, h, icon, iconButton, pick, toast } from './ui';
import { tr } from '../shared/i18n';

const PERIOD = 2000;
const MAX_CELL = 200;
/** Une commande a une taille limitée, surtout sous Windows. */
const MAX_FILTER = 4000;
/** Base présente dès le démarrage, avant que les tests aient créé la leur. */
const SERVICE = 'postgres';
/** Au-delà, les lignes ne sont plus comptées une à une. */
const COUNTED = 10_000;
/** Les colonnes proposées en tapant sont relues après ce délai. */
const SCHEMA_AGE = 10_000;
const PAGE = 200;

/** Ce que montre la vue d'une table. */
interface Place {
  table: DbTable;
  offset: number;
  sort?: DbSort;
  filters: DbFilter[];
}
const nameOf = ({ schema, name }: DbTableName) => JSON.stringify([schema, name]);
const csvCell = (v: string | null) => (v === null ? '' : v === '' || /[",\r\n]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v);
/** Comme PostgreSQL : rien pour NULL, des guillemets pour un texte vide. */
const toCsv = ({ columns, rows }: DbResult) => [columns, ...rows].map((r) => `${r.map(csvCell).join(',')}\n`).join('');

export class DatabaseView {
  readonly element: HTMLElement;
  /** Ouvre psql dans un terminal. */
  onShell: (server: string, db: string) => Promise<unknown> = async () => {};
  private readonly servers = h('select', { ariaLabel: tr`Conteneur`, onchange: () => this.chooseServer(this.servers.value) });
  private readonly databases = h('select', { ariaLabel: tr`Base`, onchange: () => ((this.db = this.databases.value), (this.serviceDb = this.db === SERVICE), this.leaveTable(), void this.refresh()) });
  private readonly auto = h('input', { type: 'checkbox', checked: true });
  private readonly note = h('p', { class: 'hint db-note', role: 'status', hidden: true });
  private readonly tables = h('div', { class: 'db-tables tree' });
  /** Ouvre un texte dans un nouvel onglet de l'éditeur. */
  onOpenText: (text: string, language: string) => void = () => {};
  private readonly sql = new SqlInput(() => `${this.key}:requetes`);
  private readonly bar = h('div', { class: 'db-bar' });
  private readonly grid = h('div', { class: 'db-grid' });
  private readonly detail = h('div', { class: 'db-detail', hidden: true });
  private server = '';
  private db = '';
  /** La base de service a été choisie exprès. */
  private serviceDb = false;
  private place?: Place;
  /** D'où l'on vient, après avoir suivi une clé étrangère. */
  private trail: Place[] = [];
  private mode: 'rows' | 'structure' = 'rows';
  private structures = new Map<string, DbStructure>();
  private overview?: DbOverview;
  /** Nombre de lignes de chaque table au dernier repère. */
  private counts?: Map<string, number | null>;
  /** Lignes au dernier repère, ou à la première lecture, par vue d'une table. */
  private bases = new Map<string, DbResult>();
  private shown?: { result: DbResult; summary?: string; sql?: string };
  private schema?: { at: string; since: number; list: Promise<DbSchema> };
  private busy?: Promise<void>;
  private again = false;
  /** Change avec le dossier, le conteneur, la base ou la table : une réponse en retard est ignorée. */
  private turn = 0;
  private drawn = { tables: '', grid: '' };

  constructor() {
    this.sql.onRun = () => void this.run();
    completeSql(async (model) => (this.sql.owns(model) || workspace.trusted ? this.columns() : []));
    this.element = h('div', { class: 'panel-body database' },
      h('div', { class: 'db-tools' },
        this.servers, this.databases,
        h('label', { title: tr`Relire les tables toutes les 2 secondes` }, this.auto, tr`Suivre`),
        iconButton('refresh', tr`Actualiser`, () => void this.refresh()),
        iconButton('terminal', tr`Ouvrir psql dans un terminal (écriture possible)`, () => void attempt(async () => {
          if (this.db) await this.onShell(this.server, this.db);
        })),
        this.sql.element, iconButton('history', tr`Requêtes déjà lancées`, () => void this.choosePast()), h('button', { onclick: () => void this.run() }, tr`Lancer`)),
      this.note,
      h('div', { class: 'db-main' }, this.tables, h('div', { class: 'db-content' }, this.bar, this.grid), this.detail));
    setInterval(() => {
      if (this.auto.checked && this.element.offsetParent && !document.hidden && !this.busy) void this.refresh();
    }, PERIOD);
    this.reset();
  }

  /** Autre dossier : rien de l'ancien ne reste affiché. */
  reset(): void {
    this.server = this.db = '';
    this.serviceDb = false;
    this.servers.replaceChildren();
    this.databases.replaceChildren();
    this.tables.replaceChildren();
    this.forget();
    this.leaveTable();
    this.say('');
  }

  /** Les tests vont écrire : ce qui est affiché sert de point de départ. */
  mark(): void {
    const { overview, shown, place } = this;
    const seen = !!this.element.offsetParent;
    this.counts = seen && overview ? countsOf(overview) : undefined;
    this.bases = new Map(seen && place && shown && !shown.summary ? [[this.where(place), shown.result]] : []);
    this.redraw();
  }

  setFontSize(size: number): void {
    this.sql.setFontSize(size);
  }

  private where = (p: Place) => JSON.stringify([this.server, this.db, p.table.schema, p.table.name, p.offset, p.sort, p.filters]);

  private redraw(): void {
    this.drawn = { tables: '', grid: '' };
    if (this.overview) this.showTables(this.overview.tables);
    if (this.shown) this.showResult(this.shown.result, this.shown.summary, this.shown.sql);
  }

  private get key(): string {
    return `db:${workspace.remote ?? ''}:${workspace.root}`;
  }

  private leaveTable(): void {
    this.turn++;
    this.place = undefined;
    this.trail = [];
    this.mode = 'rows';
    this.showResult();
  }

  /** Autre base : rien de ce qu'on sait de l'ancienne ne vaut. */
  private forget(): void {
    this.structures.clear();
    this.bases.clear();
    this.overview = this.counts = this.schema = undefined;
    this.drawn.tables = '';
  }

  private chooseServer(name: string): void {
    if (name) localStorage.setItem(this.key, name);
    this.server = name;
    this.db = '';
    this.serviceDb = false;
    this.forget();
    this.tables.replaceChildren();
    this.databases.replaceChildren();
    this.leaveTable();
    void this.refresh();
  }

  private say(text: string, error = false): void {
    this.note.textContent = text;
    this.note.classList.toggle('error-text', error);
    this.note.hidden = !text;
  }

  async refresh(): Promise<void> {
    this.sql.ensure();
    if (!workspace.trusted) return this.say(tr`Dossier non approuvé : la base n’est pas lue.`);
    if (this.busy) this.again = true;
    else {
      this.busy = (async () => {
        do {
          this.again = false;
          await this.update();
        } while (this.again);
      })().finally(() => (this.busy = undefined));
    }
    await this.busy;
  }

  private async update(): Promise<void> {
    const turn = this.turn;
    try {
      const servers = await api.dbServers();
      if (turn !== this.turn) return void (this.again = true);
      this.selectServer(servers);
      if (!this.server) {
        this.say(servers.length
          ? tr`Choisissez un conteneur PostgreSQL. Un conteneur au nom de ce dossier sera choisi tout seul dès qu’il démarrera.`
          : tr`Aucun conteneur PostgreSQL démarré ${workspace.remote ? tr`sur ${workspace.remote}` : tr`sur ce poste`}. Celui des tests apparaîtra ici dès qu’ils l’auront lancé.`);
        return;
      }
      const { place, mode, server, db } = this;
      const known = place && this.structures.get(nameOf(place.table));
      const [overview, rows, structure] = await Promise.all([
        api.dbOverview(server, db && (db !== SERVICE || this.serviceDb) ? db : undefined),
        place && db && mode === 'rows' ? api.dbRows(server, db, { schema: place.table.schema, name: place.table.name }, place.offset, place.sort, place.filters) : undefined,
        // Sans elle, le contenu reste lisible : seuls les liens et les lignes changées manquent.
        place && db && (mode === 'structure' || !known) ? api.dbStructure(server, db, { schema: place.table.schema, name: place.table.name }).catch((e) => {
          if (mode === 'structure') throw e;
        }) : undefined,
      ]);
      if (turn !== this.turn) return void (this.again = true);
      const moved = overview.db !== this.db;
      if (moved) this.forget();
      if (moved && this.place) this.leaveTable();
      if (place && structure && !moved) this.structures.set(nameOf(place.table), structure);
      this.showOverview(overview);
      if (moved || !place) return;
      if (rows) this.showResult(rows);
      else if (structure) this.showStructure(structure);
    } catch (e) {
      // Pas de message volant : la vue se relit toute seule.
      if (turn === this.turn) this.say(cleanError(e), true);
      else this.again = true;
    }
  }

  /** Le conteneur déjà choisi, sinon celui du projet ; jamais celui d'un autre projet sans le demander. */
  private selectServer(servers: DbServer[]): void {
    const wanted = this.server || localStorage.getItem(this.key);
    const server = (servers.find((s) => s.name === wanted) ?? servers.find((s) => s.own))?.name ?? '';
    if (server !== this.server) {
      this.db = '';
      this.serviceDb = false;
      this.tables.replaceChildren();
      this.databases.replaceChildren();
      this.forget();
      this.leaveTable();
    }
    this.server = server;
    options(this.servers, [...(server ? [] : ['']), ...servers.map((s) => s.name)], server, tr`Conteneur…`);
  }

  private showOverview(overview: DbOverview): void {
    const { databases, db, tables, pending } = overview;
    this.db = db;
    this.overview = overview;
    this.counts ??= countsOf(overview);
    options(this.databases, databases, db);
    this.say(pending
      ? tr`${pending > 1 ? tr`${pending} transactions en cours : leurs` : tr`Une transaction en cours : ses`} modifications ne seront visibles ici qu’après son COMMIT.`
      : tables.length ? '' : tr`Aucune table dans « ${db} ».`);
    this.showTables(tables);
  }

  private showTables(tables: DbTable[]): void {
    const at = this.place?.table;
    const drawn = JSON.stringify([tables, at?.schema, at?.name, [...(this.counts ?? [])]]);
    if (drawn === this.drawn.tables) return;
    this.drawn.tables = drawn;
    const several = new Set(tables.map((t) => t.schema)).size > 1;
    this.tables.replaceChildren(...tables.map((t) => {
      const open = () => this.open({ table: t, offset: 0, filters: [] });
      const was = this.counts?.has(nameOf(t)) ? this.counts.get(nameOf(t))! : 0;
      const more = t.rows !== null && was !== null && t.rows <= COUNTED && was <= COUNTED ? t.rows - was : 0;
      return h('div', { class: `row${this.isOpen(t) ? ' selected' : ''}`, tabIndex: 0, title: `${t.schema}.${t.name}`, onclick: open, onkeydown: (e: KeyboardEvent) => e.key === 'Enter' && open() },
        icon(t.view ? 'eye' : 'table'), h('span', {}, several && t.schema !== 'public' ? `${t.schema}.${t.name}` : t.name),
        !!more && h('small', { class: `db-delta ${more > 0 ? 'more' : 'less'}`, title: tr`Lignes de plus ou de moins depuis le repère` }, more > 0 ? `+${more}` : `−${-more}`),
        h('small', {}, t.rows === null ? '' : t.rows > COUNTED ? '10 000+' : String(t.rows)));
    }));
  }

  private isOpen = (t: DbTableName) => !!this.place && nameOf(t) === nameOf(this.place.table);

  private open(place: Place, mode = this.mode, trail: Place[] = []): void {
    this.turn++;
    if (!this.isOpen(place.table) || mode !== this.mode) this.showResult();
    this.place = place;
    this.mode = mode;
    this.trail = trail;
    this.grid.scrollTop = 0;
    void this.refresh();
  }

  /** Même table, vue autrement : depuis le début. */
  private change(change: Partial<Place>): void {
    if (this.place) this.open({ ...this.place, offset: 0, ...change }, 'rows', this.trail);
  }

  private filter(filter: DbFilter): void {
    const same = JSON.stringify(filter);
    if (this.place) this.change({ filters: [...this.place.filters.filter((f) => JSON.stringify(f) !== same), filter] });
  }

  /** Table liée, avec les colonnes et les valeurs qui désignent la ligne. */
  private linked(constraint: DbConstraint, result: DbResult, row: (string | null)[]): (() => void) | undefined {
    const { target, columns } = constraint;
    const { place } = this;
    if (!target || !columns || !place) return undefined;
    const filters = target.columns.map((column, i) => ({ column, value: row[result.columns.indexOf(columns[i])] ?? null }));
    if (filters.some((f) => f.value === null)) return undefined;
    const table = this.overview?.tables.find((t) => nameOf(t) === nameOf(target)) ?? { schema: target.schema, name: target.name, view: false, rows: null };
    return () => this.open({ table, offset: 0, filters }, 'rows', [...this.trail, place]);
  }

  private async columns(): Promise<DbSchema> {
    if (!this.server || !this.db || !workspace.trusted) return [];
    const at = JSON.stringify([this.server, this.db]);
    const old = this.schema?.at === at ? this.schema : undefined;
    if (!old || Date.now() - old.since > SCHEMA_AGE) {
      const list = api.dbSchema(this.server, this.db).catch(() => (old ? old.list : []));
      this.schema = { at, since: Date.now(), list };
      // Le temps de relire, l'ancienne liste vaut mieux qu'une attente.
      if (old) return old.list;
    }
    return this.schema!.list;
  }

  private async choosePast(): Promise<void> {
    const past = this.sql.history;
    if (!past.length) return toast(tr`Aucune requête lancée pour l’instant`);
    const chosen = await pick(tr`Requête déjà lancée`, past.map((sql) => ({ label: sql.replace(/\s+/g, ' ').slice(0, 300), value: sql })));
    if (chosen === null) return;
    this.sql.value = chosen;
    this.sql.focus();
  }

  /** Requête d'un fichier .sql : la saisie en cours n'est pas touchée. */
  async runText(sql: string): Promise<void> {
    if (!this.db) await this.refresh();
    // Le refus est déjà écrit dans la vue.
    if (workspace.trusted) await this.run(sql);
  }

  private async run(sql = this.sql.value.trim()): Promise<void> {
    if (!sql) return this.sql.focus();
    if (!this.db) return this.say(tr`Choisissez d’abord une base.`);
    this.sql.remember(sql);
    this.leaveTable();
    const { turn } = this;
    this.bar.replaceChildren(h('span', {}, tr`Requête en cours…`));
    const since = Date.now();
    try {
      const result = await api.dbQuery(this.server, this.db, sql);
      if (turn === this.turn) this.showResult(result, tr`${result.rows.length}${result.more ? tr` premières lignes` : result.rows.length > 1 ? tr` lignes` : tr` ligne`} en ${Date.now() - since} ms`, sql);
    } catch (e) {
      if (turn !== this.turn) return;
      this.bar.replaceChildren();
      this.grid.replaceChildren(h('p', { class: 'hint error-text db-error' }, cleanError(e)));
    }
  }

  /** Contenu ou structure, chemin de retour, filtres. */
  private tableBar({ table, filters }: Place): HTMLElement[] {
    const { mode, trail } = this;
    const tab = (to: typeof mode, label: string) => h('button', { class: to === mode ? 'active' : '', ariaPressed: String(to === mode), onclick: () => this.place && to !== this.mode && this.open(this.place, to, this.trail) }, label);
    const back = trail.at(-1);
    return [
      ...(back ? [iconButton('arrow-left', tr`Revenir à « ${back.table.name} »`, () => this.open(back, 'rows', trail.slice(0, -1)))] : []),
      h('strong', {}, table.name),
      h('span', { class: 'db-modes' }, tab('rows', tr`Contenu`), tab('structure', tr`Structure`)),
      ...(mode === 'rows' ? filters.map((f) => h('button', { class: 'db-filter', title: tr`Retirer ce filtre`, onclick: () => this.change({ filters: filters.filter((x) => x !== f) }) },
        `${f.column} ${f.not ? '≠' : '='} ${f.value === null ? 'NULL' : f.value.length > 30 ? `${f.value.slice(0, 30)}…` : f.value || "''"}`, icon('close'))) : []),
    ];
  }

  private showStructure({ columns, constraints, indexes }: DbStructure): void {
    const { place } = this;
    const drawn = JSON.stringify(['structure', place, columns, constraints, indexes]);
    if (!place || drawn === this.drawn.grid) return;
    this.drawn.grid = drawn;
    this.shown = undefined;
    this.detail.hidden = true;
    this.bar.replaceChildren(...this.tableBar(place));
    const link = (c: DbConstraint) => {
      const { target } = c;
      const table = target && this.overview?.tables.find((t) => nameOf(t) === nameOf(target));
      return table && h('button', { class: 'db-target', title: tr`Structure de « ${table.name} »`, onclick: () => this.open({ table, offset: 0, filters: [] }, 'structure') }, `${target.name} (${target.columns.join(', ')})`, icon('arrow-right'));
    };
    const kinds = { p: tr`Clé primaire`, u: tr`Unique`, f: tr`Clé étrangère`, c: tr`Condition`, x: tr`Exclusion` };
    const keys = (name: string) => constraints.filter((c) => c.columns?.includes(name) && 'pfu'.includes(c.kind));
    const table = (head: string[], rows: (Node | string | undefined)[][]) =>
      h('table', { class: 'db-structure' }, h('thead', {}, h('tr', {}, ...head.map((t) => h('th', {}, t)))), h('tbody', {}, ...rows.map((r) => h('tr', {}, ...r.map((v) => h('td', {}, v))))));
    const { scrollTop, scrollLeft } = this.grid;
    this.grid.replaceChildren(
      table([tr`Colonne`, tr`Type`, tr`Obligatoire`, tr`Par défaut`, tr`Clé`, tr`Commentaire`], columns.map((c) => [
        c.name, c.type, c.required ? tr`oui` : '', c.default ?? '',
        h('span', {}, ...keys(c.name).map((k) => (k.kind === 'f' && link(k)) || h('span', { class: 'db-key' }, kinds[k.kind]))), c.comment ?? '',
      ])),
      ...(constraints.length ? [table([tr`Contrainte`, tr`Genre`, tr`Définition`], constraints.map((c) => [c.name, kinds[c.kind], c.text]))] : []),
      ...(indexes.length ? [table([tr`Index`, tr`Définition`], indexes.map((i) => [i.name, i.text]))] : []));
    this.grid.scrollTo(scrollLeft, scrollTop);
  }

  private showResult(result?: DbResult, summary?: string, sql?: string): void {
    const { place } = this;
    const structure = place && this.structures.get(nameOf(place.table));
    if (result && place && !summary && !this.bases.has(this.where(place))) this.bases.set(this.where(place), result);
    const base = place && !summary ? this.bases.get(this.where(place)) : undefined;
    const drawn = JSON.stringify([result, summary, sql, place, structure, this.trail.length, base === result || base]);
    if (result && drawn === this.drawn.grid) return;
    this.drawn.grid = drawn;
    this.shown = result && { result, summary, sql };
    if (!result) {
      this.bar.replaceChildren();
      this.grid.replaceChildren();
      this.detail.hidden = true;
      return;
    }
    const { columns, rows, more } = result;
    const inTable = place && !summary ? place : undefined;
    const key = structure?.constraints.find((c) => c.kind === 'p')?.columns ?? [];
    const diff = base && inTable && rowDiff(base, result, key, base.more || more || inTable.offset > 0);
    const links = inTable ? (structure?.constraints ?? []).filter((c) => c.kind === 'f') : [];
    const changes = diff ? [diff.added && tr`${diff.added} ajoutée(s)`, diff.changed && tr`${diff.changed} modifiée(s)`, diff.removed && tr`${diff.removed} supprimée(s)`].filter((x) => !!x) : [];
    this.bar.replaceChildren(
      ...(inTable ? [
        ...this.tableBar(inTable),
        ...(inTable.offset ? [iconButton('chevron-left', tr`Lignes précédentes`, () => this.change({ offset: Math.max(0, inTable.offset - PAGE) }))] : []),
        ...(more ? [iconButton('chevron-right', tr`Lignes suivantes`, () => this.change({ offset: inTable.offset + PAGE }))] : []),
        h('span', {}, rows.length ? tr`lignes ${inTable.offset + 1} à ${inTable.offset + rows.length}` : inTable.offset ? tr`plus de lignes ici` : tr`vide`),
      ] : [h('span', { title: sql }, summary ?? '')]),
      ...(changes.length ? [h('span', { class: 'db-changes' }, changes.join(', '))] : []),
      h('span', { class: 'spacer' }),
      ...(inTable ? [iconButton('pinned', tr`Repère : ne signaler que ce qui change à partir de maintenant`, () => this.mark())] : []),
      iconButton('export', tr`Copier ou ouvrir toutes les lignes, en CSV ou en JSON`, (e) => this.export(e)));
    const sort = inTable?.sort;
    const head = columns.map((column) => {
      const by = sort?.column === column ? sort : undefined;
      return h('th', inTable ? { title: tr`Trier`, class: 'sortable', onclick: () => this.change({ sort: !by ? { column, desc: false } : by.desc ? undefined : { column, desc: true } }) } : {}, column, by && icon(by.desc ? 'arrow-down' : 'arrow-up'));
    });
    const { scrollTop, scrollLeft } = this.grid;
    this.grid.replaceChildren(h('table', {}, h('thead', {}, h('tr', {}, ...head)), h('tbody', {}, ...rows.map((row, r) => {
      const change = diff?.rows[r];
      return h('tr', { class: change === 'added' ? 'added' : '' }, ...row.map((value, i) => {
        const was = change instanceof Map && change.has(i) ? change.get(i)! : undefined;
        const link = links.find((c) => c.columns?.includes(columns[i]));
        const follow = link && this.linked(link, result, row);
        return h('td', {
          class: `${value === null ? 'null' : ''} ${was !== undefined ? 'changed' : ''}`, title: was !== undefined ? tr`Avant : ${was ?? 'NULL'}` : undefined,
          onclick: () => this.showCell(columns[i], value),
          oncontextmenu: (e: MouseEvent) => this.cellMenu(e, columns[i], value, link, follow),
        },
          value === null ? 'NULL' : value.length > MAX_CELL ? `${value.slice(0, MAX_CELL)}…` : value,
          follow && iconButton('arrow-right', tr`Voir la ligne liée dans « ${link.target!.name} »`, follow));
      }));
    }))));
    this.grid.scrollTo(scrollLeft, scrollTop);
  }

  private cellMenu(e: MouseEvent, column: string, value: string | null, link?: DbConstraint, follow?: () => void): void {
    contextMenu(e, [
      ...(this.place && (value?.length ?? 0) <= MAX_FILTER ? [
        { label: tr`Seulement cette valeur`, run: () => this.filter({ column, value }) },
        { label: tr`Tout sauf cette valeur`, run: () => this.filter({ column, value, not: true }) },
      ] : []),
      ...(follow ? [{ label: tr`Voir la ligne liée dans « ${link!.target!.name} »`, run: follow }] : []),
      { label: tr`Copier la valeur`, run: () => void this.copy(value ?? '') },
    ]);
  }

  private async copy(text: string): Promise<void> {
    await navigator.clipboard.writeText(text);
    toast(tr`Copié`);
  }

  private export(e: MouseEvent): void {
    const to = (json: boolean, use: (text: string) => unknown) => () => void attempt(async () => {
      const text = await this.text(json);
      if (text !== undefined) await use(text);
    });
    const copy = (text: string) => this.copy(text);
    contextMenu(e, [
      { label: tr`Copier en CSV`, run: to(false, copy) },
      { label: tr`Copier en JSON`, run: to(true, copy) },
      { label: tr`Ouvrir en CSV dans l’éditeur`, run: to(false, (text) => this.onOpenText(text, 'csv')) },
      { label: tr`Ouvrir en JSON dans l’éditeur`, run: to(true, (text) => this.onOpenText(text, 'json')) },
    ]);
  }

  /** Toutes les lignes, pas seulement celles affichées. PostgreSQL écrit le JSON : il connaît les types. */
  private async text(json: boolean): Promise<string | undefined> {
    const { place, shown } = this;
    if (!shown) return undefined;
    const { result } = shown;
    const source: DbSource | undefined = shown.sql !== undefined ? { sql: shown.sql } : place && { table: { schema: place.table.schema, name: place.table.name }, sort: place.sort, filters: place.filters };
    const all = source && (json || result.more || place?.offset) ? await api.dbExport(this.server, this.db, source, json) : result;
    if (all.more) toast(tr`Seules les 100 000 premières lignes sont prises`);
    if (!json) return toCsv(all);
    const written = 'json' in all ? (all.json as string[] | undefined) : undefined;
    const lines = written ?? all.rows.map((row) => JSON.stringify(Object.fromEntries(all.columns.map((c, i) => [c, row[i]]))));
    return lines.length ? `[\n  ${lines.join(',\n  ')}\n]\n` : '[]\n';
  }

  /** Valeur entière d'une case, JSON mis en forme. */
  private showCell(column: string, value: string | null): void {
    if (getSelection()?.toString()) return;
    let text = value ?? 'NULL';
    // Un grand nombre seul perdrait des chiffres.
    if (/^\s*[[{]/.test(text)) text = pretty(text);
    this.detail.replaceChildren(
      h('header', {}, h('strong', {}, column), h('span', { class: 'spacer' }),
        iconButton('copy', tr`Copier la valeur`, () => void this.copy(value ?? '')),
        iconButton('close', tr`Fermer`, () => (this.detail.hidden = true))),
      h('pre', {}, text));
    this.detail.hidden = false;
  }
}

const countsOf = ({ tables }: DbOverview) => new Map(tables.map((t) => [nameOf(t), t.rows]));

/** Sans toucher à une liste identique : elle peut être déroulée. */
function options(select: HTMLSelectElement, values: string[], value: string, empty = ''): void {
  if ([...select.options].map((o) => o.value).join('\0') !== values.join('\0') || select.options.length !== values.length) select.replaceChildren(...values.map((v) => h('option', { value: v }, v || empty)));
  if (select.value !== value) select.value = value;
}
