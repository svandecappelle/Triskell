/** Processeur et mémoire de Triskell, sur le poste et sur le serveur : résumé dans la barre d'état, barres ou historique en bas de la barre latérale. */
import { cpuTop, curve, HISTORY, type LoadSample, memoryTop, percent, remember, size } from '../shared/load';
import type { Load } from '../shared/types';
import { on, workspace } from './context';
import { h, icon, iconButton, resizable } from './ui';
import { formatLocale, tr } from '../shared/i18n';

type Mode = 'bars' | 'history';
type Machine = 'desk' | 'server';
type Measure = 'cpu' | 'memory';
const MODES: Record<Mode, string> = { bars: tr`Barres`, history: tr`Historique` };
const MEASURES: Record<Measure, { label: string; text: (v: number) => string; top: (max: number) => number }> = {
  cpu: { label: tr`Processeur`, text: percent, top: cpuTop },
  memory: { label: tr`Mémoire`, text: size, top: memoryTop },
};
const short = (l: Load) => `${percent(l.cpu)} · ${size(l.memory)}`;
const svg = (tag: string, attributes: Record<string, string | number>, ...children: (Node | string)[]) => {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attributes)) el.setAttribute(k, String(v));
  el.append(...children);
  return el;
};

export class LoadView {
  readonly button = h('button', { class: 'load', onclick: () => this.onToggle() });
  readonly element: HTMLElement;
  readonly handle = h('div', { class: 'handle horizontal', role: 'separator' });
  onToggle: () => void = () => {};
  history: LoadSample[] = [];
  private mode: Mode;
  private readonly tabs = h('div', { class: 'load-modes', role: 'group', ariaLabel: tr`Affichage` });
  private readonly body = h('div', { class: 'load-body' });
  private readonly tip = h('div', { class: 'load-tip', hidden: true, role: 'status' });
  /** Instant désigné dans l'historique, et graphique d'où il l'est. */
  private pointed?: { at: number; measure: Measure };

  constructor() {
    this.element = h('section', { class: 'load-view', ariaLabel: tr`Charge de Triskell` },
      h('header', {}, h('h2', {}, tr`Charge`), this.tabs, iconButton('close', tr`Fermer la charge`, () => this.show(false))), this.body);
    document.body.append(this.tip);
    // Sur la zone et non sur chaque graphique, redessiné à chaque mesure.
    this.body.addEventListener('pointermove', (e) => this.pointAt(e));
    this.body.addEventListener('pointerleave', () => this.leave());
    const [shown, mode] = (localStorage.getItem('load') ?? '').split(' ');
    this.mode = mode === 'history' ? 'history' : 'bars';
    this.element.style.height = `${Number(localStorage.getItem('load-height')) || 300}px`;
    this.element.hidden = this.handle.hidden = shown !== 'on';
    resizable(this.handle, (e) => {
      const box = this.element.parentElement!.getBoundingClientRect();
      const height = Math.round(Math.max(120, Math.min(box.height - 120, box.bottom - e.clientY)) / (this.element.currentCSSZoom ?? 1));
      this.element.style.height = `${height}px`;
      localStorage.setItem('load-height', String(height));
    });
    new ResizeObserver(() => this.mode === 'history' && this.render()).observe(this.body);
    on('load', (sample) => {
      this.history = remember(this.history, sample);
      this.render();
    });
    this.render();
  }

  get visible(): boolean {
    return !this.element.hidden;
  }

  show(on: boolean): void {
    this.element.hidden = this.handle.hidden = !on;
    this.pointed = undefined;
    this.tip.hidden = true;
    this.save();
    this.render();
  }

  private save(): void {
    localStorage.setItem('load', `${this.visible ? 'on' : 'off'} ${this.mode}`);
  }

  /** Mesure d'une machine ; celles d'un autre serveur ne comptent pas. */
  private readonly of = (s: LoadSample | undefined, machine: Machine): Load | null =>
    machine === 'desk' ? (s?.desk ?? null) : s?.host && s.host === workspace.remote ? s.server : null;

  private render(): void {
    const last = this.history.at(-1);
    const desk = this.of(last, 'desk');
    const server = this.of(last, 'server');
    this.button.replaceChildren(...(desk && workspace.root ? [icon('pulse'), h('span', {}, short(desk)), ...(server ? [icon('server'), h('span', {}, short(server))] : [])] : []));
    const title = [tr`Processeur et mémoire de Triskell et de ce qu’il a lancé`, desk && tr`Ce poste : ${short(desk)}`, server && tr`${workspace.remote} : ${short(server)}`].filter(Boolean).join('\n');
    if (this.button.title !== title) this.button.title = title;
    // Fenêtre masquée : les mesures sont gardées, rien n'est dessiné.
    if (!this.visible || document.hidden) return;
    if (!this.tabs.childElementCount || this.tabs.dataset.mode !== this.mode) {
      this.tabs.dataset.mode = this.mode;
      this.tabs.replaceChildren(...(Object.keys(MODES) as Mode[]).map((m) => h('button', { ariaPressed: String(m === this.mode), onclick: () => this.choose(m) }, MODES[m])));
    }
    if (!desk) this.body.replaceChildren(h('p', { class: 'hint' }, last ? tr`La mesure n’est pas disponible sur ce système.` : tr`Première mesure…`));
    else if (this.mode === 'bars') this.bars(desk, server);
    else this.charts();
    this.renderTip();
  }

  private choose(mode: Mode): void {
    this.mode = mode;
    this.pointed = undefined;
    this.save();
    this.render();
    this.tabs.querySelector<HTMLElement>('[aria-pressed="true"]')?.focus();
  }

  // ---- barres ----
  private bars(desk: Load, server: Load | null): void {
    // Même échelle pour les deux machines : leurs barres se comparent.
    const parts = [...desk.parts, ...(server?.parts ?? [])];
    const top = { cpu: Math.max(100, ...parts.map((p) => p.cpu ?? 0)), memory: Math.max(1, ...parts.map((p) => p.memory)) };
    const cell = (measure: Measure, value: number | null) => h('td', {}, h('span', {}, value === null ? '–' : MEASURES[measure].text(value)),
      h('div', { class: 'load-track' }, h('div', { class: 'load-bar', style: `width:${((value ?? 0) / top[measure]) * 100}%` })));
    const table = (machine: Machine, name: string, load: Load) => h('table', { class: machine },
      h('caption', {}, h('b', {}, name), ` ${short(load)}`),
      h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, tr`Programme`), h('th', { scope: 'col', title: tr`Processeur` }, 'CPU'), h('th', { scope: 'col', title: tr`Mémoire` }, 'RAM'))),
      h('tbody', {}, ...load.parts.map((p) => h('tr', {}, h('th', { scope: 'row', title: p.count > 1 ? tr`${p.label} : ${p.count} processus` : p.label }, p.label), cell('cpu', p.cpu), cell('memory', p.memory)))),
      h('tfoot', {}, h('tr', {}, h('td', { colSpan: 3 }, tr`${load.cores} cœurs, ${size(load.free)} disponibles sur ${size(load.total)}`))));
    const scroll = this.body.scrollTop;
    this.body.replaceChildren(table('desk', tr`Ce poste`, desk),
      ...(server ? [table('server', workspace.remote!, server)] : workspace.remote ? [h('p', { class: 'hint' }, tr`${workspace.remote} : pas de réponse.`)] : []),
      h('p', { class: 'hint' }, tr`100 % = un cœur entier.`));
    this.body.scrollTop = scroll;
  }

  // ---- historique ----
  private names(): [Machine, string][] {
    const server = this.history.some((s) => this.of(s, 'server'));
    return [['desk', tr`Ce poste`], ...(server ? [['server', workspace.remote!] as [Machine, string]] : [])];
  }

  private charts(): void {
    const machines = this.names();
    const focused = (document.activeElement as HTMLElement | null)?.closest?.<HTMLElement>('.load-chart')?.dataset.measure;
    // Deux graphiques et non deux échelles sur le même.
    this.body.replaceChildren(
      ...(machines.length > 1 ? [h('div', { class: 'load-legend' }, ...machines.map(([m, name]) => h('span', { class: m }, name)))] : []),
      ...(Object.keys(MEASURES) as Measure[]).map((m) => this.chart(m, machines)));
    if (focused) this.body.querySelector<HTMLElement>(`[data-measure="${focused}"]`)?.focus({ preventScroll: true });
  }

  private chart(measure: Measure, machines: [Machine, string][]): HTMLElement {
    const { label, text, top: roundTop } = MEASURES[measure];
    const now = this.history.at(-1)!;
    const style = getComputedStyle(this.body);
    const width = Math.max(120, this.body.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight));
    const height = Math.max(48, Math.floor((this.body.clientHeight - (machines.length > 1 ? 28 : 6)) / 2) - 44);
    const values = this.history.flatMap((s) => machines.map(([m]) => this.of(s, m)?.[measure] ?? 0));
    const max = Math.max(...values);
    const top = roundTop(max);
    // 6 px à droite : le point de la dernière mesure.
    const x = (at: number) => (1 - (now.at - at) / HISTORY) * (width - 6);
    const y = (v: number) => height - (v / top) * (height - 14);
    const pointed = this.pointed && this.near(this.pointed.at);
    const mark = pointed ?? now;
    const plot = svg('svg', { width, height: height + 16, 'aria-hidden': 'true' },
      ...[0, 0.5, 1].map((f) => svg('line', { class: 'load-grid', x1: 0, x2: width, y1: y(top * f), y2: y(top * f) })),
      ...[15, 10, 5, 0].map((m) => svg('text', { x: m ? x(now.at - m * 60_000) : width, y: height + 13, 'text-anchor': m === 15 ? 'start' : m ? 'middle' : 'end' }, m ? `−${m} min` : tr`maintenant`)),
      ...(pointed ? [svg('line', { class: 'load-cross', x1: x(pointed.at), x2: x(pointed.at), y1: 0, y2: height })] : []),
      ...machines.map(([m]) => svg('path', { class: `load-line ${m}`, d: curve(this.history, (s) => this.of(s, m)?.[measure], x, y) })),
      ...[0.5, 1].map((f) => svg('text', { x: 0, y: y(top * f) - 3 }, text(top * f))),
      ...machines.flatMap(([m]) => {
        const v = this.of(mark, m)?.[measure];
        return v === null || v === undefined ? [] : [svg('circle', { class: `load-dot ${m}`, cx: x(mark.at), cy: y(v), r: 4 })];
      }));
    const current = machines.map(([m, name]) => ({ m, name, value: this.of(now, m)?.[measure] ?? null }));
    return h('div', {
      class: 'load-chart',
      tabIndex: 0,
      role: 'img',
      ariaLabel: tr`${label} sur 15 minutes. ${current.map((c) => tr`${c.name} : ${c.value === null ? tr`inconnu` : text(c.value)}`).join(', ')}. Maximum ${text(max)}. Flèches pour parcourir.`,
      'data-measure': measure,
      onkeydown: (e: KeyboardEvent) => {
        const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
        if (e.key === 'Escape') this.leave();
        if (!step) return;
        e.preventDefault();
        const at = this.pointed ? this.history.findIndex((s) => s.at === this.pointed!.at) + step : this.history.length - 1;
        this.point(this.history[Math.max(0, Math.min(this.history.length - 1, at))].at, measure);
      },
    }, h('div', { class: 'load-title' }, h('b', {}, label), ...current.map((c) => h('span', { class: machines.length > 1 ? c.m : '' }, c.value === null ? '–' : text(c.value)))), plot as unknown as HTMLElement);
  }

  private pointAt(e: PointerEvent): void {
    const chart = (e.target as HTMLElement).closest<HTMLElement>('.load-chart');
    if (!chart) return this.leave();
    const box = chart.querySelector('svg')!.getBoundingClientRect();
    const right = box.width - 6 * (box.width / chart.querySelector('svg')!.width.baseVal.value);
    this.point(this.history.at(-1)!.at - (1 - (e.clientX - box.left) / right) * HISTORY, chart.dataset.measure as Measure);
  }

  private point(time: number, measure: Measure): void {
    const { at } = this.near(time);
    // Redessiner sous le pointeur produit un nouvel évènement : sans changement, on s'arrête.
    if (this.pointed?.at === at && this.pointed.measure === measure) return;
    this.pointed = { at, measure };
    this.render();
  }

  private leave(): void {
    if (!this.pointed) return;
    this.pointed = undefined;
    this.render();
  }

  private near(at: number): LoadSample {
    return this.history.reduce((best, s) => (Math.abs(s.at - at) < Math.abs(best.at - at) ? s : best));
  }

  /** Valeurs à l'instant désigné, et programmes qui pesaient le plus. */
  private renderTip(): void {
    const { pointed } = this;
    this.tip.hidden = !pointed || this.mode !== 'history';
    if (!pointed || this.tip.hidden) return;
    const sample = this.near(pointed.at);
    const { text } = MEASURES[pointed.measure];
    const rows = this.names().flatMap(([m, name]) => {
      const load = this.of(sample, m);
      if (!load) return [];
      const heavy = [...load.parts].sort((a, b) => (b[pointed.measure] ?? 0) - (a[pointed.measure] ?? 0)).slice(0, 3);
      const value = load[pointed.measure];
      return [
        h('div', { class: `load-key ${m}` }, h('b', {}, value === null ? '–' : text(value)), h('span', {}, name)),
        ...heavy.map((p) => h('div', { class: 'load-part' }, h('b', {}, p[pointed.measure] === null ? '–' : text(p[pointed.measure]!)), h('span', {}, p.label))),
      ];
    });
    this.tip.replaceChildren(h('small', {}, new Date(sample.at).toLocaleTimeString(formatLocale())), ...rows);
    // À côté de la vue, au-dessus de l'éditeur : la courbe reste visible.
    const box = this.element.getBoundingClientRect();
    this.tip.style.left = `${Math.min(box.right + 8, innerWidth - this.tip.offsetWidth - 8)}px`;
    this.tip.style.top = `${Math.max(8, Math.min(box.top, innerHeight - this.tip.offsetHeight - 32))}px`;
  }
}
