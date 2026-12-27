/**
 * Chemins de Triskell : toujours avec des « / », même sous Windows (« C:/projet/main.go »), où Node.js et le système les acceptent.
 * L'interface, Git et un serveur Linux parlent ainsi la même langue. À employer à la place de node:path.
 */
import { realpathSync } from 'node:fs';
import { homedir as systemHome, tmpdir as systemTemp } from 'node:os';
import path from 'node:path';
import * as url from 'node:url';

export const WINDOWS = process.platform === 'win32';

/** « c:\a » et « C:\a » désignent le même fichier : une seule écriture, pour pouvoir comparer. */
export const slashed = (p: string) => p.replaceAll('\\', '/').replace(/^[a-z]:/, (d) => d.toUpperCase());

/** Fonctions de chemin d'un système ; exportée pour essayer celles de Windows ailleurs. */
export function pathsOf(windows: boolean) {
  const own = windows ? path.win32 : path.posix;
  const slash = windows ? slashed : (p: string) => p;
  return {
    slash,
    join: (...parts: string[]) => slash(own.join(...parts)),
    resolve: (...parts: string[]) => slash(own.resolve(...parts)),
    normalize: (p: string) => slash(own.normalize(p)),
    dirname: (p: string) => slash(own.dirname(p)),
    basename: (p: string, end?: string) => own.basename(p, end),
    relative: (from: string, to: string) => slash(own.relative(from, to)),
    isAbsolute: (p: string) => own.isAbsolute(p),
  };
}
export const { slash, join, resolve, normalize, dirname, basename, relative, isAbsolute } = pathsOf(WINDOWS);
/** Les chemins ont des « / » : les motifs aussi. */
export const matchesGlob = path.posix.matchesGlob;
export const { delimiter } = path;

/** Forme attendue par les rares fonctions de Windows qui refusent « / ». */
export const native = (p: string) => (WINDOWS ? p.replaceAll('/', '\\') : p);

export const homedir = () => slash(systemHome());
export const tmpdir = () => slash(systemTemp());
/** Chemin réel, avec la casse et les noms longs du disque sous Windows. Un lecteur réseau garde sa lettre : bien des outils refusent « \\\\serveur\\partage ». */
export function realpath(p: string): string {
  const real = slash(WINDOWS ? realpathSync.native(p) : realpathSync(p));
  return WINDOWS && real.startsWith('//') && /^[a-z]:/i.test(p) ? resolve(p) : real;
}
export const fileURLToPath = (uri: string) => slash(url.fileURLToPath(uri));
export const pathToFileURL = url.pathToFileURL;

/** Dossiers propres à Triskell : ceux de XDG, ou de Windows. */
const local = () => (WINDOWS && process.env.LOCALAPPDATA) || '';
export const cacheDir = () => (!process.env.XDG_CACHE_HOME && local() ? join(local(), 'triskell', 'cache') : join(process.env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'triskell'));
export const dataDir = () => join(process.env.XDG_DATA_HOME || local() || join(homedir(), '.local', 'share'), 'triskell');
export const configDir = () => join(process.env.XDG_CONFIG_HOME || (WINDOWS && process.env.APPDATA) || join(homedir(), '.config'), 'triskell');

/** Nom d'un exécutable de ce système. */
export const exe = (name: string) => (WINDOWS ? `${name}.exe` : name);
/** Programmes d'un environnement virtuel Python. */
export const venvBin = (dir: string, name: string) => join(dir, WINDOWS ? 'Scripts' : 'bin', exe(name));
