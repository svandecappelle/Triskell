import { execFile } from 'node:child_process';

/** Lancé depuis le bureau, l'IDE n'hérite pas du PATH défini dans .zshrc/.bashrc : on le demande au shell. */
export function loadShellEnv(): Promise<void> {
  const shell = process.env.SHELL;
  if (!shell || process.platform === 'win32' || process.env.TRISKELL_NO_SHELL_ENV) return Promise.resolve();
  const mark = '__TRISKELL_ENV__';
  return new Promise((resolve) => {
    const child = execFile(
      shell,
      ['-ilc', `printf ${mark}; env -0; printf ${mark}`],
      { timeout: 6000, maxBuffer: 4 << 20, env: { ...process.env, DISABLE_AUTO_UPDATE: 'true' } },
      (_err, stdout) => {
        const body = String(stdout).split(mark)[1];
        for (const pair of body?.split('\0') ?? []) {
          const eq = pair.indexOf('=');
          if (eq > 0 && !/^(SHLVL|PWD|OLDPWD|_)$/.test(pair.slice(0, eq))) process.env[pair.slice(0, eq)] = pair.slice(eq + 1);
        }
        resolve();
      },
    );
    child.stdin?.end();
  });
}
