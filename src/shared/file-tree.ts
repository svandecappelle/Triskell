/** Dossier d'un arbre de fichiers ; `name` réunit les dossiers qui ne contiennent qu'un dossier (« src/main »). */
export interface FileTree<T> {
  name: string;
  path: string;
  dirs: FileTree<T>[];
  files: T[];
}

/** Range des fichiers par dossier, dans l'ordre alphabétique. */
export function fileTree<T extends { path: string }>(files: T[]): FileTree<T> {
  const root: FileTree<T> = { name: '', path: '', dirs: [], files: [] };
  const known = new Map([['', root]]);
  const dirOf = (path: string): FileTree<T> => {
    const found = known.get(path);
    if (found) return found;
    const cut = path.lastIndexOf('/');
    const dir: FileTree<T> = { name: path.slice(cut + 1), path, dirs: [], files: [] };
    known.set(path, dir);
    dirOf(path.slice(0, Math.max(cut, 0))).dirs.push(dir);
    return dir;
  };
  for (const f of files) dirOf(f.path.slice(0, Math.max(f.path.lastIndexOf('/'), 0))).files.push(f);
  const tidy = (dir: FileTree<T>): FileTree<T> => {
    let d = dir;
    while (d !== root && d.dirs.length === 1 && !d.files.length) d = { ...d.dirs[0], name: `${d.name}/${d.dirs[0].name}` };
    return { ...d, dirs: d.dirs.map(tidy).sort((a, b) => a.name.localeCompare(b.name)), files: [...d.files].sort((a, b) => a.path.localeCompare(b.path)) };
  };
  return tidy(root);
}

/** Tous les fichiers d'un dossier et de ceux qu'il contient. */
export const allFiles = <T>(dir: FileTree<T>): T[] => [...dir.dirs.flatMap(allFiles), ...dir.files];
