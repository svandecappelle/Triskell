/** Processeur et mémoire de Triskell, sur le poste et sur le serveur : résumé dans la barre d'état, détail dans une fenêtre. */
import type { Load } from '../shared/types';
import { api, workspace } from './context';
import { h, icon } from './ui';

const EVERY = 3000;
/** Le détail est affiché. */
const EVERY_OPEN = 1000;

const percent = (cpu: number | null) => (cpu === null ? '–' : `${Math.round(cpu)} %`);
const size = (bytes: number) => {
  const mega = bytes / 2 ** 20;
  return mega < 1000 ? `${Math.round(mega)} Mo` : `${(mega / 1024).toLocaleString('fr', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} Go`;
};
const short = (l: Load) => `${percent(l.cpu)} · ${size(l.memory)}`;

export class LoadView {
  readonly button = h('button', { class: 'load', onclick: () => this.show() });
  private desk: Load | null = null;
  private server: Load | null = null;
  private timer = 0;
  private measuring = false;
  private overlay?: HTMLElement;
  private readonly body = h('div', { class: 'load-detail' });

  constructor() {
    void this.follow();
  }

  private async follow(): Promise<void> {
    if (this.measuring) return;
    this.measuring = true;
    clearTimeout(this.timer);
    if (!document.hidden) {
      const host = workspace.remote;
      // Connexion perdue ou lente : le poste reste affiché.
      const server = host ? api.serverLoad().catch(() => null) : null;
      this.desk = await api.load().catch(() => null);
      this.render();
      this.server = await server;
      if (host !== workspace.remote) this.server = null;
      this.render();
    }
    this.measuring = false;
    this.timer = window.setTimeout(() => void this.follow(), this.overlay ? EVERY_OPEN : EVERY);
  }

  private render(): void {
    const { desk } = this;
    const server = workspace.remote ? this.server : null;
    this.button.replaceChildren(...(desk ? [icon('pulse'), h('span', {}, short(desk)), ...(server ? [icon('server'), h('span', {}, short(server))] : [])] : []));
    const title = ['Processeur et mémoire de Triskell et de ce qu’il a lancé', desk && `Ce poste : ${short(desk)}`, server && `${workspace.remote} : ${short(server)}`].filter(Boolean).join('\n');
    if (this.button.title !== title) this.button.title = title;
    if (!this.overlay) return;
    this.body.replaceChildren(
      ...(desk ? this.section('Ce poste', desk) : [h('p', {}, 'La mesure n’est pas disponible sur ce système.')]),
      ...(server ? this.section(`Serveur ${workspace.remote}`, server) : workspace.remote ? [h('h3', {}, `Serveur ${workspace.remote}`), h('p', {}, 'Le serveur ne répond pas.')] : []),
    );
  }

  private section(title: string, load: Load): HTMLElement[] {
    const row = (label: string, cpu: number | null, memory: number, cls = '') => h('tr', { class: cls }, h('th', { scope: 'row' }, label), h('td', {}, percent(cpu)), h('td', {}, size(memory)));
    return [
      h('h3', {}, title),
      h('table', {},
        h('thead', {}, h('tr', {}, h('th', {}, 'Programme'), h('th', {}, 'Processeur'), h('th', {}, 'Mémoire'))),
        h('tbody', {}, ...load.parts.map((p) => row(p.count > 1 ? `${p.label} (${p.count})` : p.label, p.cpu, p.memory)), row('Total', load.cpu, load.memory, 'total'))),
      h('p', {}, `Machine : ${load.cores} cœurs, ${size(load.free)} de mémoire disponible sur ${size(load.total)}.`),
    ];
  }

  show(): void {
    if (document.querySelector('.overlay')) return;
    const previous = document.activeElement as HTMLElement | null;
    const close = () => {
      overlay.remove();
      this.overlay = undefined;
      previous?.focus?.();
    };
    const button = h('button', { onclick: close }, 'Fermer');
    const overlay = h('div', { class: 'overlay', onmousedown: (e: MouseEvent) => e.target === overlay && close() },
      h('div', { class: 'dialog', role: 'dialog', ariaLabel: 'Charge de Triskell' }, h('h2', {}, 'Charge de Triskell'), this.body,
        h('p', { class: 'hint' }, '100 % de processeur = un cœur entier. Entre parenthèses, le nombre de processus.'), h('div', { class: 'actions' }, button)));
    overlay.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Escape') close();
      // Un seul bouton : le focus reste dans la fenêtre.
      if (e.key === 'Tab') e.preventDefault();
    });
    this.overlay = overlay;
    this.render();
    document.body.append(overlay);
    // La fenêtre s'ouvre en haut, même si le bouton est plus bas.
    button.focus({ preventScroll: true });
    void this.follow();
  }
}
