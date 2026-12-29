/** Fenêtre « À propos » : logo, version et licence. */
import { api } from './context';
import { h } from './ui';

/** Champ « license » de package.json, posé à la construction ; vide s'il n'y en a pas. */
declare const TRISKELL_LICENSE: string;

export async function showAbout(): Promise<void> {
  if (document.querySelector('.about-dialog')) return;
  const { current } = await api.updateState();
  const previous = document.activeElement as HTMLElement | null;
  const close = () => {
    overlay.remove();
    previous?.focus?.();
  };
  const ok = h('button', { class: 'primary', onclick: close }, 'Fermer');
  const box = h('div', { class: 'dialog about-dialog', role: 'dialog', ariaLabel: 'À propos de Triskell', tabIndex: -1, onkeydown: (e: KeyboardEvent) => {
    e.stopPropagation();
    if (e.key === 'Escape') close();
  } },
    h('img', { src: 'logo.svg', alt: 'Logo de Triskell', width: 128, height: 128 }),
    h('h2', {}, 'Triskell'),
    h('p', {}, 'IDE pour Go, Python et Perl'),
    h('dl', {},
      h('dt', {}, 'Version'), h('dd', {}, current),
      h('dt', {}, 'Licence'), h('dd', {}, TRISKELL_LICENSE || 'aucune licence définie')),
    h('div', { class: 'actions' }, ok));
  const overlay = h('div', { class: 'overlay', onmousedown: (e: MouseEvent) => e.target === overlay && close() }, box);
  document.body.append(overlay);
  ok.focus();
}
