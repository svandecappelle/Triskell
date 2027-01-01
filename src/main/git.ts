import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import type { GitBlameCommit, GitBranch, GitCarried, GitChange, GitCommit, GitComparison, GitFile, GitHunk, GitLines, GitOperation, GitPart, GitStash, GitStatus, GitVersion } from '../shared/types';
import { missing } from '../shared/encoding';
import { parseHunk, partialPatch, type PatchHunk } from '../shared/hunk-lines';
import { decode, encode } from './encoding';
import { exec } from './exec';
import { join, relative, slash } from './paths';
import { tr } from '../shared/i18n';

/** Un nom venu de l'interface ne doit jamais passer pour une option. */
function name(value: string): string {
  if (!value.trim() || value.startsWith('-')) throw new Error(tr`Nom refusé : « ${value} »`);
  return value;
}
function revision(value: string): string {
  if (!/^[0-9a-f]{40,64}(\^\d?)?$/.test(value)) throw new Error(tr`Commit invalide`);
  return value;
}

/** Sous Windows, une lecture échoue si une autre commande remplace l'index au même instant : elle n'a rien fait, et se reprend. */
async function read<T extends { code: number | null; stderr: string }>(run: () => Promise<T>): Promise<T> {
  for (let tries = 0; ; tries++) {
    const r = await run();
    if (!r.code || tries === 5 || !/index file open failed: Permission denied/.test(r.stderr)) return r;
    await new Promise((done) => setTimeout(done, 50 * (tries + 1)));
  }
}

async function git(cwd: string, args: string[], input?: string | Buffer, encoding?: BufferEncoding): Promise<string> {
  // Un fichier nommé « *.py » ne désigne que lui. Sans chemin, rien à protéger, et « git stash » s'en trouverait faussé.
  const literal = args.includes('--') ? { GIT_LITERAL_PATHSPECS: '1' } : {};
  const run = () => exec('git', args, { cwd, input, encoding, env: { GIT_TERMINAL_PROMPT: '0', GIT_EDITOR: 'true', LC_ALL: 'C.UTF-8', ...literal } });
  // Après leurs options : « status » et « blame » n'écrivent rien.
  const r = await (args[1] === 'status' || args[2] === 'blame' ? read(run) : run());
  if (r.code !== 0) throw new Error(`${r.stdout}${r.stderr}`.trim() || tr`git ${args[0]} a échoué`);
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
    else if (r[0] === 'u') {
      const fields = r.split(' ');
      out.files.push({ path: fields.slice(10).join(' '), status: 'U', staged: false, conflict: { kind: fields[1], versions: fields.slice(8, 10).join(' ') } });
    }
    else if (r[0] === '1' || r[0] === '2') {
      const fields = r.split(' ');
      const path = fields.slice(r[0] === '1' ? 8 : 9).join(' ');
      const from = r[0] === '2' ? records[++i] : undefined; // ancien nom, dans l'enregistrement suivant
      const [index, tree] = fields[1];
      if (index !== '.') out.files.push({ path, status: index, staged: true, ...(from !== undefined && { from }) });
      if (tree !== '.') out.files.push({ path, status: tree, staged: false });
    }
  }
  return out;
}

export async function status(cwd: string): Promise<GitStatus> {
  const none: GitStatus = { repo: false, root: cwd, branch: '', upstream: '', ahead: 0, behind: 0, files: [] };
  try {
    const [top, dir] = (await git(cwd, ['rev-parse', '--show-toplevel', '--absolute-git-dir'])).split('\n');
    // Windows ignore la casse : garder l'écriture du dossier ouvert, à laquelle l'interface compare les chemins.
    const root = relative(cwd, slash(top)) ? slash(top) : cwd;
    // Sans verrou optionnel : sinon « status » réécrit l'index et relance la surveillance.
    const raw = await git(root, ['--no-optional-locks', 'status', '--porcelain=v2', '-z', '--branch', '--untracked-files=all']);
    const markers: [string, GitOperation][] = [['rebase-merge', 'rebase'], ['rebase-apply', 'rebase'], ['MERGE_HEAD', 'merge'], ['CHERRY_PICK_HEAD', 'cherry-pick'], ['REVERT_HEAD', 'revert']];
    const operation = markers.find(([f]) => existsSync(join(dir, f)))?.[1];
    return { repo: true, root, operation, ...parseStatus(raw) };
  } catch {
    return none;
  }
}

export function parseStats(raw: string): GitLines[] {
  const out: GitLines[] = [];
  const f = raw.split('\0');
  for (let i = 0; i < f.length; i++) {
    const m = /^(\d+|-)\t(\d+|-)\t([^]*)$/.exec(f[i]);
    if (!m) continue;
    // Renommage : l'ancien et le nouveau nom suivent, chacun dans son enregistrement.
    const path = m[3] || f[(i += 2)];
    if (m[1] !== '-') out.push([path, Number(m[1]), Number(m[2])]);
  }
  return out;
}
/** Lignes ajoutées et supprimées de chaque fichier suivi, sauf les binaires. */
export async function stats(root: string): Promise<{ staged: GitLines[]; changes: GitLines[] }> {
  const read = async (...args: string[]) => parseStats(await git(root, ['--no-optional-locks', 'diff', ...args, '--numstat', '-z', '-M', '--no-ext-diff']));
  const [staged, changes] = await Promise.all([read('--cached'), read()]);
  return { staged, changes };
}

export const init = (cwd: string) => git(cwd, ['init']);
export const stage = (root: string, paths: string[]) => git(root, ['add', '-A', '--', ...paths]);
export async function unstage(root: string, paths: string[]): Promise<void> {
  const hasHead = (await exec('git', ['rev-parse', '--verify', '-q', 'HEAD'], { cwd: root })).code === 0;
  await git(root, hasHead ? ['restore', '--staged', '--', ...paths] : ['rm', '--cached', '-q', '--', ...paths]);
}
export const discard = (root: string, paths: string[]) => git(root, ['restore', '--', ...paths]);

// ---- commits ----
export const commit = (root: string, message: string, amend = false) => git(root, ['commit', ...(amend ? ['--amend'] : []), '-F', '-'], message);
export const lastMessage = async (root: string) => (await git(root, ['log', '-1', '--format=%B'])).trim();

/** Retire le dernier commit en gardant ses modifications indexées ; rend son message. */
export async function undoCommit(root: string): Promise<string> {
  const message = await lastMessage(root);
  const first = (await exec('git', ['rev-parse', '--verify', '-q', 'HEAD^'], { cwd: root })).code !== 0;
  await git(root, first ? ['update-ref', '-d', 'HEAD'] : ['reset', '--soft', 'HEAD^']);
  return message;
}

async function commits(root: string, args: string[]): Promise<GitCommit[]> {
  const raw = await git(root, ['log', '-z', '--format=%H%x1f%P%x1f%D%x1f%an%x1f%at%x1f%s', ...args]);
  return raw.split('\0').filter(Boolean).map((r) => {
    const [hash, parents, refs, author, time, subject] = r.split('\x1f');
    return { hash, parents: parents.split(' ').filter(Boolean), refs: refs.split(', ').filter(Boolean), author, time: Number(time), subject };
  });
}

/** Commits les plus récents : ceux de la branche et de sa version distante, de toutes les branches, ou d'un fichier. `search` : texte du message, auteur ou début de l'identifiant. */
export async function log(root: string, options: { limit?: number; all?: boolean; path?: string; search?: string } = {}): Promise<GitCommit[]> {
  if ((await exec('git', ['rev-parse', '--verify', '-q', 'HEAD'], { cwd: root })).code !== 0) return [];
  const { limit = 50, all, path } = options;
  const search = options.search?.trim();
  const upstream = !all && !path && (await exec('git', ['rev-parse', '--verify', '-q', '@{u}'], { cwd: root })).code === 0;
  const from = [...(all && !path ? ['--branches', '--remotes', '--tags'] : []), 'HEAD', ...(upstream ? ['@{u}'] : []), '--', ...(path ? [path] : [])];
  const follow = path ? ['--follow'] : [];
  if (!search) return commits(root, [`-${limit}`, ...(path ? follow : ['--topo-order']), ...from]);

  const byId = async (): Promise<GitCommit[]> => {
    if (!/^[0-9a-f]{4,64}$/i.test(search)) return [];
    const id = search.toLowerCase();
    if (path) return (await commits(root, [...follow, ...from])).filter((c) => c.hash.startsWith(id));
    // Un identifiant désigne un seul commit, où qu'il soit ; une branche pourrait porter ce nom.
    const hash = (await exec('git', ['rev-parse', '--verify', '-q', `${id}^{commit}`], { cwd: root })).stdout.trim();
    return hash.startsWith(id) ? commits(root, ['-1', hash, '--']) : [];
  };
  // Git exige que message et auteur conviennent ensemble : une lecture pour chacun.
  const by = (what: 'grep' | 'author') => commits(root, [`-${limit}`, '-i', '-F', `--${what}=${search}`, ...follow, ...from]);
  const [id, messages, authors] = await Promise.all([byId(), by('grep'), by('author')]);
  const found = [...messages, ...authors].sort((a, b) => b.time - a.time);
  return [...new Map([...id, ...found].map((c) => [c.hash, c])).values()].slice(0, limit);
}

/** Commits montrés de chaque côté d'une comparaison. */
const COMPARED = 100;
/** `fromBase` : seulement ce que l'arrivée apporte depuis l'ancêtre commun, s'il y en a un. */
export async function compare(root: string, from: string, to: string, fromBase = false): Promise<GitComparison> {
  revision(from);
  revision(to);
  const [counts, base, ahead, behind] = await Promise.all([
    git(root, ['rev-list', '--left-right', '--count', `${from}...${to}`, '--']),
    fromBase ? exec('git', ['merge-base', from, to], { cwd: root }).then((r) => r.stdout.trim()) : '',
    commits(root, [`-${COMPARED}`, `${from}..${to}`, '--']),
    commits(root, [`-${COMPARED}`, `${to}..${from}`, '--']),
  ]);
  const before = base || from;
  const changes = parseChanges(await git(root, ['diff', '--name-status', '-z', '-M', '--no-ext-diff', before, to, '--']), before, to);
  const [left, right] = counts.trim().split('\t').map(Number);
  return { ahead: { count: right, commits: ahead }, behind: { count: left, commits: behind }, changes };
}

function parseChanges(raw: string, before: string, after: string): GitChange[] {
  const out: GitChange[] = [];
  const f = raw.split('\0');
  for (let i = 0; i + 1 < f.length; ) {
    const status = f[i++][0];
    const from = f[i++];
    out.push({ status, from, path: status === 'R' || status === 'C' ? f[i++] : from, before, after });
  }
  return out;
}

/** Message complet et fichiers d'un commit, comparé à son premier parent. */
export async function show(root: string, hash: string): Promise<{ message: string; changes: GitChange[] }> {
  const [message, raw] = await Promise.all([
    git(root, ['log', '-1', '--format=%B', revision(hash)]),
    exec('git', ['rev-parse', '--verify', '-q', `${hash}^1`], { cwd: root }).then((r) =>
      git(root, r.code === 0 ? ['diff', '--name-status', '-z', '-M', `${hash}^1`, hash] : ['diff-tree', '--root', '--no-commit-id', '-r', '--name-status', '-z', hash])),
  ]);
  return { message: message.trim(), changes: parseChanges(raw, `${hash}^1`, hash) };
}

/** Commits qui ont touché un fichier, renommages suivis, avec le nom qu'il portait alors. */
export async function versionsOf(root: string, path: string, limit: number): Promise<GitVersion[]> {
  if ((await exec('git', ['rev-parse', '--verify', '-q', 'HEAD'], { cwd: root })).code !== 0) return [];
  const raw = await git(root, ['log', '-z', '--follow', '--no-merges', '--name-status', `-${limit}`, '--format=%x1e%H%x1f%an%x1f%at%x1f%s%x1f', 'HEAD', '--', path]);
  return raw.split('\x1e').slice(1).flatMap((r) => {
    const [hash, author, time, subject, files] = r.split('\x1f');
    const [change] = parseChanges(files.replace(/^\0\n?/, ''), `${hash}^1`, hash);
    return change ? [{ hash, author, time: Number(time), subject, change }] : [];
  });
}

export const cherryPick = (root: string, hash: string) => git(root, ['cherry-pick', revision(hash)]);
export async function revert(root: string, hash: string): Promise<void> {
  const merge = (await exec('git', ['rev-parse', '--verify', '-q', `${revision(hash)}^2`], { cwd: root })).code === 0;
  await git(root, ['revert', '--no-edit', ...(merge ? ['-m', '1'] : []), hash]);
}

// ---- branches et dépôts distants ----
export async function branches(root: string): Promise<GitBranch[]> {
  const raw = await git(root, ['for-each-ref', '--sort=-committerdate', '--format=%(refname)%1f%(symref)%1f%(HEAD)%1f%(upstream:short)%1f%(upstream:track)%1f%(objectname)', 'refs/heads', 'refs/remotes']);
  return raw.split('\n').filter(Boolean).map((l) => l.split('\x1f')).filter(([, symref]) => !symref).map(([ref, , head, upstream, track, hash]) => ({
    name: ref.replace(/^refs\/(heads|remotes)\//, ''),
    hash,
    remote: ref.startsWith('refs/remotes/'),
    current: head === '*',
    upstream,
    ahead: Number(/ahead (\d+)/.exec(track)?.[1] ?? 0),
    behind: Number(/behind (\d+)/.exec(track)?.[1] ?? 0),
  }));
}
export const checkout = (root: string, branch: string) => git(root, ['switch', name(branch)]);
export const createBranch = (root: string, branch: string, from?: string) => git(root, ['switch', '--no-track', '-c', name(branch), ...(from ? [revision(from)] : [])]);
/** Branche distante : passe sur la branche locale du même nom, créée au besoin. */
export async function checkoutRemote(root: string, branch: string): Promise<void> {
  const local = name(branch).slice(branch.indexOf('/') + 1);
  const known = (await branches(root)).some((b) => !b.remote && b.name === local);
  await git(root, known ? ['switch', name(local)] : ['switch', '--track', '-c', name(local), branch]);
}
export const renameBranch = (root: string, from: string, to: string) => git(root, ['branch', '-m', name(from), name(to)]);
/** Sans `force`, Git refuse de perdre des commits qui ne sont nulle part ailleurs. */
export const deleteBranch = (root: string, branch: string, force: boolean) => git(root, ['branch', force ? '-D' : '-d', name(branch)]);
export const merge = (root: string, branch: string) => git(root, ['merge', '--no-edit', name(branch)]);

export const remotes = async (root: string) => (await git(root, ['remote'])).split('\n').filter(Boolean);
export const addRemote = (root: string, url: string) => git(root, ['remote', 'add', 'origin', name(url)]);
export const fetch = (root: string) => git(root, ['fetch', '--all', '--prune']);
export async function pull(root: string, mode: 'ff' | 'merge' | 'rebase' = 'ff'): Promise<void> {
  const { upstream, branch } = await status(root);
  // Branche jamais envoyée, mais dont le nom existe déjà sur le dépôt distant.
  const from = upstream ? [] : [await mainRemote(root), name(branch)];
  await git(root, ['pull', ...{ ff: ['--ff-only'], merge: ['--no-rebase', '--no-edit'], rebase: ['--rebase'] }[mode], ...from]);
}
async function mainRemote(root: string): Promise<string> {
  const known = await remotes(root);
  if (!known.length) throw new Error(tr`Aucun dépôt distant configuré`);
  return known.includes('origin') ? 'origin' : known[0];
}
export async function push(root: string): Promise<void> {
  const { upstream, branch } = await status(root);
  if (upstream) return void (await git(root, ['push']));
  await git(root, ['push', '-u', await mainRemote(root), name(branch)]);
}

// ---- opération interrompue et conflits ----
export async function finish(root: string, action: 'continue' | 'abort'): Promise<void> {
  const { operation } = await status(root);
  if (!operation) throw new Error(tr`Aucune opération en cours`);
  if (operation === 'merge' && action === 'continue') return void (await git(root, ['commit', '--no-edit']));
  await git(root, [operation, `--${action}`]);
}
/** Textes de la version actuelle et de la version entrante d'un fichier en conflit. */
export async function versions(root: string, path: string): Promise<[string, string]> {
  const [current, incoming] = await Promise.all([2, 3].map(async (n) => textOf(await git(root, ['show', `:${n}:${path}`], undefined, 'latin1'))));
  if (current === null || incoming === null) throw new Error(tr`Fichier binaire : gardez une des deux versions avec les flèches`);
  return [current, incoming];
}
/** Garde entièrement une des deux versions d'un fichier en conflit, y compris si elle l'a supprimé. */
export async function resolve(root: string, path: string, side: 'current' | 'incoming'): Promise<void> {
  const stages = await git(root, ['ls-files', '-u', '-z', '--', path]);
  const present = stages.split('\0').some((l) => l.split('\t')[0].endsWith(side === 'current' ? ' 2' : ' 3'));
  if (!present) return void (await git(root, ['rm', '-q', '--', path]));
  await git(root, ['checkout', side === 'current' ? '--ours' : '--theirs', '--', path]);
  await git(root, ['add', '--', path]);
}

// ---- remises ----
export async function stashes(root: string): Promise<GitStash[]> {
  const raw = await git(root, ['stash', 'list', '-z', '--format=%H%x1f%at%x1f%gs']);
  return raw.split('\0').filter(Boolean).map((r, index) => {
    const [hash, time, message] = r.split('\x1f');
    return { index, hash, time: Number(time), message };
  });
}
export const stashPush = (root: string, message: string) => git(root, ['stash', 'push', '--include-untracked', ...(message ? ['-m', message] : [])]);
export async function stashDo(root: string, action: 'apply' | 'pop' | 'drop', stash: GitStash): Promise<void> {
  // Les numéros glissent dès qu'une remise est ajoutée ou retirée ailleurs.
  if ((await stashes(root))[stash.index]?.hash !== stash.hash) throw new Error(tr`La liste des remises a changé : réessayez`);
  await git(root, ['stash', action, `stash@{${stash.index}}`]);
}
/** Met les modifications de côté, agit, puis les reprend. Si l'action échoue, tout revient comme avant. */
export async function carry(root: string, message: string, action: () => Promise<unknown>): Promise<GitCarried> {
  const before = (await stashes(root))[0]?.hash;
  await stashPush(root, message);
  const mine = (await stashes(root))[0];
  // Rien à remiser : la première remise est une ancienne, à ne surtout pas reprendre.
  if (!mine || mine.hash === before) {
    await action();
    return { kept: false };
  }
  const resume = async () => {
    // Avec l'index d'abord ; Git y renonce, sans rien toucher, si l'index ne s'applique plus.
    if ((await stashes(root))[0]?.hash !== mine.hash) return false;
    const restored = (args: string[]) => git(root, ['stash', 'pop', ...args]).then(() => true, () => false);
    return (await restored(['--index'])) || restored([]);
  };
  try {
    await action();
  } catch (e) {
    const { operation, files } = await status(root);
    if (operation || files.some((f) => f.status === 'U')) return { kept: true, error: (e as Error).message };
    if (!(await resume())) throw new Error(tr`${(e as Error).message}\nVos modifications sont dans les remises : « ${message} »`);
    throw e;
  }
  return { kept: !(await resume()) };
}
export async function stashShow(root: string, hash: string): Promise<GitChange[]> {
  const tracked = parseChanges(await git(root, ['diff', '--name-status', '-z', '-M', `${revision(hash)}^1`, hash]), `${hash}^1`, hash);
  const extra = await exec('git', ['ls-tree', '-r', '-z', '--name-only', `${hash}^3`], { cwd: root });
  const untracked = extra.code === 0 ? extra.stdout.split('\0').filter(Boolean) : [];
  return [...tracked, ...untracked.map((path) => ({ path, from: path, status: 'A', before: `${hash}^1`, after: `${hash}^3` }))];
}

// ---- contenu et blocs ----
/** Texte d'une sortie lue octet par octet, dans l'encodage qu'avait cette version du fichier ; null si elle est binaire. */
const textOf = (raw: string): string | null => (raw.includes('\0') ? null : (decode(Buffer.from(raw, 'latin1'))?.text ?? null));

/** Texte d'un fichier dans une révision, « HEAD » ou l'index (« ») ; vide s'il n'y est pas. */
export async function content(root: string, rev: string, path: string): Promise<string> {
  const at = rev === '' || rev === 'HEAD' ? rev : revision(rev);
  const r = await exec('git', ['show', `${at}:${path}`], { cwd: root, encoding: 'latin1' });
  if (r.code !== 0) return '';
  const text = textOf(r.stdout);
  if (text === null) throw new Error(tr`Fichier binaire : comparaison impossible`);
  return text;
}

/** Texte lu un caractère par octet : le fichier garde son encodage. */
async function patches(root: string, path: string, staged: boolean): Promise<{ head: string; hunks: PatchHunk[] }> {
  const raw = await git(root, ['diff', ...(staged ? ['--cached'] : []), '-U0', '--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', '--src-prefix=a/', '--dst-prefix=b/', '--', path], undefined, 'latin1');
  const [head, ...hunks] = raw.split(/^(?=@@ )/m);
  // Création et suppression se traitent fichier par fichier.
  if (/^(new|deleted) file mode/m.test(head)) return { head, hunks: [] };
  return { head, hunks: hunks.map((h) => parseHunk(h, createHash('sha256').update(h).digest('hex'))) };
}
export const hunks = async (root: string, path: string, staged: boolean): Promise<GitHunk[]> =>
  (await patches(root, path, staged)).hunks.map(({ minus, plus, ...hunk }) => hunk);

/** Indexe, désindexe ou annule des blocs, ou certaines de leurs lignes, à condition qu'ils soient toujours ceux qui sont affichés. */
export async function applyHunks(root: string, path: string, staged: boolean, parts: GitPart[], action: 'stage' | 'unstage' | 'discard'): Promise<void> {
  const { head, hunks } = await patches(root, path, staged);
  const chosen = hunks.flatMap((hunk) => parts.filter((p) => p.id === hunk.id).map(({ ranks }) => ({ hunk, ranks })));
  if (!parts.length || chosen.length !== parts.length) throw new Error(tr`Le fichier a changé depuis l’affichage : comparaison actualisée`);
  const patch = head + partialPatch(chosen, action !== 'stage');
  await git(root, ['apply', '--unidiff-zero', '--whitespace=nowarn', ...{ stage: ['--cached'], unstage: ['--cached', '-R'], discard: ['-R'] }[action], '-'], Buffer.from(patch, 'latin1'));
}

/** Texte dans l'index, ou null si le fichier n'y est pas ou n'est pas du texte. */
export async function base(root: string, path: string): Promise<string | null> {
  const r = await read(() => exec('git', ['show', `:${path}`], { cwd: root, encoding: 'latin1' }));
  return r.code === 0 ? textOf(r.stdout) : null;
}

/** Commit d'origine de chaque ligne du texte donné, enregistré ou non : `lines` renvoie à `commits`, `origins` donne son numéro dans ce commit. */
export async function blame(root: string, path: string, text: string): Promise<{ commits: GitBlameCommit[]; lines: number[]; origins: number[] }> {
  // Comparé octet par octet : dans un autre encodage, chaque ligne accentuée passerait pour modifiée.
  const encoding = await readFile(join(root, path)).then((data) => decode(data)?.encoding, () => undefined);
  const input = encode(text, missing(text) ? undefined : encoding);
  const raw = await git(root, ['-c', 'core.quotePath=false', 'blame', '--porcelain', '--contents', '-', '--', path], input);
  const commits: GitBlameCommit[] = [];
  const known = new Map<string, number>();
  const lines: number[] = [];
  const origins: number[] = [];
  let current = 0;
  for (const l of raw.split('\n')) {
    const header = /^([0-9a-f]{40,64}) (\d+) (\d+)/.exec(l);
    if (header) {
      const hash = /^0+$/.test(header[1]) ? '' : header[1];
      if (!known.has(hash)) known.set(hash, commits.push({ hash, author: '', time: 0, subject: '', path: '' }) - 1);
      current = known.get(hash)!;
      lines[Number(header[3]) - 1] = current;
      origins[Number(header[3]) - 1] = Number(header[2]);
    } else if (l.startsWith('author ')) commits[current].author = l.slice(7);
    else if (l.startsWith('author-time ')) commits[current].time = Number(l.slice(12));
    else if (l.startsWith('summary ')) commits[current].subject = l.slice(8);
    else if (l.startsWith('filename ')) commits[current].path ||= l.slice(9);
  }
  return { commits, lines, origins };
}

/** Fichiers et dossiers (terminés par « / ») ignorés, relatifs au dossier donné ; vide hors d'un dépôt. */
export async function ignored(dir: string): Promise<string[]> {
  const r = await exec('git', ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z'], { cwd: dir }).catch(() => null);
  return r?.code === 0 ? r.stdout.split('\0').filter(Boolean) : [];
}
/**
 * Ce qui est ignoré parmi le contenu de ces dossiers, et les dossiers ignorés où ils se trouvent ; chemins complets.
 * « ls-files » conviendrait moins : il compte un dossier dont seul le contenu est ignoré, et échoue dans un dossier ignoré.
 */
export async function ignoredIn(root: string, at: string, dirs: string[]): Promise<string[]> {
  const raw = await git(at, ['--no-optional-locks', 'status', '--porcelain', '-z', '--ignored=matching', '--untracked-files=all', '--', '.']);
  const shown = new Set(dirs);
  return raw.split('\0').filter((r) => r.startsWith('!! ')).map((r) => `${root}/${r.slice(3).replace(/\/$/, '')}`)
    .filter((p) => shown.has(p.slice(0, p.lastIndexOf('/'))) || dirs.some((d) => d === p || d.startsWith(`${p}/`)));
}
