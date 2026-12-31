import type { ToolStatus } from '../shared/types';
import { activeFolder, api, named } from './context';
import { attempt, h, icon, iconButton, toast } from './ui';
import { tr } from '../shared/i18n';

const LANGUAGES = { go: 'Go', python: 'Python', perl: 'Perl' };

export class ToolsView {
  readonly element: HTMLElement;
  onInstalled: () => void = () => {};
  onInstalling: () => void = () => {};
  /** Avec plusieurs projets, chacun peut avoir ses outils : on montre ceux du fichier affiché. */
  private readonly title = h('h2', {}, tr`Outils de langage`);
  private readonly list = h('div', { class: 'scroll' });
  private busy = '';

  constructor() {
    this.element = h('section', { class: 'view' }, h('header', {}, this.title, iconButton('refresh', tr`Actualiser`, () => void this.refresh())), this.list);
  }

  async refresh(): Promise<void> {
    const tools = (await attempt(() => api.toolStatus(activeFolder()?.root))) ?? [];
    const missing = tools.filter((t) => !t.path && t.installable);
    this.title.textContent = activeFolder() ? named(activeFolder().root, tr`outils de langage`).replace(/^o/, 'O') : tr`Outils de langage`;
    this.list.replaceChildren(
      ...(missing.length > 1 ? [h('div', { class: 'form' }, h('button', { class: 'primary', disabled: !!this.busy, onclick: () => void this.install(missing) }, tr`Installer les ${missing.length} outils manquants`))] : []),
      ...[...Map.groupBy(tools, (t) => t.language)].flatMap(([language, list]) => [h('div', { class: 'group' }, LANGUAGES[language]), ...list.map((t) => this.row(t))]),
      h('p', { class: 'hint' }, tr`Vérification, complétion et navigation sont intégrées pour les trois langages, sans rien installer. En Go, gopls ajoute d’autres corrections rapides et le renommage des paquets. Les autres outils sont installés dans un dossier propre à Triskell, sans modifier votre système.`),
    );
  }

  private row(t: ToolStatus): HTMLElement {
    return h('div', { class: 'tool' },
      icon(t.path ? 'pass' : 'circle-slash', t.path ? 't-passed' : 't-skipped'),
      h('div', {}, h('strong', {}, t.label), h('small', {}, t.purpose), h('small', { class: 'path', title: t.path ?? '' }, t.path ?? tr`Introuvable`)),
      t.installable && !t.path && h('button', { disabled: !!this.busy, onclick: () => void this.install([t]) }, this.busy === t.id ? tr`Installation…` : tr`Installer`));
  }

  private async install(tools: ToolStatus[]): Promise<void> {
    this.onInstalling();
    for (const t of tools) {
      this.busy = t.id;
      await this.refresh();
      await attempt(async () => {
        await api.installTool(t.id);
        toast(tr`${t.label} est installé`);
      });
    }
    this.busy = '';
    await this.refresh();
    this.onInstalled();
  }
}
