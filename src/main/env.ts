import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';

const MARK = '__TRISKELL_ENV__';
/** Propres à la session où le shell a tourné. */
const SESSION = /^(SHLVL|PWD|OLDPWD|_|TERM|SSH_TTY|GPG_TTY|TTY)$/;

function ask(shell: string, flags: string): Promise<Record<string, string> | null> {
  return new Promise((resolve) => {
    // Détaché du terminal d'où l'IDE est lancé : un shell interactif en arrière-plan s'y bloquerait.
    const child = spawn(shell, [flags, `printf ${MARK}; env -0; printf ${MARK}`], {
      detached: true,
      stdio: ['ignore', 'pipe', 'ignore'],
      env: { ...process.env, DISABLE_AUTO_UPDATE: 'true' },
    });
    let text = '';
    const finish = () => {
      clearTimeout(timer);
      child.stdout.destroy();
      const body = text.split(MARK)[1];
      if (!body) return resolve(null);
      const pairs = body.split('\0').map((p) => [p.slice(0, p.indexOf('=')), p.slice(p.indexOf('=') + 1)]);
      resolve(Object.fromEntries(pairs.filter(([k]) => k && !SESSION.test(k))));
    };
    const timer = setTimeout(() => {
      try {
        process.kill(-child.pid!, 'SIGKILL');
      } catch {
        // Déjà terminé.
      }
      finish();
    }, 8000);
    child.stdout.setEncoding('utf8').on('data', (d) => {
      text += d;
      // Un programme laissé en arrière-plan par le shell peut garder la sortie ouverte.
      if (text.split(MARK).length > 2) finish();
    });
    child.on('error', finish);
    child.on('close', finish);
  });
}

/** Variables du shell de l'utilisateur ; `null` si aucun n'a répondu. */
export async function shellEnv(shell: string, home = homedir()): Promise<Record<string, string> | null> {
  const found = await ask(shell, '-ilc');
  if (found) return found;
  // « exec zsh -l » dans .bash_profile, faute de pouvoir changer de shell, fait perdre la commande : s'adresser au shell réellement utilisé.
  const others = [['zsh', '.zshrc'], ['fish', '.config/fish/config.fish'], ['bash', '.bashrc']]
    .filter(([name, rc]) => name !== basename(shell) && existsSync(join(home, rc)))
    .flatMap(([name]) => ['/bin', '/usr/bin', '/usr/local/bin'].map((d) => join(d, name)).filter((p) => existsSync(p)).slice(0, 1));
  for (const other of others) {
    const env = await ask(other, '-ilc');
    if (env) return env;
  }
  return ask(shell, '-ic');
}

/** Lancé depuis le bureau ou par SSH, l'IDE n'hérite pas du PATH défini dans .zshrc/.bashrc : on le demande au shell. */
export async function loadShellEnv(): Promise<void> {
  const shell = process.env.SHELL;
  if (!shell || process.platform === 'win32' || process.env.TRISKELL_NO_SHELL_ENV) return;
  Object.assign(process.env, await shellEnv(shell));
}
