/** Ports du serveur redirigés vers le poste, par la connexion SSH du dossier ouvert. */
import type { Forward } from '../shared/types';
import { api, workspace } from './context';
import { attempt, h, icon, pick, toast } from './ui';
import { tr } from '../shared/i18n';

const LOOPBACK = /^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\])$/;
const SILENT = tr`Rien ne répond encore sur ce port du serveur. La redirection reste en place.`;
const scheme = (target: string) => `http${/443$/.test(target) ? 's' : ''}://`;
const address = (f: Forward) => `${scheme(f.target)}localhost:${f.local}`;

export class Ports {
  readonly button = h('button', { title: tr`Ports du serveur redirigés vers ce poste`, onclick: () => void attempt(() => this.show()) });

  /** Rétablit les redirections de ce serveur après une reconnexion. */
  async refresh(): Promise<void> {
    this.render([]);
    if (workspace.remote) await attempt(async () => this.render(await api.remoteForwards()));
  }

  private render(list: Forward[]): void {
    this.button.replaceChildren(...(workspace.remote ? [icon('plug'), list.length > 2 ? tr`${list.length} ports` : list.length ? tr`Ports : ${list.map((f) => f.local).join(', ')}` : 'Ports'] : []));
  }

  async show(): Promise<void> {
    if (!workspace.remote) return void toast(tr`Les ports se redirigent depuis un dossier ouvert par SSH`);
    const list = await api.remoteForwards();
    if (!list.length) return this.add();
    const target = await pick(tr`Ports redirigés`, [
      ...list.map((f) => ({ label: `localhost:${f.local}`, detail: tr`${f.target} sur ${workspace.remote}`, value: f.target, icon: 'plug' })),
      { label: tr`Rediriger un autre port…`, value: '', icon: 'add' },
    ]);
    if (target === '') return this.add();
    const forward = list.find((f) => f.target === target);
    if (forward) await this.manage(forward);
  }

  private async manage(forward: Forward): Promise<void> {
    const url = address(forward);
    const choice = await pick(`localhost:${forward.local}`, [
      { label: tr`Ouvrir dans le navigateur`, detail: url, value: 'open', icon: 'globe' },
      { label: tr`Copier l’adresse`, value: 'copy', icon: 'copy' },
      { label: tr`Arrêter la redirection`, value: 'stop', icon: 'debug-disconnect' },
    ]);
    if (choice === 'open') window.open(url);
    if (choice === 'copy') await navigator.clipboard.writeText(url);
    if (choice === 'stop') this.render(await api.remoteUnforward(forward.target));
  }

  private async add(): Promise<void> {
    const ports = api.remotePorts().then((l) => l.map(({ port, name }) => ({ label: String(port), detail: name, value: String(port), icon: 'plug' })));
    const target = (await pick(tr`Port de ${workspace.remote} à rediriger (ou machine:port)`, ports, { free: 'first' }))?.trim();
    if (target) await this.reach(target);
  }

  /** Donne l'adresse d'un port de la machine du dossier, redirigé vers le poste si elle est distante. */
  async reach(target: string): Promise<void> {
    if (!workspace.remote) {
      const url = `${scheme(target)}${target.includes(':') ? target : `localhost:${target}`}`;
      return toast(url, 'info', { label: tr`Ouvrir`, run: () => void window.open(url) });
    }
    const { forward, answers } = await this.forward(target);
    const url = address(forward);
    toast(tr`Port ${forward.target} de ${workspace.remote} : ${url}${answers ? '' : `\n${SILENT}`}`, 'info', { label: tr`Ouvrir`, run: () => void window.open(url) });
  }

  private async forward(target: string): Promise<{ forward: Forward; answers: boolean }> {
    const result = await api.remoteForward(target);
    this.render(await api.remoteForwards());
    return result;
  }

  /** Lien cliqué dans un terminal : « localhost » y désigne le serveur. */
  async openLink(link: string): Promise<void> {
    const url = new URL(link);
    if (LOOPBACK.test(url.hostname)) {
      url.hostname = 'localhost';
      if (workspace.remote) {
        const { forward, answers } = await this.forward(url.port || (url.protocol === 'https:' ? '443' : '80'));
        url.port = String(forward.local);
        if (!answers) return toast(tr`Port ${forward.target} de ${workspace.remote} : ${SILENT}`, 'info', { label: tr`Ouvrir quand même`, run: () => void window.open(url.href) });
      }
    }
    window.open(url.href);
  }
}
