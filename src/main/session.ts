/** Session de chaque dossier : un fichier par dossier, hors du projet. */
import { createHash } from 'node:crypto';
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Session } from '../shared/types';

export class Sessions {
  private queue: Promise<void> = Promise.resolve();

  constructor(private readonly dir: string) {}

  private path = (root: string) => join(this.dir, `${createHash('sha256').update(root).digest('hex').slice(0, 32)}.json`);

  /** Une écriture à la fois ; un arrêt brutal laisse toujours une session entière. */
  save(root: string, session: Session): Promise<void> {
    const write = async () => {
      const path = this.path(root);
      await mkdir(this.dir, { recursive: true, mode: 0o700 });
      // Le texte non enregistré peut contenir des secrets : lisible par l'utilisateur seul.
      await writeFile(`${path}.new`, JSON.stringify({ root, ...session }), { mode: 0o600 });
      await chmod(`${path}.new`, 0o600);
      await rename(`${path}.new`, path);
    };
    const done = this.queue.then(write);
    this.queue = done.catch(() => {});
    return done;
  }

  async load(root: string): Promise<Session | null> {
    await this.queue;
    try {
      const s = JSON.parse(await readFile(this.path(root), 'utf8'));
      return Array.isArray(s.tabs) && Array.isArray(s.breakpoints) ? s : null;
    } catch {
      return null; // premier passage dans ce dossier
    }
  }
}
