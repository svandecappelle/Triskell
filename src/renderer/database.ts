/** Onglet SQL : tables et contenu d'une base PostgreSQL lancée dans Docker, suivis pendant les tests. */
import { pretty } from '../shared/text';
import type { DbOverview, DbResult, DbServer, DbTable } from '../shared/types';
import { api, workspace } from './context';
import { attempt, cleanError, h, icon, iconButton, toast } from './ui';
import { tr } from '../shared/i18n';

const PERIOD = 2000;
const MAX_CELL = 200;
/** Base présente dès le démarrage, avant que les tests aient créé la leur. */
const SERVICE = 'postgres';

export class DatabaseView {
  readonly element: HTMLElement;
  /** Ouvre psql dans un terminal. */
  onShell: (server: string, db: string) => Promise<unknown> = async () => {};
  private readonly servers = h('select', { ariaLabel: tr`Conteneur`, onchange: () => this.chooseServer(this.servers.value) });
  private readonly databases = h('select', { ariaLabel: tr`Base`, onchange: () => ((this.db = this.databases.value), (this.serviceDb = this.db === SERVICE), this.leaveTable(), void this.refresh()) });
  private readonly auto = h('input', { type: 'checkbox', checked: true });
  private readonly note = h('p', { class: 'hint db-note', role: 'status', hidden: true });
  private readonly tables = h('div', { class: 'db-tables tree' });
  private readonly sql = h('textarea', { rows: 1, placeholder: tr`select … (Ctrl+Entrée pour lancer, lecture seule)`, ariaLabel: tr`Requête SQL`, spellcheck: false });
  private readonly bar = h('div', { class: 'db-bar' });
  private readonly grid = h('div', { class: 'db-grid' });
  private readonly detail = h('div', { class: 'db-detail', hidden: true });
  private server = '';
  private db = '';
  /** La base de service a été choisie exprès. */
  private serviceDb = false;
  private table?: DbTable;
  private offset = 0;
  private sort?: { column: string; desc: boolean };
  private busy = false;
  private again = false;
  /** Change avec le dossier, le conteneur, la base ou la table : une réponse en retard est ignorée. */
  private turn = 0;
  private drawn = { tables: '', grid: '' };

  constructor() {
    this.sql.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || !(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      e.stopPropagation();
      void this.run();
    });
    this.element = h('div', { class: 'panel-body database' },
      h('div', { class: 'db-tools' },
        this.servers, this.databases,
        h('label', { title: tr`Relire les tables toutes les 2 secondes` }, this.auto, tr`Suivre`),
        iconButton('refresh', tr`Actualiser`, () => void this.refresh()),
        iconButton('terminal', tr`Ouvrir psql dans un terminal (écriture possible)`, () => void attempt(async () => {
          if (this.db) await this.onShell(this.server, this.db);
        })),
        this.sql, h('button', { onclick: () => void this.run() }, tr`Lancer`)),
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
    this.drawn.tables = '';
    this.leaveTable();
    this.say('');
  }

  private get key(): string {
    return `db:${workspace.remote ?? ''}:${workspace.root}`;
  }

  private leaveTable(): void {
    this.turn++;
    this.table = undefined;
    this.showResult();
  }

  private chooseServer(name: string): void {
    if (name) localStorage.setItem(this.key, name);
    this.server = name;
    this.db = '';
    this.serviceDb = false;
    this.drawn.tables = '';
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
    if (!workspace.trusted) return this.say(tr`Dossier non approuvé : la base n’est pas lue.`);
    if (this.busy) return void (this.again = true);
    this.busy = true;
    try {
      do {
        this.again = false;
        await this.update();
      } while (this.again);
    } finally {
      this.busy = false;
    }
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
      const table = this.table;
      const [overview, rows] = await Promise.all([
        api.dbOverview(this.server, this.db && (this.db !== SERVICE || this.serviceDb) ? this.db : undefined),
        table && this.db ? api.dbRows(this.server, this.db, { schema: table.schema, name: table.name }, this.offset, this.sort) : undefined,
      ]);
      if (turn !== this.turn) return void (this.again = true);
      const moved = overview.db !== this.db;
      if (moved && this.table) this.leaveTable();
      this.showOverview(overview);
      if (rows && !moved) this.showResult(rows);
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
      this.drawn.tables = '';
      this.table = undefined;
      this.showResult();
    }
    this.server = server;
    options(this.servers, [...(server ? [] : ['']), ...servers.map((s) => s.name)], server, tr`Conteneur…`);
  }

  private showOverview({ databases, db, tables, pending }: DbOverview): void {
    this.db = db;
    options(this.databases, databases, db);
    this.say(pending
      ? tr`${pending > 1 ? tr`${pending} transactions en cours : leurs` : tr`Une transaction en cours : ses`} modifications ne seront visibles ici qu’après son COMMIT.`
      : tables.length ? '' : tr`Aucune table dans « ${db} ».`);
    const drawn = JSON.stringify([tables, this.table?.schema, this.table?.name]);
    if (drawn === this.drawn.tables) return;
    this.drawn.tables = drawn;
    const several = new Set(tables.map((t) => t.schema)).size > 1;
    this.tables.replaceChildren(...tables.map((t) => {
      const open = () => this.open(t);
      return h('div', { class: `row${this.isOpen(t) ? ' selected' : ''}`, tabIndex: 0, title: `${t.schema}.${t.name}`, onclick: open, onkeydown: (e: KeyboardEvent) => e.key === 'Enter' && open() },
        icon(t.view ? 'eye' : 'table'), h('span', {}, several && t.schema !== 'public' ? `${t.schema}.${t.name}` : t.name),
        h('small', {}, t.rows === null ? '' : t.rows > 10_000 ? '10 000+' : String(t.rows)));
    }));
  }

  private isOpen = (t: DbTable) => t.name === this.table?.name && t.schema === this.table.schema;

  private open(table: DbTable, offset = 0, sort?: { column: string; desc: boolean }): void {
    this.turn++;
    if (!this.isOpen(table)) this.showResult();
    this.table = table;
    this.offset = offset;
    this.sort = sort;
    this.grid.scrollTop = 0;
    void this.refresh();
  }

  private async run(): Promise<void> {
    const sql = this.sql.value.trim();
    if (!sql) return this.sql.focus();
    if (!this.db) return this.say(tr`Choisissez d’abord une base.`);
    this.leaveTable();
    const { turn } = this;
    this.bar.textContent = tr`Requête en cours…`;
    const since = Date.now();
    try {
      const result = await api.dbQuery(this.server, this.db, sql);
      if (turn === this.turn) this.showResult(result, tr`${result.rows.length}${result.more ? tr` premières lignes` : result.rows.length > 1 ? tr` lignes` : tr` ligne`} en ${Date.now() - since} ms`);
    } catch (e) {
      if (turn !== this.turn) return;
      this.bar.replaceChildren();
      this.grid.replaceChildren(h('p', { class: 'hint error-text' }, cleanError(e)));
    }
  }

  private showResult(result?: DbResult, summary?: string): void {
    const drawn = JSON.stringify([result, summary, this.table?.schema, this.table?.name, this.offset, this.sort]);
    if (result && drawn === this.drawn.grid) return;
    this.drawn.grid = drawn;
    if (!result) {
      this.bar.replaceChildren();
      this.grid.replaceChildren();
      this.detail.hidden = true;
      return;
    }
    const { table, offset, sort } = this;
    const { columns, rows, more } = result;
    this.bar.replaceChildren(...(table && !summary ? [
      h('strong', {}, table.name),
      ...(offset ? [iconButton('chevron-left', tr`Lignes précédentes`, () => this.open(table, Math.max(0, offset - 200), sort))] : []),
      ...(more ? [iconButton('chevron-right', tr`Lignes suivantes`, () => this.open(table, offset + 200, sort))] : []),
      h('span', {}, rows.length ? tr`lignes ${offset + 1} à ${offset + rows.length}` : offset ? tr`plus de lignes ici` : tr`vide`),
    ] : [h('span', {}, summary ?? '')]));
    const head = columns.map((column) => {
      const by = sort?.column === column ? sort : undefined;
      return h('th', table && !summary ? { title: tr`Trier`, class: 'sortable', onclick: () => this.open(table, 0, !by ? { column, desc: false } : by.desc ? undefined : { column, desc: true }) } : {}, column, by && icon(by.desc ? 'arrow-down' : 'arrow-up'));
    });
    const { scrollTop, scrollLeft } = this.grid;
    this.grid.replaceChildren(h('table', {}, h('thead', {}, h('tr', {}, ...head)), h('tbody', {}, ...rows.map((row) =>
      h('tr', {}, ...row.map((value, i) => h('td', { class: value === null ? 'null' : '', onclick: () => this.showCell(columns[i], value) },
        value === null ? 'NULL' : value.length > MAX_CELL ? `${value.slice(0, MAX_CELL)}…` : value)))))));
    this.grid.scrollTo(scrollLeft, scrollTop);
  }

  /** Valeur entière d'une case, JSON mis en forme. */
  private showCell(column: string, value: string | null): void {
    if (getSelection()?.toString()) return;
    let text = value ?? 'NULL';
    // Un grand nombre seul perdrait des chiffres.
    if (/^\s*[[{]/.test(text)) text = pretty(text);
    this.detail.replaceChildren(
      h('header', {}, h('strong', {}, column), h('span', { class: 'spacer' }),
        iconButton('copy', tr`Copier la valeur`, () => void navigator.clipboard.writeText(value ?? '').then(() => toast(tr`Copié`))),
        iconButton('close', tr`Fermer`, () => (this.detail.hidden = true))),
      h('pre', {}, text));
    this.detail.hidden = false;
  }
}

/** Sans toucher à une liste identique : elle peut être déroulée. */
function options(select: HTMLSelectElement, values: string[], value: string, empty = ''): void {
  if ([...select.options].map((o) => o.value).join('\0') !== values.join('\0') || select.options.length !== values.length) select.replaceChildren(...values.map((v) => h('option', { value: v }, v || empty)));
  if (select.value !== value) select.value = value;
}
