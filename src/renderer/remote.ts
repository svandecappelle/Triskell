/** Dossiers ouverts sur un serveur : choix de l'hôte et du dossier, questions de ssh, perte de connexion. */
import { remoteUri } from '../shared/remote';
import { api, on } from './context';
import { attempt, h, icon, pick, type PickItem } from './ui';
import { tr } from '../shared/i18n';

export class RemoteAccess {
  /** Affiché tant que la connexion du dossier ouvert est perdue. */
  readonly banner = h('div', { class: 'remote-lost', role: 'alert', hidden: true });
  onReconnect: () => void = () => {};
  onLost: () => void = () => {};
  private progress?: HTMLElement;
  private question?: HTMLElement;

  constructor() {
    on('remote-progress', (text) => this.showProgress(text));
    on('remote-ask', ({ id, host, question }) => this.ask(id, host, question));
    on('remote-lost', ({ host, reason }) => {
      this.banner.replaceChildren(
        icon('debug-disconnect'),
        h('span', {}, tr`Connexion à ${host} perdue.${reason ? ` ${reason}` : ''}\nVotre texte non enregistré est gardé sur ce poste.`),
        h('button', { class: 'primary', onclick: () => this.onReconnect() }, tr`Se reconnecter`),
      );
      this.banner.hidden = false;
      this.onLost();
    });
  }

  opened(): void {
    this.banner.hidden = true;
  }

  private showProgress(text: string): void {
    if (!text) {
      this.progress?.remove();
      this.question?.remove();
      this.progress = this.question = undefined;
      return;
    }
    if (!this.progress) {
      const cancel = h('button', { onclick: () => void api.remoteCancel() }, tr`Annuler`);
      this.progress = h('div', { class: 'overlay' }, h('div', { class: 'dialog', role: 'dialog' }, h('p', { role: 'status' }), h('div', { class: 'actions' }, cancel)));
      this.progress.addEventListener('keydown', (e) => e.key === 'Escape' && cancel.click());
      document.body.append(this.progress);
      cancel.focus();
    }
    this.progress.querySelector('p')!.replaceChildren(icon('loading', 'codicon-modifier-spin'), ` ${text}`);
  }

  private ask(id: number, host: string, question: string): void {
    this.question?.remove();
    const answer = (value: string | null) => {
      this.question?.remove();
      this.question = undefined;
      this.progress?.querySelector('button')?.focus();
      void api.remoteAnswer(id, value);
    };
    // Première connexion à ce serveur : ssh demande de vérifier son empreinte.
    const confirm = /\(yes\/no/.test(question);
    const input = h('input', { type: 'password', autocomplete: 'off', ariaLabel: question });
    const form = h('form', {
      class: 'dialog', role: 'dialog',
      onsubmit: (e: Event) => (e.preventDefault(), answer(confirm ? 'yes' : input.value)),
      onkeydown: (e: KeyboardEvent) => e.key === 'Escape' && (e.preventDefault(), answer(null)),
    },
      h('h2', {}, confirm ? tr`Serveur inconnu : ${host}` : tr`Authentification : ${host}`),
      h('p', {}, confirm ? tr`${question.replace(/\s*Are you sure you want to continue connecting.*$/s, '')}\n\nVérifiez l’empreinte auprès de l’administrateur du serveur avant de continuer.` : question),
      !confirm && input,
      h('div', { class: 'actions' },
        h('button', { type: 'button', onclick: () => answer(null) }, tr`Annuler`),
        h('button', { type: 'submit', class: 'primary' }, confirm ? tr`Faire confiance à ce serveur` : tr`Valider`)),
    );
    this.question = h('div', { class: 'overlay' }, form);
    document.body.append(this.question);
    // Accepter une empreinte demande un geste volontaire : « Annuler » a le focus.
    (confirm ? form.querySelector('button')! : input).focus();
  }

  /** Adresse ssh:// du dossier choisi. */
  async choose(): Promise<string | null> {
    const host = (await pick(tr`Serveur : utilisateur@machine, ou un nom de ~/.ssh/config`, api.remoteHosts().then((l) => l.map((v) => ({ label: v, value: v, icon: 'remote' }))), { free: true }))?.trim();
    if (!host) return null;
    if ((await attempt(() => api.remoteConnect(host).then(() => true))) !== true) return null;
    const folder = await this.browse(host, tr`Ouvrir ce dossier`);
    // Connexion ouverte pour rien.
    if (!folder) void api.remoteCancel();
    return folder && remoteUri(host, folder);
  }

  /** Autre dossier du serveur déjà ouvert. */
  async chooseOn(host: string): Promise<string | null> {
    const folder = await this.browse(host, tr`Ajouter ce dossier`);
    return folder && remoteUri(host, folder);
  }

  private async browse(host: string, choose: string): Promise<string | null> {
    const HERE = '.';
    let path = '~';
    for (;;) {
      const at = await attempt(() => api.remoteFolders(host, path));
      if (!at) {
        // Chemin saisi introuvable : revenir au dossier de départ, ou renoncer s'il échoue aussi.
        if (path === '~') return null;
        path = '~';
        continue;
      }
      const base = at.path === '/' ? '' : at.path;
      const items: PickItem[] = [
        { label: choose, detail: at.path, value: HERE, icon: 'check' },
        ...(base ? [{ label: '..', detail: tr`dossier parent`, value: base.slice(0, base.lastIndexOf('/')) || '/', icon: 'folder' }] : []),
        ...at.names.map((n) => ({ label: n, value: `${base}/${n}`, icon: 'folder' })),
      ];
      const choice = (await pick(tr`${host} : ${at.path} (ou saisir un chemin)`, items, { free: true }))?.trim();
      if (!choice) return null;
      if (choice === HERE) return at.path;
      path = /^[/~]/.test(choice) ? choice : `${base}/${choice}`;
    }
  }
}
