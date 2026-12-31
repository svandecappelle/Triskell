/** Dossiers et fichiers récents : ce que garde state.json, et ce que montre le menu Fichier. */
import { existsSync } from 'node:fs';
import { tr } from '../shared/i18n';
import { parseRemote } from '../shared/remote';
import type { RecentTarget } from '../shared/types';
import { basename, homedir } from './paths';

const MAX_FOLDERS = 10;
const MAX_FILES = 15;

export interface RecentState {
  /** Chemins, ou adresses ssh://hôte/chemin ; le dernier ouvert en tête. */
  recent: string[];
  recentFiles: { folder: string; path: string }[];
  /** Dossiers ajoutés à un dossier principal, par adresse de celui-ci ; sur le même serveur que lui. */
  folders?: Record<string, string[]>;
}
export interface RecentItem {
  label: string;
  target: RecentTarget;
}

export function addFolder(state: RecentState, folder: string): void {
  state.recent = [folder, ...state.recent.filter((p) => p !== folder)].slice(0, MAX_FOLDERS);
}
/** Faux si ce fichier était déjà en tête. */
export function addFile(state: RecentState, folder: string, path: string): boolean {
  const [first] = state.recentFiles;
  if (first?.folder === folder && first.path === path) return false;
  state.recentFiles = [{ folder, path }, ...state.recentFiles.filter((f) => f.folder !== folder || f.path !== path)].slice(0, MAX_FILES);
  return true;
}

/** Un fichier d'un serveur n'est pas vérifié : il faudrait s'y connecter. */
const available = (folder: string, path = folder) => !!parseRemote(folder) || existsSync(path);
export const recentFolders = (state: RecentState): string[] => state.recent.filter((p) => available(p));

/** Entrées du menu ; le dossier ouvert (`current`) n'a pas à y être proposé. */
export function recentItems(state: RecentState, current: string | null, home = homedir()): { folders: RecentItem[]; files: RecentItem[] } {
  // Un « & » seul soulignerait la lettre suivante.
  const label = (text: string) => text.replace(/&/g, '&&');
  const short = (path: string) => (path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path);
  const others = (folder: string) => state.folders?.[folder] ?? [];
  const names = (folder: string) => (others(folder).length ? ` + ${others(folder).map((p) => basename(p)).join(', ')}` : '');
  return {
    folders: recentFolders(state).filter((p) => p !== current).map((folder) => {
      const remote = parseRemote(folder);
      return { label: label(remote ? tr`${remote.path}${names(folder)} [SSH : ${remote.host}]` : short(folder) + names(folder)), target: { folder } };
    }),
    files: state.recentFiles.filter((f) => available(f.folder, f.path)).map(({ folder, path }) => {
      const remote = parseRemote(folder);
      const root = remote?.path ?? folder;
      const other = others(folder).find((p) => path.startsWith(`${p}/`));
      const name = path.startsWith(`${root}/`) ? path.slice(root.length + 1) : other ? `${basename(other)}/${path.slice(other.length + 1)}` : path;
      const where = folder === current ? '' : ` — ${basename(root) || root}${remote ? tr` [SSH : ${remote.host}]` : ''}`;
      return { label: label(name + where), target: { folder, file: path } };
    }),
  };
}

/** Noms à montrer : celui du dossier, précédé de son parent quand deux dossiers portent le même. */
export function folderNames(roots: string[]): string[] {
  const last = (path: string, n: number) => path.split('/').filter(Boolean).slice(-n).join('/') || path;
  return roots.map((root) => {
    let n = 1;
    while (n < root.split('/').length && roots.some((r) => r !== root && last(r, n) === last(root, n))) n++;
    return last(root, n);
  });
}
