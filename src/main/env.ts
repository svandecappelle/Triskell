import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';

const MARK = '__TRISKELL_ENV__';
/** Propres à la session où le shell a tourné. */
const SESSION = /^(SHLVL|PWD|OLDPWD|_|TERM|SSH_TTY|GPG_TTY|TTY)$/;

/** Sans `-c` dans `flags`, la commande passe par l'entrée : un autre shell lancé par « exec » la reçoit aussi. */
function ask(shell: string, flags: string, base: Record<string, string> = {}): Promise<Record<string, string> | null> {
  return new Promise((resolve) => {
    // Détaché du terminal d'où l'IDE est lancé : un shell interactif en arrière-plan s'y bloquerait.
    const command = `printf ${MARK}; env -0; printf ${MARK}`;
    const inline = flags.includes('c');
    const child = spawn(shell, inline ? [flags, command] : [flags], {
      detached: true,
      stdio: [inline ? 'ignore' : 'pipe', 'pipe', 'ignore'],
      env: { ...process.env, ...base, DISABLE_AUTO_UPDATE: 'true' },
    });
    // Le shell peut finir sans rien lire.
    child.stdin?.on('error', () => {}).end(`${command}\n`);
    let text = '';
    const finish = () => {
      clearTimeout(timer);
      child.stdout!.destroy();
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
    child.stdout!.setEncoding('utf8').on('data', (d) => {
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
  // Le premier shell a pu définir des variables avant (/etc/profile) : le second en hérite, comme dans un vrai terminal.
  const base = (await ask(shell, '-il')) ?? {};
  const others = [['zsh', '.zshrc'], ['fish', '.config/fish/config.fish'], ['bash', '.bashrc']]
    .filter(([name, rc]) => name !== basename(shell) && existsSync(join(home, rc)))
    .flatMap(([name]) => ['/bin', '/usr/bin', '/usr/local/bin'].map((d) => join(d, name)).filter((p) => existsSync(p)).slice(0, 1));
  for (const other of others) {
    const env = await ask(other, '-ilc', base);
    if (env) return { ...base, ...env };
  }
  return ask(shell, '-ic');
}

/** Lancé depuis le bureau ou par SSH, l'IDE n'hérite pas du PATH défini dans .zshrc/.bashrc : on le demande au shell. */
export async function loadShellEnv(): Promise<void> {
  const shell = process.env.SHELL;
  if (!shell || process.platform === 'win32' || process.env.TRISKELL_NO_SHELL_ENV) return;
  Object.assign(process.env, await shellEnv(shell));
}
