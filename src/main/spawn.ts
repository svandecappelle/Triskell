/** Lancement et arrêt des programmes, avec ce que Windows a de particulier. */
import { type ChildProcess, spawn as start, type SpawnOptions, spawnSync } from 'node:child_process';
import { isAbsolute, native, WINDOWS } from './paths';
import { which } from './which';
import { tr } from '../shared/i18n';

export interface Program {
  file: string;
  args: string[];
  /** Les arguments sont déjà protégés, à transmettre tels quels. */
  verbatim?: boolean;
}

/**
 * Windows ne lance directement que des .exe. Les outils installés en .bat ou .cmd (npm, prove, perltidy…) passent par cmd,
 * dont chaque caractère spécial doit être annulé : sinon un argument pourrait lancer une commande.
 */
export function batch(file: string, args: string[], shell = process.env.ComSpec || 'cmd.exe'): Program {
  const escape = (s: string) => s.replace(/[()\][%!^"`<>&|;, *?]/g, '^$&');
  const word = (s: string) => escape(`"${s.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, '$1$1')}"`);
  if (args.some((a) => /[\r\n]/.test(a))) throw new Error(tr`${file} ne peut pas recevoir un texte de plusieurs lignes`);
  const line = [escape(file.replaceAll('/', '\\')), ...args.map(word)].join(' ');
  return { file: shell, args: ['/d', '/s', '/c', `"${line}"`], verbatim: true };
}

/** Programme à lancer pour cette commande. */
export function program(command: string, args: string[]): Program {
  if (!WINDOWS) return { file: command, args };
  const file = isAbsolute(command) ? command : (which(command) ?? command);
  return /\.(?:bat|cmd)$/i.test(file) ? batch(file, args) : { file: native(file), args };
}

/** Comme celui de Node.js. Sous Windows, sans fenêtre de console qui s'ouvre. */
export function spawn(command: string, args: string[], options: SpawnOptions): ChildProcess {
  if (!WINDOWS) return start(command, args, options);
  const p = program(command, args);
  return start(p.file, p.args, { ...options, cwd: options.cwd && native(String(options.cwd)), detached: false, windowsHide: true, windowsVerbatimArguments: p.verbatim });
}

/** Arrête un programme et, sous Windows où rien ne les prévient, ceux qu'il a lancés. */
export function stopTree(child: ChildProcess, signal: NodeJS.Signals = 'SIGTERM'): void {
  if (!WINDOWS) return void child.kill(signal);
  if (!child.pid || child.exitCode !== null || child.signalCode) return;
  // Attendu : au moment de quitter l'application, un arrêt lancé en arrière-plan n'aurait pas lieu.
  const { status } = spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore', timeout: 5000 });
  if (status !== 0) child.kill();
}
