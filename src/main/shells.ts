/** Shells du poste : celui des terminaux, et celui qui lit les tâches et les commandes de test. */
import { existsSync } from 'node:fs';
import type { ShellStyle } from '../shared/shell';
import { quote } from '../shared/text';
import type { Settings, Task } from '../shared/types';
import { basename, delimiter, dirname, join, native, slash, WINDOWS } from './paths';
import { type Program, program } from './spawn';
import { which } from './which';
import { tr } from '../shared/i18n';

/** Le sh livré avec Git pour Windows ; `null` s'il n'y est pas. */
export function gitShell(): string | null {
  const git = which('git');
  // git.exe est dans « cmd », « bin » ou « mingw64/bin ».
  const near = git ? [dirname(dirname(git)), dirname(dirname(dirname(git)))] : [];
  const usual = [process.env.ProgramFiles, process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Programs')].filter((d) => !!d).map((d) => join(d!, 'Git'));
  return [...near, ...usual].map((d) => join(d, 'bin', 'sh.exe')).find((p) => existsSync(p)) ?? null;
}

const powershell = () => which('powershell') ?? slash(`${process.env.SystemRoot || 'C:\\Windows'}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`);
const styleOf = (shell: string): ShellStyle => (/^(?:pwsh|powershell)(?:\.exe)?$/i.test(basename(shell)) ? 'powershell' : 'sh');

/** Terminal interactif : le réglage « shell », sinon celui du compte, ou PowerShell. */
function interactive(settings: Settings): string {
  if (settings.shell) {
    const found = which(settings.shell);
    if (!found) throw new Error(tr`Réglages : « shell » est introuvable (${settings.shell})`);
    if (/^cmd(?:\.exe)?$/i.test(basename(found))) throw new Error(tr`Réglages : « shell » doit être PowerShell ou un shell comme bash ; cmd n’est pas pris en charge`);
    return found;
  }
  return WINDOWS ? (which('pwsh') ?? powershell()) : process.env.SHELL || '/bin/bash';
}
/** Syntaxe à employer dans un terminal interactif. */
export const terminalStyle = (settings: Settings): ShellStyle => styleOf(interactive(settings));
/** Syntaxe des tâches et des commandes de test : la même pour toute l'équipe dès que Git pour Windows est là. */
export const taskStyle = (): ShellStyle => (!WINDOWS || gitShell() ? 'sh' : 'powershell');

/** PowerShell reçoit la commande encodée : rien n'y est à protéger. Le code de sortie est celui du dernier programme. */
export const encoded = (command: string) => Buffer.from(`$ProgressPreference = 'SilentlyContinue'; ${command}\n$ok = $?; if ($LASTEXITCODE) { exit $LASTEXITCODE }; if (-not $ok) { exit 1 }`, 'utf16le').toString('base64');

/**
 * Le sh de Git fait passer ses programmes avant ceux du poste, dont un Perl qui ne sait pas lancer prove.bat.
 * Rend de quoi remettre devant le Perl de l'utilisateur, s'il en a installé un complet, comme Strawberry Perl.
 */
function ownPerl(): string {
  for (const dir of (process.env.PATH ?? '').split(delimiter).map((d) => slash(d.replace(/^"|"$/g, '')))) {
    if (/^[A-Z]:\//.test(dir) && which(join(dir, 'perl')) && existsSync(join(dir, 'prove.bat'))) return `PATH=${quote(`/${dir[0].toLowerCase()}${dir.slice(2)}`)}:"$PATH"; `;
  }
  return '';
}

/** Ce qu'un terminal du poste doit lancer. */
export function terminalProgram(settings: Settings, task?: Task): Program {
  if (!task) {
    const shell = interactive(settings);
    return { file: native(shell), args: !WINDOWS ? [] : styleOf(shell) === 'sh' ? ['--login', '-i'] : ['-NoLogo'] };
  }
  if (!WINDOWS) return { file: '/bin/sh', args: ['-c', task.command] };
  if (task.argv) {
    const [command, ...args] = task.argv;
    if (!which(command)) throw new Error(tr`${command} est introuvable`);
    return program(command, args);
  }
  const sh = gitShell();
  return sh ? { file: native(sh), args: ['-c', `${ownPerl()}${task.command}`] } : { file: native(powershell()), args: ['-NoLogo', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded(task.command)] };
}
