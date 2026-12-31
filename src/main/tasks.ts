/** Commandes proposées pour un projet : réglages, Makefile, package.json, scripts et vérifications usuelles. */
import { existsSync } from 'node:fs';
import { open, readdir, readFile, stat } from 'node:fs/promises';
import { makeTargets } from '../shared/makefile';
import { chain, commandLine } from '../shared/shell';
import { quote } from '../shared/text';
import type { Settings, Task } from '../shared/types';
import { expand } from './debug';
import { basename, dirname, isAbsolute, join, normalize, slash, WINDOWS } from './paths';
import { gitShell, taskStyle } from './shells';
import { resolveTool } from './tools';
import { tr } from '../shared/i18n';

const SCRIPT_DIRS = ['', 'bin', 'script', 'scripts'];

/** Sous Windows, le programme est lancé sans shell : la commande n'est là que pour l'affichage. */
const direct = (argv: string[]): Pick<Task, 'command' | 'argv'> => ({ command: commandLine(taskStyle(), argv), ...(WINDOWS && { argv }) });

export async function projectTasks(root: string, settings: Settings, files: string[]): Promise<Task[]> {
  const own = settingsTasks(root, settings);
  const found = await Promise.all([make(root), npm(root), ...SCRIPT_DIRS.map((d) => scripts(root, d))]);
  return [...own, ...found.flat(), ...checks(root, settings, files)];
}

/** Télécharge les modules de chaque go.mod du projet, avec le proxy et les accès de l'utilisateur. */
export function goDownload(root: string, settings: Settings, files: string[]): Task {
  const go = resolveTool('go', settings, root);
  if (!go) throw new Error(tr`La commande « go » est introuvable`);
  const modules = files.filter((f) => basename(f) === 'go.mod' && !/\/(vendor|testdata)\//.test(f.slice(root.length))).map((f) => dirname(f)).sort();
  // -x montre chaque adresse demandée : un proxy qui ne répond pas se voit tout de suite.
  const style = taskStyle();
  const command = chain(style, (modules.length ? modules : [root]).map((dir) => (style === 'sh' ? `(cd ${quote(dir)} && ${quote(go)} mod download -x)` : commandLine(style, [go, '-C', dir, 'mod', 'download', '-x']))));
  return { name: tr`Dépendances Go`, source: 'check', command, cwd: root };
}

function settingsTasks(root: string, settings: Settings): Task[] {
  const list: unknown = settings.tasks;
  if (!Array.isArray(list)) throw new Error(tr`Réglages : « tasks » doit être une liste`);
  return (list as Partial<Settings['tasks'][number]>[]).map((t) => {
    if (typeof t?.command !== 'string' || !t.command.trim()) throw new Error(tr`Réglages : la tâche « ${t?.name ?? '?'} » n’a pas de « command »`);
    return {
      name: t.name || t.command,
      source: 'settings',
      command: t.command.replaceAll('${workspace}', root),
      cwd: t.cwd ? expand(root, t.cwd) : root,
      env: t.env,
    };
  });
}

async function make(root: string): Promise<Task[]> {
  // Ordre de recherche de GNU make.
  const file = ['GNUmakefile', 'makefile', 'Makefile'].map((f) => join(root, f)).find((f) => existsSync(f));
  if (!file) return [];
  const text = await readFile(file, 'utf8').catch(() => '');
  return makeTargets(text).map(({ name, description }) => ({ name: `make ${name}`, source: 'make', ...direct(['make', name]), cwd: root, description }));
}

async function npm(root: string): Promise<Task[]> {
  let scripts: unknown;
  try {
    scripts = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')).scripts;
  } catch {
    return [];
  }
  if (!scripts || typeof scripts !== 'object') return [];
  const tool = existsSync(join(root, 'pnpm-lock.yaml')) ? 'pnpm' : existsSync(join(root, 'yarn.lock')) ? 'yarn' : 'npm';
  return Object.entries(scripts).map(([name, line]) => ({ name: `${tool} run ${name}`, source: 'npm', ...direct([tool, 'run', name]), cwd: root, description: String(line) }));
}

/** Fichiers exécutables qui commencent par « #! ». */
async function scripts(root: string, dir: string): Promise<Task[]> {
  const shell = WINDOWS ? gitShell() : null;
  if (WINDOWS && !shell) return [];
  const names = (await readdir(join(root, dir)).catch(() => [])).sort();
  const tasks = await Promise.all(names.map(async (name): Promise<Task | undefined> => {
    const path = join(root, dir, name);
    const info = await stat(path).catch(() => undefined);
    if (!info?.isFile() || !(WINDOWS || info.mode & 0o111)) return;
    const file = await open(path).catch(() => undefined);
    if (!file) return;
    try {
      const { buffer } = await file.read(Buffer.alloc(2), 0, 2, 0);
      if (buffer.toString() !== '#!') return;
    } finally {
      await file.close();
    }
    const local = join(dir, name);
    return { name: local, source: 'script', command: quote(`./${local}`), cwd: root, ...(shell && { argv: [shell, '-c', quote(`./${local}`)] }) };
  }));
  return tasks.filter((t) => !!t);
}

function checks(root: string, settings: Settings, files: string[]): Task[] {
  const out: Task[] = [];
  const add = (id: string, name: string, args: string[], description: string) => {
    const tool = resolveTool(id, settings, root);
    if (tool) out.push({ name, source: 'check', ...direct([tool, ...args]), cwd: root, description });
  };
  if (existsSync(join(root, 'go.mod')) || existsSync(join(root, 'go.work'))) {
    add('go', 'go build', ['build', './...'], tr`Compiler tous les paquets Go`);
    add('go', 'go vet', ['vet', './...'], tr`Erreurs probables en Go`);
    add('golangci-lint', 'golangci-lint', ['run'], tr`Linter Go`);
  }
  if (files.some((f) => f.endsWith('.py'))) add('ruff', 'ruff', ['check'], tr`Linter Python`);
  // Par défaut, perlcritic ne nomme pas le fichier : le format 1 donne « fichier:ligne:colonne ».
  if (files.some((f) => /\.(pl|pm)$/.test(f))) add('perlcritic', 'perlcritic', ['--verbose', '1', '.'], tr`Linter Perl`);
  return out;
}

/**
 * Fichiers que peut désigner un chemin affiché dans un terminal, le plus probable d'abord.
 * `folders` : dossiers d'où le chemin peut partir. À défaut, on cherche dans le projet un fichier qui finit ainsi.
 */
export async function locate(shown: string, folders: string[], files: () => Promise<string[]>): Promise<string[]> {
  // Le sh de Git pour Windows écrit « /c/projet » pour « C:/projet ».
  const path = WINDOWS ? slash(shown.replace(/^\/([a-z])\//i, '$1:/')) : shown;
  const isFile = (p: string) => stat(p).then((s) => s.isFile(), () => false);
  const exact: string[] = [];
  for (const p of isAbsolute(path) ? [normalize(path)] : new Set(folders.map((f) => join(f, path)))) if (await isFile(p)) exact.push(p);
  // « go test » n'affiche que le nom du fichier, sans son paquet : plusieurs peuvent convenir.
  const vague = path === basename(path) && path.endsWith('_test.go');
  if (exact.length && !vague) return exact.slice(0, 1);
  const end = `/${normalize(path).replace(/^(\.\.?\/)+|^\//, '')}`;
  // Sans extension, trop de mots ordinaires suivis d'un nombre trouveraient un fichier.
  if (!/\.\w+$/.test(end)) return exact;
  return [...new Set([...exact, ...(await files()).filter((f) => f.endsWith(end))])];
}
