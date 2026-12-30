import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, WINDOWS } from '../src/main/paths';
import { expect, test } from 'vitest';
import { githubRepo, releasePage, replaceAppImage } from '../src/main/release';
import { tempDir } from './fixture';

test('page de téléchargement : dépôt GitHub, serveur, adresse refusée', () => {
  expect(releasePage('owner: moi\nrepo: outil\nprovider: github\n', '1.2.0')).toBe('https://github.com/moi/outil/releases/tag/v1.2.0');
  expect(releasePage("provider: generic\nurl: 'https://paquets.example.com/triskell'\n", '1.2.0')).toBe('https://paquets.example.com/triskell');
  expect(releasePage('provider: generic\nurl: file:///etc/passwd\n', '1.2.0')).toBeNull();
  expect(releasePage('', '1.2.0')).toBeNull();
  expect(githubRepo('owner: moi\nrepo: outil\nprovider: github\nupdaterCacheDirName: x\n')).toEqual({ owner: 'moi', repo: 'outil' });
  expect(githubRepo('provider: generic\nurl: https://x.fr\n')).toBeNull();
});

test('AppImage remplacée d’un coup, et gardée si la nouvelle manque', async () => {
  const dir = tempDir('triskell-maj-');
  const current = join(dir, 'Triskell.AppImage');
  writeFileSync(current, 'ancienne');
  await expect(replaceAppImage(current, join(dir, 'absente'))).rejects.toThrow();
  expect(readFileSync(current, 'utf8')).toBe('ancienne');
  mkdirSync(join(dir, 'cache'));
  writeFileSync(join(dir, 'cache', 'neuve'), 'neuve');
  chmodSync(join(dir, 'cache', 'neuve'), 0o600);
  await replaceAppImage(current, join(dir, 'cache', 'neuve'));
  expect(readFileSync(current, 'utf8')).toBe('neuve');
  // Windows n'a pas de droit d'exécution.
  if (!WINDOWS) expect(statSync(current).mode & 0o777).toBe(0o755);
  expect(readdirSync(dir).sort()).toEqual(['Triskell.AppImage', 'cache']);
  expect(existsSync(join(dir, 'cache', 'neuve'))).toBe(true);
});
