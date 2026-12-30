/** Environnement du shell, selon la façon dont ses fichiers de démarrage sont écrits. */
import { existsSync, writeFileSync } from 'node:fs';
import { join, WINDOWS } from '../src/main/paths';
import { afterEach, expect, test, vi } from 'vitest';
import { shellEnv } from '../src/main/env';
import { tempDir } from './fixture';

afterEach(() => vi.unstubAllEnvs());
const home = (files: Record<string, string>) => {
  const dir = tempDir('triskell-shell-');
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  vi.stubEnv('HOME', dir);
  vi.stubEnv('ZDOTDIR', undefined);
  return dir;
};

// Sous Windows, l'environnement ne vient jamais d'un shell.
test.skipIf(WINDOWS)('fichiers ordinaires, bavards ; ce qui est propre à la session est écarté', async () => {
  const dir = home({ '.bash_profile': 'echo bonjour\nexport ESSAI="a=b\nc"\nexport TERM=autre\n' });
  const env = await shellEnv('/bin/bash', dir);
  expect(env!.ESSAI).toBe('a=b\nc');
  expect(env).not.toHaveProperty('TERM');
  expect(env).not.toHaveProperty('PWD');
});

test.skipIf(!existsSync('/bin/zsh'))('« exec zsh -l » dans .bash_profile : l’environnement vient de zsh', async () => {
  const dir = home({ '.bash_profile': 'exec /bin/zsh -l\n', '.bashrc': 'export ESSAI=bash\n', '.zshrc': 'export ESSAI=zsh\n' });
  expect((await shellEnv('/bin/bash', dir))!.ESSAI).toBe('zsh');
});

test.skipIf(!existsSync('/bin/zsh'))('« exec zsh -l » : ce que bash a défini avant est gardé, zsh a le dernier mot', async () => {
  const dir = home({ '.bash_profile': 'export AVANT=bash COMMUN=bash\nexec /bin/zsh -l\n', '.zshrc': 'export COMMUN=zsh APRES=zsh\n' });
  expect(await shellEnv('/bin/bash', dir)).toMatchObject({ AVANT: 'bash', COMMUN: 'zsh', APRES: 'zsh' });
});

test.skipIf(WINDOWS)('commande perdue sans autre shell connu : .bashrc sert à défaut ; shell absent sans blocage', async () => {
  const dir = home({ '.bash_profile': 'exit 0\n', '.bashrc': 'export ESSAI=bash\n' });
  expect((await shellEnv('/bin/bash', dir))!.ESSAI).toBe('bash');
  const empty = home({});
  expect(await shellEnv('/absent/shell', empty)).toBeNull();
});
