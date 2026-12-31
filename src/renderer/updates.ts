/** Avis de mise à jour : un bouton de la barre d'état, et la fenêtre qu'il ouvre. */
import type { UpdateState } from '../shared/types';
import { api, on } from './context';
import { attempt, h, icon, toast } from './ui';
import { formatLocale, tr } from '../shared/i18n';

/** GitHub donne les nouveautés en HTML, un fichier en Markdown : dans les deux cas, seul le texte est montré. */
function plain(notes: string): string {
  if (!/<\w+[^>]*>/.test(notes)) return notes.replace(/^#+ */gm, '').trim();
  const page = new DOMParser().parseFromString(notes, 'text/html');
  for (const li of page.querySelectorAll('li')) li.prepend('- ');
  return page.body.textContent.replace(/\n{3,}/g, '\n\n').trim();
}

export class Updates {
  readonly button = h('button', { class: 'update', onclick: () => this.open() });
  private state?: UpdateState;
  private overlay?: HTMLElement;
  private readonly body = h('div', { class: 'dialog update-dialog', role: 'dialog', ariaLabel: tr`Mise à jour`, tabIndex: -1, onkeydown: (e: KeyboardEvent) => {
    e.stopPropagation();
    if (e.key === 'Escape') this.close();
  } });

  constructor() {
    on('update', (state) => this.show(state));
    void attempt(async () => this.show(await api.updateState()));
  }

  /** Demandé depuis le menu : répond même quand il n'y a rien de nouveau. */
  async check(): Promise<void> {
    const { status, current } = await api.updateCheck();
    if (status === 'none') toast(tr`Triskell ${current} est la dernière version.`);
    else this.open();
  }

  private show(state: UpdateState): void {
    const before = this.state?.status;
    this.state = state;
    const { status, next, percent } = state;
    const [name, text] = {
      none: ['', ''],
      available: ['cloud-download', `Triskell ${next?.version}`],
      downloading: ['cloud-download', tr`${percent} %`],
      ready: ['debug-restart', tr`Triskell ${next?.version} prêt`],
      installing: ['loading', tr`Installation…`],
    }[status];
    this.button.replaceChildren(...(text ? [icon(name, status === 'installing' ? 'codicon-modifier-spin' : ''), text] : []));
    this.button.title = status === 'ready' ? tr`Redémarrer pour mettre à jour` : tr`Nouvelle version de Triskell`;
    if (status === 'none') this.close();
    // Fenêtre fermée pendant le téléchargement : la fin ne doit pas passer inaperçue.
    if (status === 'ready' && before === 'downloading' && !this.overlay) toast(tr`Triskell ${next!.version} est téléchargé.`, 'info', { label: tr`Voir`, run: () => this.open() });
    if (this.overlay) this.render(before !== status);
  }

  private open(): void {
    if (this.overlay || !this.state?.next) return;
    this.overlay = h('div', { class: 'overlay', onmousedown: (e: MouseEvent) => e.target === this.overlay && this.close() }, this.body);
    document.body.append(this.overlay);
    this.render(true);
  }

  private close(): void {
    this.overlay?.remove();
    this.overlay = undefined;
  }

  private render(focus: boolean): void {
    const { status, current, next, automatic, needsPassword, closesToInstall, percent } = this.state!;
    if (!next) return;
    const later = h('button', { onclick: () => this.close() }, tr`Plus tard`);
    const main = (label: string, run: () => Promise<void>) => h('button', { class: 'primary', onclick: () => void attempt(run) }, label);
    const actions = {
      none: [],
      available: [
        h('button', { onclick: () => void attempt(() => api.updateSkip()) }, tr`Ignorer cette version`), later,
        automatic ? main(tr`Télécharger`, () => api.updateDownload()) : main(tr`Ouvrir la page de téléchargement`, async () => (await api.updatePage(), this.close())),
      ],
      downloading: [h('button', { onclick: () => void attempt(() => api.updateCancel()) }, tr`Annuler`), h('button', { class: 'primary', onclick: () => this.close() }, tr`Continuer à travailler`)],
      ready: [later, main(tr`Redémarrer et mettre à jour`, () => api.updateInstall())],
      installing: [],
    }[status];
    const about = {
      none: '',
      available: automatic ? '' : tr`Cette installation ne peut pas se remplacer elle-même : la nouvelle version est à installer à la main.`,
      downloading: tr`Téléchargement : ${percent} %`,
      ready: tr`Vos onglets et vos textes non enregistrés reviendront. Les terminaux, tests et débogages en cours seront arrêtés.${needsPassword ? tr` Le mot de passe administrateur sera demandé.` : ''}`,
      installing: tr`Installation en cours…`,
    }[status];
    const day = next.date && new Date(next.date).toLocaleDateString(formatLocale(), { dateStyle: 'long' });
    const notes = plain(next.notes);
    this.body.replaceChildren(
      h('h2', {}, `Triskell ${next.version}`),
      h('p', {}, tr`${day ? tr`Publié le ${day}. ` : ''}Vous avez la version ${current}.`),
      notes && h('div', { class: 'update-notes', tabIndex: 0 }, notes),
      status === 'downloading' ? h('progress', { max: 100, value: percent, ariaLabel: tr`Téléchargement` }) : '',
      about && h('p', {}, about),
      status === 'ready' && closesToInstall ? h('p', {}, tr`Triskell se fermera pendant l’installation, puis se rouvrira tout seul. Windows peut demander une autorisation.`) : '',
      h('div', { class: 'actions' }, ...actions),
    );
    if (focus) (this.body.querySelector<HTMLElement>('.primary') ?? this.body).focus();
  }
}
