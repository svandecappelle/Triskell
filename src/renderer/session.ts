/** Enregistre la session du dossier ouvert au fil de l'eau, et la rétablit à son ouverture. */
import { api, titleOf, workspace } from './context';
import type { EditorArea } from './editor';
import { cleanError, toast } from './ui';
import { tr } from '../shared/i18n';

const DELAY = 700;

export class SessionKeeper {
  /** Dossier suivi ; vide pendant une ouverture, où les onglets sont incomplets. */
  private root = '';
  private timer?: number;
  private failed = false;

  constructor(private readonly editors: EditorArea) {
    // Sans repousser l'échéance : une frappe continue est sauvegardée elle aussi.
    editors.onSession = () => {
      if (this.root) this.timer ??= window.setTimeout(() => void this.save(), DELAY);
    };
  }

  /** Vrai si tout ce qui est à l'écran sera retrouvé. */
  async save(): Promise<boolean> {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (!this.root) return !this.editors.dirtyCount;
    try {
      await api.sessionSave(this.root, this.editors.session());
      this.failed = false;
      return true;
    } catch (e) {
      if (!this.failed) toast(tr`Session non sauvegardée : ${cleanError(e)}`, 'error');
      this.failed = true;
      return false;
    }
  }

  pause(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.root = '';
  }

  async restore(): Promise<void> {
    const session = await api.sessionLoad();
    const recovered = session ? await this.editors.restore(session) : [];
    this.root = workspace.root;
    if (recovered.length) toast(tr`Modifications non enregistrées retrouvées : ${recovered.map(titleOf).join(', ')}`);
  }
}
