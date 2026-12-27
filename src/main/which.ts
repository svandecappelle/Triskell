/** Recherche d'un programme dans le PATH. */
import { accessSync, constants, readlinkSync, statSync } from 'node:fs';
import { delimiter, join, slash, WINDOWS } from './paths';

/** « python » et « python3 » de Windows qui ne font qu'ouvrir sa boutique, tant que Python n'est pas installé. */
function storeStub(path: string): boolean {
  if (!/\/Microsoft\/WindowsApps\//i.test(path)) return false;
  try {
    return /AppInstallerPythonRedirector/i.test(readlinkSync(path));
  } catch {
    return false;
  }
}

export function executable(path: string): boolean {
  try {
    if (WINDOWS && storeStub(path)) return false;
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** Ce chemin, avec l'extension qui en fait un programme sous Windows. */
function program(path: string): string | null {
  // Sans extension, c'est souvent le script Unix du même outil, que Windows ne sait pas lancer.
  if (!WINDOWS || /\.(?:exe|com|bat|cmd)$/i.test(path)) return executable(path) ? path : null;
  return ['.exe', '.com', '.bat', '.cmd'].map((end) => path + end).find(executable) ?? null;
}

export function which(name: string): string | null {
  const wanted = slash(name);
  if (wanted.includes('/')) return program(wanted);
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    // Un dossier du PATH de Windows est parfois écrit entre guillemets.
    const found = dir && program(join(dir.replace(/^"|"$/g, ''), wanted));
    if (found) return found;
  }
  return null;
}
