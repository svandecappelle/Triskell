/** Dossiers et fichiers récents : ce que garde state.json, et ce que montre le menu Fichier. */
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename } from 'node:path';
import { parseRemote } from '../shared/remote';
import type { RecentTarget } from '../shared/types';

const MAX_FOLDERS = 10;
const MAX_FILES = 15;

export interface RecentState {
  /** Chemins, ou adresses ssh://hôte/chemin ; le dernier ouvert en tête. */
  recent: string[];
  recentFiles: { folder: string; path: string }[];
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
  return {
    folders: recentFolders(state).filter((p) => p !== current).map((folder) => {
      const remote = parseRemote(folder);
      return { label: label(remote ? `${remote.path} [SSH : ${remote.host}]` : short(folder)), target: { folder } };
    }),
    files: state.recentFiles.filter((f) => available(f.folder, f.path)).map(({ folder, path }) => {
      const remote = parseRemote(folder);
      const root = remote?.path ?? folder;
      const name = path.startsWith(`${root}/`) ? path.slice(root.length + 1) : path;
      const where = folder === current ? '' : ` — ${basename(root) || root}${remote ? ` [SSH : ${remote.host}]` : ''}`;
      return { label: label(name + where), target: { folder, file: path } };
    }),
  };
}
