import { fuzzyScore } from '../shared/text';
import { tr } from '../shared/i18n';

type Child = Node | string | null | undefined | false;
type Props = Record<string, any>;

/** Création d'éléments : le texte passe toujours par des nœuds texte, jamais par innerHTML. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'class') el.className = v;
    else if (k in el && k !== 'list') (el as any)[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...children.filter((c): c is Node | string => !!c));
  return el;
}

export const icon = (name: string, extra = '') => h('span', { class: `codicon codicon-${name} ${extra}`, ariaHidden: 'true' });

export function iconButton(name: string, title: string, onClick: (e: MouseEvent) => void): HTMLButtonElement {
  return h('button', {
    class: 'icon-button',
    title,
    ariaLabel: title,
    onclick: (e: MouseEvent) => {
      e.stopPropagation();
      onClick(e);
    },
  }, icon(name));
}

let logError: (message: string) => void = () => {};
/** Reçoit chaque message d'erreur montré à l'écran. */
export const setErrorLog = (log: typeof logError) => void (logError = log);

const toasts = h('div', { class: 'toasts', role: 'status' });
export function toast(message: string, kind: 'info' | 'error' = 'info', action?: { label: string; run: () => void }): void {
  if (kind === 'error') logError(message);
  if (!toasts.isConnected) document.body.append(toasts);
  const el = h('div', { class: `toast ${kind}` }, h('span', {}, message), action && h('button', { onclick: () => (el.remove(), action.run()) }, action.label), iconButton('close', tr`Fermer`, () => el.remove()));
  toasts.append(el);
  setTimeout(() => el.remove(), action ? 30_000 : kind === 'error' ? 10_000 : 4000);
}

/** Sauf ceux qui proposent une action. */
export const closeErrors = () => toasts.querySelectorAll('.toast.error:not(:has(> button:not(.icon-button)))').forEach((t) => t.remove());

/** Exécute une action et signale son échec. */
export async function attempt<T>(action: () => Promise<T> | T): Promise<T | undefined> {
  try {
    return await action();
  } catch (e) {
    toast(cleanError(e), 'error');
    return undefined;
  }
}
export const cleanError = (e: unknown) =>
  (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, '');

export interface PickItem {
  label: string;
  detail?: string;
  value: string;
  icon?: string;
  /** Second texte comparé à la saisie, à la place de `detail`. */
  search?: string;
}

/** Sélecteur au clavier, ouvert même si la liste arrive plus tard ; `free` autorise une saisie libre (« first » : avant les éléments qui lui ressemblent), `secret` : mot choisi dès qu'il est tapé, `onActive` suit l'élément surligné. */
export function pick(placeholder: string, source: PickItem[] | Promise<PickItem[]>, options: { free?: boolean | 'first'; value?: string; selected?: string; secret?: string; onActive?: (value: string) => void } = {}): Promise<string | null> {
  return new Promise((resolve, reject) => {
    let items = Array.isArray(source) ? source : [];
    let loading = !Array.isArray(source);
    const previous = document.activeElement as HTMLElement | null;
    let shown: PickItem[] = [];
    let active = 0;
    let done = false;
    const finish = (value: string | null) => {
      if (done) return;
      done = true;
      overlay.remove();
      previous?.focus?.();
      resolve(value);
    };
    const input = h('input', { type: 'text', placeholder, ariaLabel: placeholder, value: options.value ?? '', spellcheck: false });
    const list = h('div', { class: 'pick-list', role: 'listbox' });
    const box = h('div', { class: 'pick', role: 'dialog' }, input, list);
    const overlay = h('div', { class: 'overlay', onmousedown: (e: MouseEvent) => e.target === overlay && finish(null) }, box);
    const highlight = () => {
      [...list.children].forEach((c, i) => c.classList.toggle('active', i === active));
      list.children[active]?.scrollIntoView({ block: 'nearest' });
      if (shown[active]) options.onActive?.(shown[active].value);
    };
    const render = () => {
      shown = options.free && !items.length ? [] : fuzzy(input.value, items).slice(0, 100);
      // La saisie exacte reste possible quand elle ressemble à un élément.
      if (options.free && shown.length && input.value && !items.some((i) => i.label === input.value)) shown[options.free === 'first' ? 'unshift' : 'push']({ label: input.value, detail: tr`tel quel`, value: input.value });
      active = input.value ? 0 : Math.max(0, shown.findIndex((i) => i.value === options.selected));
      list.replaceChildren(
        ...shown.map((item) =>
          h('div', { class: 'pick-item', role: 'option', onmousedown: (e: MouseEvent) => (e.preventDefault(), finish(item.value)) },
            item.icon && icon(item.icon), h('span', {}, item.label), item.detail && h('small', {}, item.detail)),
        ),
        ...(loading ? [h('p', { class: 'hint' }, tr`Recherche en cours…`)] : !shown.length && !options.free ? [h('p', { class: 'hint' }, tr`Aucun résultat`)] : []),
      );
      highlight();
    };
    input.addEventListener('input', () => (options.secret && input.value.trim().toLowerCase() === options.secret ? finish(options.secret) : render()));
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      // finish() rend le focus à l'éditeur : sans cela, il recevrait aussi la touche Entrée.
      if (e.key === 'Escape' || e.key === 'Enter') e.preventDefault();
      if (e.key === 'Escape') finish(null);
      else if (e.key === 'Enter') loading || finish(shown[active]?.value ?? (options.free ? input.value : null));
      else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        if (shown.length) active = (active + (e.key === 'ArrowDown' ? 1 : -1) + shown.length) % shown.length;
        highlight();
      }
    });
    document.body.append(overlay);
    render();
    input.focus();
    // Un dossier proposé se complète ; un nom se remplace.
    if (input.value.endsWith('/')) input.setSelectionRange(input.value.length, input.value.length);
    else input.select();
    if (!Array.isArray(source)) {
      source.then((list) => {
        items = list;
        loading = false;
        if (!done) render();
      }, (e) => {
        finish(null);
        reject(e);
      });
    }
  });
}

export const ask = (label: string, value = '') => pick(label, [], { free: true, value });

export function fuzzy(query: string, items: PickItem[]): PickItem[] {
  const q = query.toLowerCase().replace(/\s+/g, '');
  if (!q) return items;
  const scored: { item: PickItem; score: number }[] = [];
  for (const item of items) {
    const score = Math.max(fuzzyScore(q, item.label) * 2, fuzzyScore(q, item.search ?? item.detail ?? ''));
    if (score > 0) scored.push({ item, score });
  }
  return scored.sort((a, b) => b.score - a.score).map((s) => s.item);
}

export function contextMenu(e: MouseEvent, items: { label: string; run: () => void }[]): void {
  e.preventDefault();
  document.querySelector('.context-menu')?.remove();
  const menu = h('div', { class: 'context-menu', role: 'menu' },
    ...items.map((i) => h('button', { role: 'menuitem', onclick: () => (close(), i.run()) }, i.label)));
  const close = () => {
    menu.remove();
    removeEventListener('mousedown', outside, true);
    removeEventListener('keydown', escape, true);
  };
  const outside = (ev: MouseEvent) => !menu.contains(ev.target as Node) && close();
  const escape = (ev: KeyboardEvent) => ev.key === 'Escape' && close();
  document.body.append(menu);
  menu.style.left = `${Math.min(e.clientX, innerWidth - menu.offsetWidth - 8)}px`;
  menu.style.top = `${Math.min(e.clientY, innerHeight - menu.offsetHeight - 8)}px`;
  addEventListener('mousedown', outside, true);
  addEventListener('keydown', escape, true);
}

/** Séparateur que l'on fait glisser. */
export function resizable(handle: HTMLElement, apply: (e: PointerEvent) => void): void {
  handle.addEventListener('pointerdown', (e) => {
    handle.setPointerCapture(e.pointerId);
    const stop = () => {
      handle.removeEventListener('pointermove', apply);
      handle.removeEventListener('pointerup', stop);
    };
    handle.addEventListener('pointermove', apply);
    handle.addEventListener('pointerup', stop);
  });
}
