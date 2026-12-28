/** Ce qui, dans la mise à jour, ne dépend pas d'Electron. */
import { chmod, copyFile, rename, rm } from 'node:fs/promises';

const fieldOf = (config: string, name: string) => new RegExp(`^${name}:\\s*['"]?([^'"\\r\\n]+?)['"]?\\s*$`, 'm').exec(config)?.[1];

/** Dépôt GitHub des versions, d'après l'adresse inscrite dans le paquet. `host` et `protocol` : essais, ou GitHub d'entreprise. */
export function githubRepo(config: string): { owner: string; repo: string; host?: string; protocol?: 'http' | 'https' } | null {
  const [owner, repo, host, protocol] = ['owner', 'repo', 'host', 'protocol'].map((n) => fieldOf(config, n));
  if (fieldOf(config, 'provider') !== 'github' || !owner || !repo) return null;
  return { owner, repo, ...(host ? { host } : {}), ...(protocol === 'http' ? { protocol } : {}) };
}

/** Page où télécharger une version, d'après l'adresse inscrite dans le paquet. */
export function releasePage(config: string, version: string): string | null {
  const github = githubRepo(config);
  const page = github ? `https://github.com/${github.owner}/${github.repo}/releases/tag/v${version}` : fieldOf(config, 'url');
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
