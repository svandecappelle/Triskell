import type { GitFile, GitStatus } from '../shared/types';
import { exec } from './exec';

async function git(cwd: string, args: string[], input?: string): Promise<string> {
  const r = await exec('git', args, { cwd, input, env: { GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C.UTF-8' } });
  if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || `git ${args[0]} a échoué`);
  return r.stdout;
}

export function parseStatus(raw: string): Omit<GitStatus, 'repo' | 'root'> {
  const out = { branch: '', upstream: '', ahead: 0, behind: 0, files: [] as GitFile[] };
  const records = raw.split('\0');
  for (let i = 0; i < records.length; i++) {
    const r = records[i];
    if (r.startsWith('# branch.head ')) out.branch = r.slice(14);
    else if (r.startsWith('# branch.upstream ')) out.upstream = r.slice(18);
    else if (r.startsWith('# branch.ab ')) {
      const m = /\+(\d+) -(\d+)/.exec(r)!;
      out.ahead = Number(m[1]);
      out.behind = Number(m[2]);
    } else if (r[0] === '?') out.files.push({ path: r.slice(2), status: '?', staged: false });
    else if (r[0] === 'u') out.files.push({ path: r.split(' ').slice(10).join(' '), status: 'U', staged: false });
    else if (r[0] === '1' || r[0] === '2') {
      const fields = r.split(' ');
      const path = fields.slice(r[0] === '1' ? 8 : 9).join(' ');
      if (r[0] === '2') i++; // ancien nom, dans l'enregistrement suivant
      const [index, tree] = fields[1];
      if (index !== '.') out.files.push({ path, status: index, staged: true });
      if (tree !== '.') out.files.push({ path, status: tree, staged: false });
    }
  }
  return out;
}

export async function status(cwd: string): Promise<GitStatus> {
  const none: GitStatus = { repo: false, root: cwd, branch: '', upstream: '', ahead: 0, behind: 0, files: [] };
  try {
    const root = (await git(cwd, ['rev-parse', '--show-toplevel'])).replace(/\n$/, '');
    // Sans verrou optionnel : sinon « status » réécrit l'index et relance la surveillance.
    const raw = await git(root, ['--no-optional-locks', 'status', '--porcelain=v2', '-z', '--branch', '--untracked-files=all']);
    return { repo: true, root, ...parseStatus(raw) };
  } catch {
    return none;
  }
}

export const init = (cwd: string) => git(cwd, ['init']);
export const stage = (root: string, paths: string[]) => git(root, ['add', '-A', '--', ...paths]);
export async function unstage(root: string, paths: string[]): Promise<void> {
  const hasHead = (await exec('git', ['rev-parse', '--verify', '-q', 'HEAD'], { cwd: root })).code === 0;
  await git(root, hasHead ? ['restore', '--staged', '--', ...paths] : ['rm', '--cached', '-q', '--', ...paths]);
}
export const discard = (root: string, path: string) => git(root, ['restore', '--', path]);
export const commit = (root: string, message: string) => git(root, ['commit', '-F', '-'], message);
export const branches = async (root: string) =>
  (await git(root, ['branch', '--format=%(refname:short)', '--sort=-committerdate'])).split('\n').filter(Boolean);
export const checkout = (root: string, branch: string, create: boolean) =>
  git(root, create ? ['switch', '-c', branch] : ['switch', branch]);
export const pull = (root: string) => git(root, ['pull', '--ff-only']);
export async function push(root: string): Promise<void> {
  const { upstream, branch } = await status(root);
  if (upstream) return void (await git(root, ['push']));
  const remotes = (await git(root, ['remote'])).split('\n').filter(Boolean);
  if (!remotes.length) throw new Error('Aucun dépôt distant configuré');
  await git(root, ['push', '-u', remotes.includes('origin') ? 'origin' : remotes[0], branch]);
}
export const log = async (root: string) =>
  (await git(root, ['log', '-30', '--format=%h%x09%s%x09%an%x09%ar']).catch(() => ''))
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      const [hash, subject, author, date] = l.split('\t');
      return { hash, subject, author, date };
    });

/** Version de référence pour le diff : HEAD pour un fichier indexé, l'index sinon. */
export async function original(root: string, path: string, staged: boolean): Promise<string> {
  const r = await exec('git', ['show', `${staged ? 'HEAD' : ''}:${path}`], { cwd: root });
  return r.code === 0 ? r.stdout : '';
}
export const indexed = (root: string, path: string) => original(root, path, false);
