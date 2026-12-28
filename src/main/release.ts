/** Ce qui, dans la mise à jour, ne dépend pas d'Electron. */
import { chmod, copyFile, rename, rm } from 'node:fs/promises';

/** Page où télécharger une version, d'après l'adresse inscrite dans le paquet. */
export function releasePage(config: string, version: string): string | null {
  const field = (name: string) => new RegExp(`^${name}:\\s*['"]?([^'"\\r\\n]+?)['"]?\\s*$`, 'm').exec(config)?.[1];
  const page = field('provider') === 'github' ? `https://github.com/${field('owner')}/${field('repo')}/releases/tag/v${version}` : field('url');
  return page && /^https?:\/\//.test(page) ? page : null;
}

/** Remplace l'AppImage d'un coup : à tout moment, l'ancienne ou la nouvelle est en place, jamais un fichier incomplet. */
export async function replaceAppImage(current: string, downloaded: string): Promise<void> {
  const next = `${current}.nouvelle`;
  try {
    await copyFile(downloaded, next);
    await chmod(next, 0o755);
    await rename(next, current);
  } catch (e) {
    await rm(next, { force: true });
    throw e;
  }
}
