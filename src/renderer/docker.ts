/** Onglet Docker : conteneurs de la machine du dossier, et journaux en direct de celui qu'on choisit. */
import type { FitAddon } from '@xterm/addon-fit';
import type { Terminal } from '@xterm/xterm';
import type { FileLink } from '../shared/file-links';
import type { Container, ContainerAction, ContainerPort } from '../shared/types';
import { api, on, workspace } from './context';
import { linkFiles, linkWeb } from './terminal-links';
import { attempt, cleanError, h, icon, iconButton } from './ui';
import { openXterm, termTheme } from './xterm';
import { formatLocale, tr } from '../shared/i18n';

const PERIOD = 2000;
const STATUS: Record<string, string> = { running: tr`en marche`, paused: tr`en pause`, restarting: tr`redémarre`, created: tr`jamais démarré`, removing: tr`en cours de suppression`, dead: tr`inutilisable` };
const HEALTH: Record<string, string> = { healthy: tr`répond bien`, unhealthy: tr`répond mal`, starting: tr`se prépare` };
const DOING: Record<ContainerAction, string> = { start: tr`démarrage…`, stop: tr`arrêt…`, restart: tr`redémarrage…`, unpause: tr`reprise…` };

/** Un conteneur recréé sous le même nom, par des tests par exemple, reste choisi. */
const sameRun = (a: Container, b: Container) => a.id === b.id && a.started === b.started;
const alive = (c: Container) => c.status === 'running' || c.status === 'paused' || c.status === 'restarting';

function describe(c: Container): string {
  const state = c.status === 'exited' ? tr`arrêté (code ${c.code})` : (STATUS[c.status] ?? c.status);
  return c.status === 'running' && HEALTH[c.health] ? `${state}, ${HEALTH[c.health]}` : state;
}
function badge(c: Container): HTMLElement {
  if (c.status === 'running') return c.health === 'unhealthy' ? icon('warning', 'm-warning') : icon('circle-filled', 'task-passed');
  if (c.status === 'exited') return icon('circle-outline', c.code ? 'task-failed' : '');
  return icon(c.status === 'paused' ? 'debug-pause' : c.status === 'restarting' ? 'sync' : 'circle-outline', 'task-stopped');
}

export class DockerView {
  readonly element: HTMLElement;
  onShell: (container: Container) => Promise<unknown> = async () => {};
  /** Rend joignable un port de la machine du dossier. */
  onPort: (target: string) => Promise<unknown> = async () => {};
  onOpenLink: (paths: string[], link: FileLink) => void = () => {};
  onOpenUrl: (url: string) => void = () => {};
  private readonly filter = h('input', { type: 'text', placeholder: tr`Filtrer par nom ou image`, ariaLabel: tr`Filtrer les conteneurs`, spellcheck: false, oninput: () => this.showList() });
  private readonly times = h('input', { type: 'checkbox', onchange: () => this.selected && this.follow(this.selected) });
  private readonly note = h('p', { class: 'hint docker-note', role: 'status', hidden: true });
  private readonly list = h('div', { class: 'docker-list tree' });
  private readonly bar = h('div', { class: 'docker-bar' });
  private readonly host = h('div', { class: 'docker-logs' });
  private readonly content = h('div', { class: 'docker-content', hidden: true }, this.bar, this.host);
  private containers: Container[] = [];
  /** Dernier état connu ; gardé après la suppression du conteneur, pour lire la fin de ses journaux. */
  private selected?: Container;
  private gone = false;
  /** Démarrage dont les journaux sont affichés, et leur terminal. */
  private logged?: Container;
  private term?: number;
  private xterm?: Terminal;
  private fit?: FitAddon;
  private fontSize = 13;
  private readonly doing = new Map<string, ContainerAction>();
  private busy = false;
  /** Change avec le dossier : une réponse en retard est ignorée. */
  private turn = 0;
  /** Change avec les journaux suivis. */
  private logTurn = 0;
  private drawn = { list: '', bar: '' };

  constructor() {
    this.element = h('div', { class: 'panel-body docker' },
      h('div', { class: 'docker-side' },
        h('div', { class: 'docker-tools' }, this.filter, iconButton('refresh', tr`Actualiser`, () => void this.refresh())),
        this.note, this.list),
      this.content);
    on('term-data', ({ id, data }) => id === this.term && this.xterm!.write(data));
    on('term-exit', ({ id }) => {
      if (id !== this.term) return;
      this.term = undefined;
      this.mark(tr`Fin des journaux`);
      void this.refresh();
    });
    new ResizeObserver(() => this.resize()).observe(this.host);
    setInterval(() => {
      if (this.element.offsetParent && !document.hidden) void this.refresh();
    }, PERIOD);
  }

  /** Autre dossier : rien de l'ancien ne reste affiché. */
  reset(): void {
    this.turn++;
    this.stopLogs();
    this.containers = [];
    this.selected = undefined;
    this.doing.clear();
    this.filter.value = '';
    this.content.hidden = true;
    this.say('');
    this.showList();
  }

  private say(text: string, error = false): void {
    this.note.textContent = text;
    this.note.classList.toggle('error-text', error);
    this.note.hidden = !text;
  }

  async refresh(): Promise<void> {
    if (!workspace.trusted) return this.say(tr`Dossier non approuvé : Docker n’est pas interrogé.`);
    if (this.busy) return;
    this.busy = true;
    const { turn } = this;
    try {
      const containers = await api.containers();
      if (turn !== this.turn) return;
      this.containers = containers;
      this.say(containers.length ? '' : tr`Aucun conteneur ${workspace.remote ? tr`sur ${workspace.remote}` : tr`sur ce poste`}.`);
      this.showList();
      this.update();
    } catch (e) {
      // Pas de message volant : la vue se relit toute seule.
      if (turn === this.turn) this.say(cleanError(e), true);
    } finally {
      this.busy = false;
    }
  }

  /** Suit le conteneur choisi : redémarré, recréé sous le même nom, ou supprimé. */
  private update(): void {
    if (!this.selected) return;
    const now = this.containers.find((c) => c.name === this.selected!.name);
    this.gone = !now;
    if (now) {
      this.selected = now;
      if (this.logged && !sameRun(now, this.logged) && this.term === undefined) this.follow(now, this.logged);
    }
    this.showBar();
  }

  private showList(): void {
    const words = this.filter.value.toLowerCase().split(/\s+/).filter((w) => w);
    const shown = this.containers.filter((c) => words.every((w) => `${c.name} ${c.image}`.toLowerCase().includes(w)));
    const drawn = JSON.stringify([shown.map((c) => [c.name, c.image, describe(c), c.own]), this.selected?.name, [...this.doing]]);
    if (drawn === this.drawn.list) return;
    this.drawn.list = drawn;
    const focused = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('.docker-list .row')?.dataset.name;
    const row = (c: Container) => {
      const open = () => this.open(c);
      const doing = this.doing.get(c.name);
      return h('div', { class: `row${c.name === this.selected?.name ? ' selected' : ''}${alive(c) ? '' : ' stopped'}`, 'data-name': c.name, tabIndex: 0, title: `${c.name}\n${c.image}\n${describe(c)}`, onclick: open, onkeydown: (e: KeyboardEvent) => e.key === 'Enter' && open() },
        doing ? icon('sync', 'codicon-modifier-spin') : badge(c), h('span', {}, c.name), h('small', {}, doing ? DOING[doing] : c.status === 'running' && c.health !== 'unhealthy' ? c.image.split('/').pop()! : describe(c)));
    };
    const own = shown.filter((c) => c.own);
    const others = shown.filter((c) => !c.own);
    this.list.replaceChildren(
      ...(own.length ? [h('h3', {}, tr`De ce dossier`), ...own.map(row)] : []),
      ...(others.length ? [...(own.length ? [h('h3', {}, tr`Autres`)] : []), ...others.map(row)] : []),
      ...(this.containers.length && !shown.length ? [h('p', { class: 'hint' }, tr`Aucun conteneur ne correspond.`)] : []));
    if (focused) [...this.list.querySelectorAll<HTMLElement>('.row')].find((r) => r.dataset.name === focused)?.focus();
  }

  private showBar(): void {
    const c = this.selected!;
    const doing = this.doing.get(c.name);
    const drawn = JSON.stringify([c, this.gone, doing]);
    if (drawn === this.drawn.bar) return;
    this.drawn.bar = drawn;
    const since = alive(c) ? tr`, depuis le ${new Date(c.started).toLocaleString(formatLocale(), { dateStyle: 'short', timeStyle: 'short' })}` : '';
    const act = (name: string, title: string, action: ContainerAction) => iconButton(name, title, () => void this.act(c, action));
    this.bar.replaceChildren(
      h('strong', { title: `${c.name}\n${c.image}` }, c.name),
      h('span', { class: 'docker-state' }, this.gone ? tr`supprimé` : doing ? DOING[doing] : describe(c) + since),
      ...(this.gone || c.status !== 'running' ? [] : c.ports.map((p) => this.port(p))),
      ...(this.gone || doing ? [] : [
        ...(c.status === 'running' ? [iconButton('terminal', tr`Ouvrir un terminal dans le conteneur`, () => void attempt(() => this.onShell(c)))] : []),
        ...(c.status === 'paused' ? [act('debug-continue', tr`Reprendre`, 'unpause')] : []),
        ...(alive(c) ? [act('debug-restart', tr`Redémarrer`, 'restart'), act('debug-stop', tr`Arrêter`, 'stop')] : [act('play', tr`Démarrer`, 'start')]),
      ]),
      h('label', { title: tr`Heure de chaque ligne, donnée par Docker` }, this.times, tr`Heures`),
      iconButton('clear-all', tr`Effacer l’affichage des journaux`, () => this.xterm?.clear()));
  }

  private port({ port, published, target }: ContainerPort): HTMLElement {
    const title = published ? tr`Port ${port} du conteneur, publié sur ${target}` : tr`Port ${port} du conteneur, non publié : joint par son adresse ${target}`;
    return h('button', { class: 'docker-port', title: workspace.remote ? tr`${title}. Le rediriger vers ce poste` : title, onclick: () => void attempt(() => this.onPort(target)) }, icon('plug'), String(port));
  }

  private open(c: Container): void {
    const same = this.selected?.name === c.name;
    this.selected = c;
    this.gone = false;
    this.content.hidden = false;
    this.showList();
    this.showBar();
    if (!same || this.term === undefined) this.follow(c);
  }

  private async act(c: Container, action: ContainerAction): Promise<void> {
    await attempt(async () => {
      // Le serveur est souvent partagé.
      if (!c.own && (action === 'stop' || action === 'restart')) {
        const verb = action === 'stop' ? tr`Arrêter` : tr`Redémarrer`;
        if ((await api.confirm(tr`${verb} « ${c.name} » ?`, tr`Ce conteneur ne vient pas du dossier ouvert : quelqu’un d’autre s’en sert peut-être ${workspace.remote ? tr`sur ${workspace.remote}` : tr`sur ce poste`}.`, [verb, tr`Annuler`])) !== 0) return;
      }
      const { turn } = this;
      this.doing.set(c.name, action);
      this.showList();
      this.showBar();
      try {
        await api.containerDo(c.id, action);
      } finally {
        if (turn === this.turn) {
          this.doing.delete(c.name);
          this.showList();
          if (this.selected) this.showBar();
        }
      }
    });
    await this.refresh();
  }

  // ---- journaux ----
  private mark(text: string): void {
    this.xterm?.write(`\r\n\x1b[0;2m── ${text} ──\x1b[0m\r\n`);
  }

  private stopLogs(): void {
    this.logTurn++;
    if (this.term !== undefined) void api.termKill(this.term);
    this.term = undefined;
    this.logged = undefined;
  }

  /** `after` : démarrage précédent, dont les lignes restent affichées. */
  private follow(c: Container, after?: Container): void {
    this.stopLogs();
    const { logTurn } = this;
    this.logged = c;
    this.drawTerminal();
    if (after) this.mark(after.id === c.id ? tr`Conteneur redémarré` : tr`Nouveau conteneur du même nom`);
    else this.xterm!.reset();
    // Curseur masqué : rien ne lit le clavier.
    this.xterm!.write('\x1b[?25l');
    void attempt(async () => {
      const task = await api.containerLogs(c.id, this.times.checked, after?.id === c.id ? c.started : undefined);
      if (logTurn !== this.logTurn) return;
      const id = await api.termCreate(this.xterm!.cols, this.xterm!.rows, task);
      if (logTurn !== this.logTurn) return void api.termKill(id);
      this.term = id;
      this.resize();
    });
  }

  private drawTerminal(): void {
    if (this.xterm) return;
    const { xterm, fit } = openXterm(this.host, this.fontSize, { disableStdin: true });
    this.xterm = xterm;
    this.fit = fit;
    xterm.onResize(({ cols, rows }) => this.term !== undefined && void api.termResize(this.term, cols, rows));
    linkWeb(xterm, (url) => this.onOpenUrl(url));
    linkFiles(xterm, async (path) => (this.term === undefined ? [] : api.termLocate(this.term, path)), (paths, link) => this.onOpenLink(paths, link));
    this.resize();
  }

  private resize(): void {
    if (this.host.clientHeight > 20) this.fit?.fit();
  }

  setFontSize(size: number): void {
    this.fontSize = size;
    if (this.xterm) this.xterm.options.fontSize = size;
    this.resize();
  }

  applyTheme(): void {
    if (this.xterm) this.xterm.options.theme = termTheme();
  }
}
