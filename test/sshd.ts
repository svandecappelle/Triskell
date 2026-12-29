/** Serveur SSH privé, sur 127.0.0.1, avec ses propres clés et dossiers : rien du vrai compte n'est lu ni modifié. */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { createServer, connect } from 'node:net';
import { delimiter, dirname, join } from 'node:path';
import { DEBUG_PYTHON, PYTEST_PATH, tempDir, until } from './fixture';
import { DEFAULTS } from '../src/main/settings';
import { resolveTool, toolsDir } from '../src/main/tools';

const SSHD = '/usr/sbin/sshd';
export const canServe = existsSync(SSHD) && existsSync('/usr/bin/ssh');
export const PASSPHRASE = 'phrase "secrète"';

export interface Server {
  /** Variables à donner à Triskell : le programme ssh y est limité à ce serveur. */
  env: Record<string, string>;
  /** Dossier personnel vu par les sessions. */
  home: string;
  cache: string;
  /** Coupe toutes les connexions, puis accepte de nouveau. */
  cut(): void;
  stop(): void;
}

const freePort = () => new Promise<number>((resolve) => {
  const s = createServer().listen(0, '127.0.0.1', () => {
    const { port } = s.address() as { port: number };
    s.close(() => resolve(port));
  });
});

export async function startServer(): Promise<Server> {
  const dir = tempDir('triskell-sshd-');
  chmodSync(dir, 0o700);
  const key = (name: string, phrase = '') => execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', phrase, '-f', join(dir, name)]);
  key('hote');
  key('cle');
  key('protegee', PASSPHRASE);
  execFileSync('sh', ['-c', 'cat cle.pub protegee.pub > autorisees'], { cwd: dir });
  const port = await freePort();
  const home = join(dir, 'home');
  const cache = join(dir, 'cache');
  mkdirSync(join(home, '.config', 'triskell'), { recursive: true });
  writeFileSync(join(home, '.config', 'triskell', 'settings.json'), JSON.stringify({ theme: 'nord', tools: { python: DEBUG_PYTHON } }));
  // Le fichier de démarrage affiche du texte : l'agent doit le supporter.
  // Sur les machines de GitHub, /usr/share est ouvert à tous : sans ce réglage d'Ubuntu, zsh s'en inquiète et attend une réponse.
  writeFileSync(join(home, '.zshenv'), 'skip_global_compinit=1\necho bienvenue\n');
  writeFileSync(join(home, '.bashrc'), 'echo bienvenue\n');
  // Go n'est connu que du shell où .bash_profile envoie l'utilisateur, comme sur un serveur où l'on ne peut pas changer de shell.
  const goDir = dirname(resolveTool('go', DEFAULTS, null) ?? '/absent/go');
  if (existsSync('/bin/zsh')) {
    writeFileSync(join(home, '.bash_profile'), 'exec /bin/zsh -l\n');
    writeFileSync(join(home, '.zshrc'), `export PATH='${goDir}':$PATH\n`);
  } else writeFileSync(join(home, '.bash_profile'), `export PATH='${goDir}':$PATH\n`);
  // Sans le Go ni le Node.js du poste, développeur ou CI : Triskell envoie son Node.js. Les dossiers du système restent, même s'ils en contiennent un.
  const system = (d: string) => /^\/(usr\/)?bin$/.test(d);
  const path = (process.env.PATH ?? '').split(delimiter).filter((d) => d.startsWith('/') && !d.includes('/.nvm/') && !d.includes('node_modules') && (system(d) || !['go', 'node'].some((tool) => existsSync(join(d, tool)))) && !/\s/.test(d)).join(delimiter);
  const variables = {
    HOME: home, XDG_CONFIG_HOME: join(home, '.config'), XDG_DATA_HOME: join(home, '.local/share'), XDG_CACHE_HOME: cache, SHELL: '/bin/bash', PATH: path,
    TMPDIR: dir, TRISKELL_TOOLS: toolsDir(), PYTHONPATH: PYTEST_PATH, GOFLAGS: '-mod=mod', GOCACHE: process.env.GOCACHE ?? execFileSync('go', ['env', 'GOCACHE'], { encoding: 'utf8' }).trim(),
  };
  writeFileSync(join(dir, 'sshd_config'), [
    `Port ${port}`, 'ListenAddress 127.0.0.1', `HostKey ${dir}/hote`, `AuthorizedKeysFile ${dir}/autorisees`, `PidFile ${dir}/pid`, 'LogLevel VERBOSE',
    'StrictModes no', 'UsePAM no', 'PasswordAuthentication no', 'KbdInteractiveAuthentication no',
    `SetEnv ${Object.entries(variables).map(([k, v]) => `${k}=${v}`).join(' ')}`, '',
  ].join('\n'));

  const common = `  HostName 127.0.0.1\n  Port ${port}\n  IdentitiesOnly yes\n  IdentityAgent none\n`;
  mkdirSync(join(dir, 'poste', '.ssh'), { recursive: true });
  writeFileSync(join(dir, 'poste', '.ssh', 'config'), [
    `Host essai\n${common}  IdentityFile ${dir}/cle\n  UserKnownHostsFile ${dir}/connus\n  StrictHostKeyChecking accept-new\n`,
    `Host protege\n${common}  IdentityFile ${dir}/protegee\n  UserKnownHostsFile ${dir}/vide\n  StrictHostKeyChecking ask\n`,
    'Host ferme\n  HostName 127.0.0.1\n  Port 1\n',
    'Host *.interne\n  User personne\n',
  ].join('\n'));
  mkdirSync(join(dir, 'bin'));
  // ssh lit ~/.ssh du vrai compte quel que soit HOME : on lui impose ce fichier.
  writeFileSync(join(dir, 'bin', 'ssh'), `#!/bin/sh\nexec /usr/bin/ssh -F '${dir}/poste/.ssh/config' "$@"\n`, { mode: 0o755 });

  let daemon: ChildProcess;
  const start = () => (daemon = spawn(SSHD, ['-D', '-f', join(dir, 'sshd_config'), '-E', join(dir, 'journal')], { stdio: 'ignore' }));
  /** sshd garde un processus privilégié et un autre par connexion ; les deux tiennent la prise réseau. */
  const sessions = (parent = daemon.pid!): number[] =>
    execFileSync('sh', ['-c', `ps -o pid=,comm= --ppid ${parent} || true`], { encoding: 'utf8' })
      .split('\n').filter((l) => l.includes('sshd')).map((l) => parseInt(l)).flatMap((pid) => [pid, ...sessions(pid)]);
  const kill = () => {
    for (const pid of sessions()) process.kill(pid, 'SIGKILL');
    daemon.kill();
  };
  start();
  await until(() => new Promise<boolean>((resolve) => {
    const s = connect(port, '127.0.0.1').on('connect', () => (s.destroy(), resolve(true))).on('error', () => resolve(false));
  }), 'serveur SSH');
  return {
    env: { PATH: `${join(dir, 'bin')}:${process.env.PATH}`, HOME: join(dir, 'poste') },
    home,
    cache,
    cut() {
      kill();
      start();
    },
    stop: kill,
  };
}
