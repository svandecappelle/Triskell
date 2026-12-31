/** Journal des erreurs : les messages d'erreur déjà affichés, gardés sur le poste d'un lancement à l'autre. */
import { on, workspace } from './context';
import { cleanError, closeErrors, h, iconButton, setErrorLog, toast } from './ui';
import { formatLocale, tr } from '../shared/i18n';

const KEY = 'journal';
const MAX_ENTRIES = 200;
const MAX_TEXT = 5000;

interface Entry {
  /** Dernière fois, en millisecondes. */
  time: number;
  message: string;
  /** Dossier ouvert à ce moment-là, avec son serveur. */
  folder: string;
  /** Pile d'appels d'une erreur interne à Triskell. */
  detail?: string;
  count: number;
}

const read = (): Entry[] => {
  try {
    const list = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
};

export class Journal {
  readonly element = h('div', { class: 'panel-body journal' });
  /** Erreurs arrivées depuis que le journal a été regardé. */
  unseen = 0;
  onChange: () => void = () => {};

  constructor() {
    setErrorLog((message) => this.add(message));
    // Défauts de Triskell lui-même : rien ne les montre à l'écran. Une annulation n'en est pas un.
    const internal = (e: unknown) => {
      const message = cleanError(e);
      if (!/^Cancell?ed$|ResizeObserver loop/.test(message)) this.add(tr`Erreur interne : ${message}`, e instanceof Error ? e.stack : undefined);
    };
    addEventListener('error', (e) => internal(e.error ?? e.message));
    addEventListener('unhandledrejection', (e) => internal(e.reason));
    on('remote-lost', ({ host, reason }) => this.add(tr`Connexion à ${host} perdue.${reason ? ` ${reason}` : ''}`));
  }

  private get shown(): boolean {
    return !this.element.hidden && !!this.element.offsetParent;
  }

  add(message: string, detail?: string): void {
    // Relu à chaque fois : une autre fenêtre a pu y écrire.
    const list = read();
    const folder = [workspace.remote, workspace.root].filter(Boolean).join(tr` : `);
    const text = message.slice(0, MAX_TEXT);
    const [last] = list;
    if (last?.message === text && last.folder === folder) Object.assign(last, { time: Date.now(), count: last.count + 1 });
    else list.unshift({ time: Date.now(), message: text, folder, detail: detail?.slice(0, MAX_TEXT), count: 1 });
    this.save(list.slice(0, MAX_ENTRIES));
    if (this.shown) this.render();
    else this.unseen++;
    this.onChange();
  }

  private save(list: Entry[]): void {
    try {
      localStorage.setItem(KEY, JSON.stringify(list));
    } catch {
      // Place épuisée : mieux vaut perdre une ligne du journal que déranger avec une erreur de plus.
    }
  }

  clear(): void {
    this.save([]);
    this.seen();
  }

  /** Le journal vient d'être affiché : les messages encore à l'écran y sont, et le cacheraient. */
  seen(): void {
    this.unseen = 0;
    closeErrors();
    this.render();
    this.onChange();
  }

  private text = (e: Entry) => [`${new Date(e.time).toLocaleString(formatLocale())}${e.count > 1 ? tr` (${e.count} fois)` : ''}${e.folder ? ` — ${e.folder}` : ''}`, e.message, e.detail].filter(Boolean).join('\n');

  copyAll(): void {
    void this.copy(read().map(this.text).join('\n\n'));
  }

  private async copy(text: string): Promise<void> {
    await navigator.clipboard.writeText(text);
    toast(tr`Copié`);
  }

  private render(): void {
    const list = read();
    const today = new Date().toDateString();
    this.element.replaceChildren(...(list.length ? list.map((e) => {
      const date = new Date(e.time);
      return h('div', { class: 'journal-row' },
        h('time', { title: date.toLocaleString(formatLocale()) }, date.toDateString() === today ? date.toLocaleTimeString(formatLocale()) : date.toLocaleString(formatLocale(), { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })),
        h('div', {},
          h('span', {}, e.message),
          e.count > 1 && h('small', {}, tr` ${e.count} fois`),
          e.folder && h('small', { class: 'journal-folder' }, e.folder),
          e.detail && h('details', {}, h('summary', {}, tr`Détail`), h('pre', {}, e.detail))),
        iconButton('copy', tr`Copier cette erreur`, () => void this.copy(this.text(e))));
    }) : [h('p', { class: 'hint' }, tr`Aucune erreur enregistrée.`)]));
  }
}
