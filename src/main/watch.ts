/** Surveillance des fichiers du dossier ouvert et de l'état de son dépôt Git. */
import { type FSWatcher, readFileSync, statSync, watch } from 'node:fs';
import { lstat, readdir } from 'node:fs/promises';
import { IGNORED } from './files';
import { dirname, join, resolve, slash } from './paths';

/**
 * Ce qui, dans le dossier de Git, change l'état affiché : l'index, et les branches, qu'un commit déplace.
 * Les verrous et le reste (objets, journaux) sont passés sous silence.
 */
const showsInGit = (name: string) => /^(HEAD|index|config|packed-refs|(MERGE|CHERRY_PICK|REVERT)_HEAD|(refs|reftable)\/.+)$/.test(name) && !name.endsWith('.lock');
const entersGit = (dir: string) => /^(refs|reftable)(\/|$)/.test(dir);

/** Dossiers de Git situés hors de `root` : sous-dossier d'un dépôt, ou copie de travail (« git worktree »). */
function outerGitDirs(root: string): string[] {
  for (let at = root; ; at = dirname(at)) {
    const path = join(at, '.git');
    const info = statSync(path, { throwIfNoEntry: false });
    if (info?.isDirectory()) return at === root ? [] : [path];
    if (info) {
      const to = /^gitdir: (.+)/.exec(readFileSync(path, 'utf8'))?.[1].trim();
      if (!to) return [];
      const own = resolve(at, slash(to));
      // Une copie de travail a son HEAD et son index, mais partage les branches.
      const common = join(own, 'commondir');
      return statSync(common, { throwIfNoEntry: false }) ? [own, resolve(own, slash(readFileSync(common, 'utf8').trim()))] : [own];
    }
    if (dirname(at) === at) return [];
  }
}

/**
 * Signale chaque changement sous `root`, par son chemin relatif. `enters` dit quels dossiers suivre.
 * `lost` : trop de changements d'un coup, certains n'ont pas été signalés ; un simple « git rebase » suffit sous Windows.
 *
 * Sous Linux, un abonnement par dossier : la surveillance récursive de Node en pose un par fichier et, en 24.16 par exemple,
 * perd ceux qu'on remplace, ce que font Git et bien des éditeurs. L'agent SSH tourne avec le Node du serveur, quel qu'il soit.
 */
function watchDirs(root: string, enters: (dir: string) => boolean, seen: (name: string) => void, lost: () => void): () => void {
  if (process.platform !== 'linux') {
    try {
      const watcher = watch(root, { recursive: true }, (_type, name) => (name ? seen(slash(name)) : lost()));
      watcher.on('error', () => {});
      return () => watcher.close();
    } catch {
      return () => {};
    }
  }
  const watchers = new Map<string, FSWatcher>();
  let stopped = false;
  const forget = (dir: string) => {
    for (const [d, w] of watchers) if (d === dir || d.startsWith(`${dir}/`)) w.close(), watchers.delete(d);
  };
  /** `found` : le dossier vient d'apparaître ; ce qu'il contient déjà est signalé, car écrit avant l'abonnement. */
  const follow = async (dir: string, found: boolean): Promise<void> => {
    if (stopped) return;
    const inside = (name: string) => (dir ? `${dir}/${name}` : name);
    if (!watchers.has(dir)) {
      try {
        const watcher = watch(join(root, dir), (type, name) => {
          if (!name) return;
          const path = inside(name);
          seen(path);
          if (type === 'rename' && enters(path)) void renewed(path);
        });
        watcher.on('error', () => {});
        watchers.set(dir, watcher);
      } catch (e) {
        // Limite inotify atteinte : l'IDE reste utilisable, sans tout rafraîchir de lui-même. Un dossier disparu ou interdit n'empêche rien.
        if (['ENOSPC', 'EMFILE'].includes((e as NodeJS.ErrnoException).code ?? '')) stopped = true;
        return;
      }
    }
    for (const e of await readdir(join(root, dir), { withFileTypes: true }).catch(() => [])) {
      if (found) seen(inside(e.name));
      if (e.isDirectory() && enters(inside(e.name))) await follow(inside(e.name), found);
    }
  };
  /** Dossier créé, renommé, supprimé ou remplacé : l'ancien abonnement ne vaut plus rien. */
  const renewed = async (path: string): Promise<void> => {
    const isDir = await lstat(join(root, path)).then((s) => s.isDirectory(), () => false);
    forget(path);
    if (isDir) await follow(path, true);
  };
  void follow('', false);
  return () => {
    stopped = true;
    for (const w of watchers.values()) w.close();
    watchers.clear();
  };
}

/** Fichiers et dossiers de `root` changés depuis `since`, chemins relatifs. Un dossier l'est aussi par ce qui en disparaît. */
async function changedSince(root: string, since: number, ignored: (path: string) => boolean): Promise<string[]> {
  const out: string[] = [];
  const visit = async (path: string): Promise<void> => {
    const info = await lstat(join(root, path)).catch(() => undefined);
    if (!info) return;
    // Un fichier déplacé garde sa date de modification, pas l'autre.
    if (Math.max(info.mtimeMs, info.ctimeMs) >= since) out.push(path);
    if (!info.isDirectory()) return;
    for (const name of await readdir(join(root, path)).catch(() => [])) {
      const inside = path ? `${path}/${name}` : name;
      if (!ignored(inside)) await visit(inside);
    }
  };
  await visit('');
  return out;
}

/** Changements du dossier, regroupés pour absorber les rafales (git checkout, go build…). */
export function watchTree(root: string, onChange: (paths: string[]) => void): () => void {
  let pending = new Set<string>();
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;
  const changed = (path: string) => {
    if (stopped) return;
    pending.add(path);
    timer ??= setTimeout(() => {
      const paths = [...pending];
      pending = new Set();
      timer = undefined;
      onChange(paths);
    }, 250);
  };
  const ignored = (path: string) => path.split('/').some((p) => IGNORED.has(p));
  // L'index suffit à faire relire tout l'état de Git.
  const gitLost = () => changed(join(root, '.git', 'index'));
  // Certains disques n'ont qu'une date à deux secondes près.
  let since = Date.now() - 2000;
  let scan: Promise<void> | undefined;
  let again = false;
  const lost = () => {
    gitLost();
    if (scan) return void (again = true);
    const from = since;
    since = Date.now() - 2000;
    scan = changedSince(root, from, ignored).then((paths) => {
      for (const p of paths) changed(p ? join(root, p) : root);
      scan = undefined;
      if (again && !stopped) again = false, lost();
    });
  };
  const inGit = (dir: string) => watchDirs(dir, entersGit, (name) => showsInGit(name) && changed(join(root, '.git', name)), gitLost);
  const stops: (() => void)[] = [];
  try {
    // En premier : l'état Git reste à jour même si le dossier dépasse la limite inotify.
    // Signalé comme un changement du dossier ouvert, le seul que connaît l'interface.
    stops.push(...outerGitDirs(root).map(inGit));
  } catch {
    // « .git » illisible : Git le dira.
  }
  const gitPart = (path: string) => (path.startsWith('.git/') ? path.slice(5) : undefined);
  stops.push(watchDirs(
    root,
    (dir) => dir === '.git' || (gitPart(dir) === undefined ? !ignored(dir) : entersGit(gitPart(dir)!)),
    (name) => (gitPart(name) === undefined ? !ignored(name) : showsInGit(gitPart(name)!)) && changed(join(root, name)),
    lost,
  ));
  return () => {
    stopped = true;
    clearTimeout(timer);
    for (const stop of stops) stop();
  };
}
