import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, WINDOWS } from '../src/main/paths';
import { expect, test } from 'vitest';
import * as git from '../src/main/git';
import { diffLines } from '../src/shared/line-diff';
import { allFiles, fileTree } from '../src/shared/file-tree';
import { graph } from '../src/shared/git-graph';
import { sh, tempDir } from './fixture';

function repo() {
  const root = tempDir('triskell-git-');
  const run = (...args: string[]) => sh(root, 'git', ...args).trim();
  run('init', '-q', '-b', 'master');
  for (const [k, v] of [['user.email', 't@example.com'], ['user.name', 'T'], ['commit.gpgsign', 'false'], ['core.autocrlf', 'false']]) run('config', k, v);
  const write = (name: string, text: string) => writeFileSync(join(root, name), text);
  const read = (name: string) => readFileSync(join(root, name), 'utf8');
  const commit = (message: string) => (run('add', '-A'), run('commit', '-qm', message), run('rev-parse', 'HEAD'));
  return { root, run, write, read, commit };
}
const text = (change: Record<number, string> = {}) => Array.from({ length: 20 }, (_, i) => change[i + 1] ?? `l${i + 1}`).join('\n') + '\n';

test.concurrent('blocs : indexer, désindexer, annuler, y compris suppression et fin sans retour à la ligne', async () => {
  const { root, run, write, read, commit } = repo();
  write('a é.txt', text());
  commit('départ');
  const changed = text({ 2: 'deux', 18: 'dix-huit' }).replace('l10\n', '').trimEnd();
  write('a é.txt', changed);
  const list = await git.hunks(root, 'a é.txt', false);
  expect(list.map((h) => [h.line, h.count])).toEqual([[2, 1], [9, 0], [17, 1], [19, 1]]);
  await git.applyHunks(root, 'a é.txt', false, [{ id: list[1].id }], 'stage');
  expect(run('show', ':a é.txt') + '\n').toBe(text().replace('l10\n', ''));
  const [staged] = await git.hunks(root, 'a é.txt', true);
  await git.applyHunks(root, 'a é.txt', true, [{ id: staged.id }], 'unstage');
  expect(run('diff', '--cached')).toBe('');
  expect(read('a é.txt')).toBe(changed);
  const [first] = await git.hunks(root, 'a é.txt', false);
  await git.applyHunks(root, 'a é.txt', false, [{ id: first.id }], 'discard');
  expect(read('a é.txt')).toBe(changed.replace('deux', 'l2'));
  // Un bloc qui n'existe plus n'est jamais appliqué ailleurs.
  await expect(git.applyHunks(root, 'a é.txt', false, [{ id: first.id }], 'discard')).rejects.toThrow('a changé');
});

test.concurrent('fins de ligne converties, réglage de Git pour Windows : blocs, blame et comptes', async () => {
  const { root, run, write, read, commit } = repo();
  for (const [k, v] of [['core.autocrlf', 'true'], ['core.safecrlf', 'false']]) run('config', k, v);
  const crlf = (t: string) => t.replaceAll('\n', '\r\n');
  write('a.txt', crlf(text()));
  commit('départ');
  write('a.txt', crlf(text({ 2: 'deux', 18: 'dix-huit' })));
  expect(await git.stats(root)).toEqual({ staged: [], changes: [['a.txt', 2, 2]] });
  const [first, second] = await git.hunks(root, 'a.txt', false);
  await git.applyHunks(root, 'a.txt', false, [{ id: second.id }], 'stage');
  expect(run('show', ':a.txt') + '\n').toBe(text({ 18: 'dix-huit' }));
  await git.applyHunks(root, 'a.txt', false, [{ id: first.id }], 'discard');
  expect(read('a.txt')).toBe(crlf(text({ 18: 'dix-huit' })));
  const { commits, lines } = await git.blame(root, 'a.txt', read('a.txt'));
  expect(lines.map((i, n) => (commits[i].hash ? 0 : n + 1)).filter(Boolean)).toEqual([18]);
});

test.concurrent('noms spéciaux : un motif ne touche que le fichier de ce nom, une option est refusée', async () => {
  const { root, write, read, commit } = repo();
  write('[b].txt', 'x\n');
  write('b.txt', 'x\n');
  commit('départ');
  write('[b].txt', 'y\n');
  write('b.txt', 'y\n');
  await git.discard(root, ['[b].txt']);
  expect([read('[b].txt'), read('b.txt')]).toEqual(['x\n', 'y\n']);
  await expect((async () => git.checkout(root, '--detach'))()).rejects.toThrow('refusé');
  await expect((async () => git.addRemote(root, '--upload-pack=x'))()).rejects.toThrow('refusé');
  await expect(git.show(root, '--output=/tmp/x')).rejects.toThrow('invalide');
});

test.concurrent('renommage indexé : ancien nom connu, désindexation complète', async () => {
  const { root, run, write, commit } = repo();
  write('vieux.txt', text());
  const hash = commit('départ');
  run('mv', 'vieux.txt', 'neuf.txt');
  const { files } = await git.status(root);
  expect(files).toEqual([{ path: 'neuf.txt', from: 'vieux.txt', status: 'R', staged: true }]);
  await git.unstage(root, ['vieux.txt', 'neuf.txt']);
  expect(run('diff', '--cached')).toBe('');
  const next = commit('renomme');
  expect((await git.show(root, next)).changes).toMatchObject([{ from: 'vieux.txt', path: 'neuf.txt', status: 'R' }]);
  expect((await git.show(root, hash)).changes).toMatchObject([{ path: 'vieux.txt', status: 'A' }]);
  expect((await git.log(root, { path: 'neuf.txt' })).map((c) => c.subject)).toEqual(['renomme', 'départ']);
});

test.concurrent('corriger et annuler un commit, jusqu’au premier', async () => {
  const { root, run, write, commit } = repo();
  expect(await git.log(root)).toEqual([]);
  write('a', '1\n');
  commit('un');
  write('a', '2\n');
  commit('deux');
  await git.commit(root, 'deux bis\n\ndétail', true);
  expect(await git.lastMessage(root)).toBe('deux bis\n\ndétail');
  expect(await git.undoCommit(root)).toBe('deux bis\n\ndétail');
  expect(run('diff', '--cached')).toContain('+2');
  await git.undoCommit(root);
  expect(await git.log(root)).toEqual([]);
  expect((await git.status(root)).files).toMatchObject([{ path: 'a', status: 'A', staged: true }]);
});

test.concurrent('conflits : garder une version, même supprimée, continuer et abandonner', async () => {
  const { root, run, write, read, commit } = repo();
  write('a', 'base\n');
  write('b', 'base\n');
  commit('départ');
  run('switch', '-qc', 'autre');
  write('a', 'autre\n');
  run('rm', '-q', 'b');
  const other = commit('autre');
  run('switch', '-q', 'master');
  write('a', 'ici\n');
  write('b', 'ici\n');
  commit('ici');
  await expect(git.merge(root, 'autre')).rejects.toThrow('CONFLICT');
  expect(await git.status(root)).toMatchObject({ operation: 'merge', files: [{ path: 'a', status: 'U' }, { path: 'b', status: 'U' }] });
  await git.finish(root, 'abort');
  expect((await git.status(root)).operation).toBeUndefined();
  await expect(git.cherryPick(root, other)).rejects.toThrow('CONFLICT');
  expect((await git.status(root)).operation).toBe('cherry-pick');
  await git.finish(root, 'abort');
  await expect(git.merge(root, 'autre')).rejects.toThrow();
  const { files } = await git.status(root);
  expect(files.map((f) => f.conflict?.kind)).toEqual(['UU', 'UD']);
  expect(await git.versions(root, 'a')).toEqual(['ici\n', 'autre\n']);
  await expect(git.versions(root, 'b')).rejects.toThrow();
  await git.resolve(root, 'a', 'current');
  await git.resolve(root, 'b', 'incoming');
  await git.finish(root, 'continue');
  expect(read('a')).toBe('ici\n');
  expect(existsSync(join(root, 'b'))).toBe(false);
  const [merge] = await git.log(root);
  expect(merge.parents).toHaveLength(2);
  await git.revert(root, merge.hash);
  expect(read('b')).toBe('ici\n');
});

test.concurrent('remises : fichiers non suivis compris, liste modifiée entre-temps', async () => {
  const { root, run, write, read, commit } = repo();
  write('a', '1\n');
  commit('départ');
  write('a', '2\n');
  write('nouveau', 'n\n');
  await git.stashPush(root, 'ma remise');
  expect((await git.status(root)).files).toEqual([]);
  const [stash] = await git.stashes(root);
  expect(stash.message).toContain('ma remise');
  const changes = await git.stashShow(root, stash.hash);
  expect(changes.map((c) => `${c.status} ${c.path}`)).toEqual(['M a', 'A nouveau']);
  expect(await git.content(root, changes[1].after, 'nouveau')).toBe('n\n');
  write('a', '3\n');
  run('stash', 'push', '-qm', 'autre');
  await expect(git.stashDo(root, 'drop', stash)).rejects.toThrow('a changé');
  await git.stashDo(root, 'pop', { ...stash, index: 1 });
  expect([read('a'), read('nouveau')]).toEqual(['2\n', 'n\n']);
  expect(await git.stashes(root)).toHaveLength(1);
});

test.concurrent('dépôt distant : suivi, divergence, branche distante, suppression prudente', async () => {
  const a = repo();
  const bare = tempDir('triskell-bare-');
  sh(bare, 'git', 'init', '-q', '--bare', '-b', 'master');
  a.write('a', '1\n');
  a.commit('un');
  await git.addRemote(a.root, bare);
  await git.push(a.root);
  await git.createBranch(a.root, 'fonction/x');
  a.write('x', 'x\n');
  a.commit('x');
  await git.push(a.root);
  await git.checkout(a.root, 'master');
  await expect(git.deleteBranch(a.root, 'fonction/x', false)).resolves.toBeDefined(); // envoyée : rien n'est perdu
  await git.createBranch(a.root, 'locale');
  a.write('y', 'y\n');
  a.commit('y');
  await git.checkout(a.root, 'master');
  await expect(git.deleteBranch(a.root, 'locale', false)).rejects.toThrow('not fully merged');
  await git.checkoutRemote(a.root, 'origin/fonction/x');
  expect(await git.status(a.root)).toMatchObject({ branch: 'fonction/x', upstream: 'origin/fonction/x' });
  await git.checkout(a.root, 'master');

  const b = repo();
  await git.addRemote(b.root, bare);
  b.run('pull', '-q', 'origin', 'master');
  b.run('branch', '-u', 'origin/master');
  b.write('b', 'b\n');
  b.commit('b');
  await git.push(b.root);
  a.write('a', '2\n');
  a.commit('deux');
  await git.fetch(a.root);
  expect((await git.branches(a.root)).find((x) => x.current)).toMatchObject({ name: 'master', ahead: 1, behind: 1 });
  expect((await git.log(a.root)).map((c) => c.subject)).toContain('b');
  await expect(git.pull(a.root)).rejects.toThrow(/fast-forward/);
  await git.pull(a.root, 'rebase');
  expect((await git.log(a.root)).slice(0, 2).map((c) => c.subject)).toEqual(['deux', 'b']);
});

test.concurrent('modifications mises de côté le temps d’une action : reprises, index compris, sinon gardées', async () => {
  const { root, run, write, read, commit } = repo();
  write('a.txt', text());
  write('b.txt', 'b\n');
  commit('départ');
  run('switch', '-qc', 'autre');
  write('a.txt', text({ 18: 'autre' }));
  write('neuf.txt', 'suivi là-bas\n');
  commit('autre');
  run('switch', '-q', 'master');
  // Une remise plus ancienne ne doit jamais être reprise à la place.
  write('b.txt', 'ancienne remise\n');
  await git.stashPush(root, 'ancienne');
  const go = (to: string) => git.carry(root, `vers ${to}`, () => git.checkout(root, to));
  expect(await go('autre')).toEqual({ kept: false });
  expect([read('b.txt'), (await git.stashes(root)).length]).toEqual(['b\n', 1]);
  run('switch', '-q', 'master');

  write('b.txt', 'indexé\n');
  run('add', 'b.txt');
  write('a.txt', text({ 2: 'à moi' }));
  write('perso.txt', 'non suivi\n');
  await expect(git.checkout(root, 'autre')).rejects.toThrow('would be overwritten by');
  const mine = run('status', '--porcelain');
  expect(await go('autre')).toEqual({ kept: false });
  expect([run('branch', '--show-current'), run('status', '--porcelain'), read('a.txt')]).toEqual(['autre', mine, text({ 2: 'à moi', 18: 'autre' })]);
  expect((await git.stashes(root)).map((s) => s.message)).toEqual(['On master: ancienne']);
  // L'action échoue : tout revient, index compris.
  await expect(go('absente')).rejects.toThrow('absente');
  expect([run('branch', '--show-current'), run('status', '--porcelain')]).toEqual(['autre', mine]);
  await go('master');

  // Même ligne des deux côtés : conflit, et la remise reste.
  write('a.txt', text({ 18: 'à moi' }));
  expect(await go('autre')).toEqual({ kept: true });
  expect((await git.status(root)).files.filter((f) => f.status === 'U').map((f) => f.path)).toEqual(['a.txt']);
  expect((await git.stashes(root)).length).toBe(2);
  run('reset', '-q', '--hard');
  run('clean', '-qfd');
  run('stash', 'drop', '-q');
  run('switch', '-q', 'master');

  // Fichier non suivi qui existe là-bas : le leur est intact, le nôtre reste dans la remise.
  write('neuf.txt', 'à moi\n');
  expect(await go('autre')).toEqual({ kept: true });
  expect(read('neuf.txt')).toBe('suivi là-bas\n');
  expect(await git.content(root, `${(await git.stashes(root))[0].hash}^3`, 'neuf.txt')).toBe('à moi\n');
});

test.concurrent('envoi refusé, puis récupération : modifications en cours, conflit, première fois sans suivi', async () => {
  const bare = tempDir('triskell-bare-');
  sh(bare, 'git', 'init', '-q', '--bare', '-b', 'master');
  const [a, b] = [repo(), repo()];
  a.write('a', text());
  a.commit('un');
  await git.addRemote(a.root, bare);
  await git.push(a.root);
  // Même nom de branche, mais aucun suivi.
  await git.addRemote(b.root, bare);
  b.run('fetch', '-q');
  b.run('reset', '-q', '--hard', 'origin/master');
  b.write('b', 'b\n');
  b.commit('b');
  a.write('a', text({ 2: 'a' }));
  a.commit('deux');
  await git.push(a.root);
  await expect(git.push(b.root)).rejects.toThrow('! [rejected]');
  b.write('a', text({ 18: 'en cours' }));
  await expect(git.pull(b.root, 'rebase')).rejects.toThrow('You have unstaged changes');
  expect(await git.carry(b.root, 'x', () => git.pull(b.root, 'rebase'))).toEqual({ kept: false });
  expect(b.read('a')).toBe(text({ 2: 'a', 18: 'en cours' }));
  await git.push(b.root);
  expect(await git.status(b.root)).toMatchObject({ upstream: 'origin/master', ahead: 0, behind: 0 });

  // La fusion s'arrête sur un conflit : les modifications attendent.
  a.write('a', text({ 2: 'autre a' }));
  a.commit('trois');
  await git.pull(a.root, 'merge');
  await git.push(a.root);
  b.run('stash', '-q');
  b.write('a', text({ 2: 'b' }));
  b.commit('quatre');
  b.run('stash', 'pop', '-q');
  expect(await git.carry(b.root, 'y', () => git.pull(b.root, 'merge'))).toEqual({ kept: true, error: expect.stringContaining('CONFLICT') });
  expect(await git.status(b.root)).toMatchObject({ operation: 'merge' });
  expect((await git.stashes(b.root)).map((s) => s.message)).toEqual(['On master: y']);
});

test('arbre des fichiers : dossiers seuls réunis, ordre, tous les fichiers', () => {
  const tree = fileTree(['z.txt', 'src/main/git.ts', 'src/main/api.ts', 'docs/a/b/c.md', 'src/x.ts', 'a.txt'].map((path) => ({ path })));
  const draw = (d: typeof tree): unknown => ({ ...Object.fromEntries(d.dirs.map((x) => [x.name, draw(x)])), files: d.files.map((f) => f.path) });
  expect(draw(tree)).toEqual({ 'docs/a/b': { files: ['docs/a/b/c.md'] }, src: { main: { files: ['src/main/api.ts', 'src/main/git.ts'] }, files: ['src/x.ts'] }, files: ['a.txt', 'z.txt'] });
  expect(tree.dirs[0].path).toBe('docs/a/b');
  expect(allFiles(tree.dirs[1]).map((f) => f.path)).toEqual(['src/main/api.ts', 'src/main/git.ts', 'src/x.ts']);
  expect(fileTree([])).toEqual({ name: '', path: '', dirs: [], files: [] });
});

test.concurrent('lignes ajoutées et supprimées : index, renommage, binaire, dépôt sans commit', async () => {
  const { root, run, write, commit } = repo();
  write('neuf é.txt', 'a\nb\n');
  run('add', '-A');
  expect(await git.stats(root)).toEqual({ staged: [['neuf é.txt', 2, 0]], changes: [] });
  write('vieux.txt', text());
  write('image', 'a\0b');
  commit('départ');
  // Windows refuse une tabulation dans un nom.
  const renamed = `renommé${WINDOWS ? ' ' : '\t'}ici.txt`;
  run('mv', 'vieux.txt', renamed);
  write(renamed, text({ 3: 'trois' }));
  run('add', '-A');
  write('image', 'c\0d');
  write('neuf é.txt', 'b\n');
  write('non suivi', 'x\n');
  expect(await git.stats(root)).toEqual({ staged: [[renamed, 1, 1]], changes: [['neuf é.txt', 0, 1]] });
});

test.concurrent('ignorés parmi les dossiers affichés, y compris depuis un sous-dossier ou un dossier ignoré', async () => {
  const { root, run, write } = repo();
  for (const d of ['build/sub', 'neuf/deep', 'src']) mkdirSync(join(root, d), { recursive: true });
  write('.gitignore', 'build/\n*.log\n');
  for (const f of ['build/sub/a', 'neuf/ok', 'neuf/é x.log', 'neuf/deep/y.log', 'src/suivi.log', 'src/z.log']) write(f, '');
  run('add', '-f', 'src/suivi.log');
  const at = async (from: string, ...dirs: string[]) => (await git.ignoredIn(root, join(root, from), dirs.map((d) => join(root, d)))).map((p) => p.slice(root.length + 1)).sort();
  expect(await at('.', '.')).toEqual(['build']);
  expect(await at('.', '.', 'neuf', 'src')).toEqual(['build', 'neuf/é x.log', 'src/z.log']);
  expect(await at('src', 'src')).toEqual(['src/z.log']);
  expect(await at('build/sub', 'build/sub')).toEqual(['build']);
});

test('graphe : fusion, colonnes réutilisées, racines', () => {
  const g = graph([['m', 'a', 'b'], ['a', 'r'], ['b', 'r'], ['r'], ['s']].map(([hash, ...parents]) => ({ hash, parents })));
  expect(g).toEqual([
    { lane: 0, through: [], up: [], down: [0, 1] },
    { lane: 0, through: [1], up: [0], down: [0] },
    { lane: 1, through: [0], up: [1], down: [0] },
    { lane: 0, through: [], up: [0], down: [] },
    { lane: 0, through: [], up: [], down: [] },
  ]);
});

test('différences de lignes : reconstruction exacte et minimale sur des textes aléatoires', () => {
  let seed = 7;
  const random = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
  const longest = (a: string[], b: string[]) => {
    let row = new Array(b.length + 1).fill(0);
    for (const x of a) row = b.reduce((next, y, j) => (next.push(x === y ? row[j] + 1 : Math.max(row[j + 1], next[j])), next), [0]);
    return row[b.length];
  };
  for (let i = 0; i < 400; i++) {
    const a = Array.from({ length: random(14) }, () => 'abcd'[random(4)]);
    const b = Array.from({ length: random(14) }, () => 'abcd'[random(4)]);
    const changes = diffLines(a, b);
    const out: string[] = [];
    let at = 0;
    for (const c of changes) {
      expect(c.oldStart).toBeGreaterThanOrEqual(at);
      out.push(...a.slice(at, c.oldStart));
      expect(out.length).toBe(c.start);
      out.push(...b.slice(c.start, c.start + c.count));
      at = c.oldStart + c.oldCount;
    }
    expect([...out, ...a.slice(at)]).toEqual(b);
    expect(changes.reduce((n, c) => n + c.count + c.oldCount, 0)).toBe(a.length + b.length - 2 * longest(a, b));
  }
  const far = diffLines(Array.from({ length: 5000 }, (_, i) => `a${i}`), Array.from({ length: 5000 }, (_, i) => `b${i}`));
  expect(far).toEqual([{ oldStart: 0, oldCount: 5000, start: 0, count: 5000 }]);
});

test.concurrent('blame du texte non enregistré, et référence absente hors de l’index', async () => {
  const { root, run, write, commit } = repo();
  write('é[1].txt', 'un\ndeux\n');
  const first = commit('premier : sujet');
  write('é[1].txt', 'un\ndeux bis\n');
  const second = commit('second');
  const { commits, lines, origins } = await git.blame(root, 'é[1].txt', 'un\nnouveau\ndeux bis\n');
  expect(lines.map((i) => commits[i].hash)).toEqual([first, '', second]);
  expect([origins[0], origins[2]]).toEqual([1, 2]);
  expect(commits[lines[0]]).toMatchObject({ author: 'T', subject: 'premier : sujet', path: 'é[1].txt' });
  expect(await git.base(root, 'é[1].txt')).toBe('un\ndeux bis\n');
  write('neuf', 'x');
  expect(await git.base(root, 'neuf')).toBeNull();
  await expect(git.blame(root, 'neuf', 'x')).rejects.toThrow();
  // Renommé depuis : chaque commit garde le nom d'alors.
  run('mv', 'é[1].txt', 'été.txt');
  commit('renommage');
  const renamed = await git.blame(root, 'été.txt', 'un\ndeux bis\n');
  expect(renamed.lines.map((i) => [renamed.commits[i].hash, renamed.commits[i].path])).toEqual([[first, 'é[1].txt'], [second, 'é[1].txt']]);
});

test.concurrent('historique : recherche par message, auteur ou identifiant', async () => {
  const { root, run, write } = repo();
  const made: Record<string, string> = {};
  const add = (name: string, message: string, author = 'T <t@example.com>', time = 0) => {
    write(name, `${message}\n`);
    run('add', '-A');
    run('-c', `user.name=${author.split(' <')[0]}`, 'commit', '-qm', message, `--author=${author}`, `--date=${1_700_000_000 + time} +0000`);
    return (made[message.split('\n')[0]] = run('rev-parse', 'HEAD'));
  };
  add('a', 'Départ (1.0) [x]', 'Zoé Martin <zoe@example.com>', 1);
  add('b', 'second\n\nLe détail parle de Facture.*', undefined, 2);
  add('a', 'troisième, relu par Zoé', undefined, 3);
  const subjects = async (options: Parameters<typeof git.log>[1]) => (await git.log(root, options)).map((c) => c.subject);
  expect(await subjects({ search: 'zoé' })).toEqual(['troisième, relu par Zoé', 'Départ (1.0) [x]']);
  expect(await subjects({ search: 'zoé', limit: 1 })).toEqual(['troisième, relu par Zoé']);
  expect(await subjects({ search: 'ZOE@example' })).toEqual(['Départ (1.0) [x]']);
  // Corps du message, et texte pris à la lettre.
  expect(await subjects({ search: ' facture.* ' })).toEqual(['second']);
  expect(await subjects({ search: '(1.0) [X]' })).toEqual(['Départ (1.0) [x]']);
  expect(await subjects({ search: '--all' })).toEqual([]);
  expect(await subjects({ search: '  ' })).toHaveLength(3);
  expect(await subjects({ search: made.second.slice(0, 7).toUpperCase() })).toEqual(['second']);
  // Dans un seul fichier.
  expect(await subjects({ search: 'zoé', path: 'b' })).toEqual([]);
  expect(await subjects({ search: made.second.slice(0, 9), path: 'a' })).toEqual([]);
  expect(await subjects({ search: made.second.slice(0, 9), path: 'b' })).toEqual(['second']);
  // Autre branche : par son identifiant, ou en cherchant partout.
  run('switch', '-qc', 'autre');
  const other = add('c', 'ailleurs', undefined, 4);
  run('switch', '-q', 'master');
  expect(await subjects({ search: 'ailleurs' })).toEqual([]);
  expect(await subjects({ search: 'ailleurs', all: true })).toEqual(['ailleurs']);
  expect(await subjects({ search: other.slice(0, 8) })).toEqual(['ailleurs']);
  // Une branche nommée comme un identifiant n'en est pas un.
  run('branch', 'cafe', 'autre');
  expect((await subjects({ search: 'cafe' })).length).toBe(other.startsWith('cafe') ? 1 : 0);
});

test.concurrent('comparer deux branches : fichiers, commits de chaque côté, ancêtre commun', async () => {
  const { root, run, write, commit } = repo();
  write('commun', text());
  write('vieux', text({ 1: 'autre contenu' }));
  const base = commit('départ');
  run('switch', '-qc', 'autre');
  run('mv', 'vieux', 'neuf');
  write('ajout é', 'x\n');
  const other = commit('sur autre');
  run('switch', '-q', 'master');
  write('ici', 'tout autre chose\n');
  const here = commit('sur master');
  const names = (c: { changes: { status: string; path: string }[] }) => c.changes.map((x) => `${x.status} ${x.path}`).sort();

  const whole = await git.compare(root, here, other);
  expect([whole.ahead.count, whole.behind.count]).toEqual([1, 1]);
  expect([whole.ahead.commits[0].subject, whole.behind.commits[0].subject]).toEqual(['sur autre', 'sur master']);
  expect(names(whole)).toEqual(['A ajout é', 'D ici', 'R neuf']);
  expect(whole.changes.find((c) => c.status === 'R')).toMatchObject({ from: 'vieux', before: here, after: other });
  const own = await git.compare(root, here, other, true);
  expect(names(own)).toEqual(['A ajout é', 'R neuf']);
  expect(own.changes[0].before).toBe(base);
  expect(await git.compare(root, here, here)).toEqual({ ahead: { count: 0, commits: [] }, behind: { count: 0, commits: [] }, changes: [] });
  expect((await git.branches(root)).map((b) => [b.name, b.hash]).sort()).toEqual([['autre', other], ['master', here]]);

  // Sans ancêtre commun, la comparaison reste entière.
  run('switch', '-q', '--orphan', 'seule');
  write('z', 'z\n');
  const alone = commit('seule');
  expect(names(await git.compare(root, here, alone, true))).toContain('D commun');
  await expect(git.compare(root, '--output=/tmp/x', here)).rejects.toThrow('invalide');
});

test.concurrent('versions d’un fichier : renommage suivi, ancien nom, suppression, fusion', async () => {
  const { root, run, write, commit } = repo();
  expect(await git.versionsOf(root, 'neuf é.txt', 10)).toEqual([]);
  write('vieux.txt', text());
  const first = commit('départ');
  write('vieux.txt', text({ 2: 'deux' }));
  commit('retouche');
  run('mv', 'vieux.txt', 'neuf é.txt');
  const renamed = commit('renomme');
  write('autre', 'x\n');
  commit('sans rapport');
  run('switch', '-qc', 'cote');
  write('neuf é.txt', text({ 2: 'deux', 18: 'dix-huit' }));
  commit('à côté');
  run('switch', '-q', 'master');
  write('autre', 'y\n');
  commit('encore');
  run('merge', '-q', '--no-edit', 'cote');
  const list = await git.versionsOf(root, 'neuf é.txt', 10);
  expect(list.map((v) => [v.subject, v.change.status, v.change.from, v.change.path])).toEqual([
    ['à côté', 'M', 'neuf é.txt', 'neuf é.txt'], ['renomme', 'R', 'vieux.txt', 'neuf é.txt'], ['retouche', 'M', 'vieux.txt', 'vieux.txt'], ['départ', 'A', 'vieux.txt', 'vieux.txt'],
  ]);
  expect(list[1]).toMatchObject({ hash: renamed, author: 'T', change: { before: `${renamed}^1`, after: renamed } });
  // Les deux textes se lisent avec les noms donnés.
  const { change } = list[2];
  expect(diffLines((await git.content(root, change.before, change.from)).split('\n'), (await git.content(root, change.after, change.path)).split('\n'))).toEqual([{ oldStart: 1, oldCount: 1, start: 1, count: 1 }]);
  expect(await git.versionsOf(root, 'neuf é.txt', 2)).toHaveLength(2);
  expect((await git.versionsOf(root, 'vieux.txt', 10)).at(-1)!.hash).toBe(first);
  expect(await git.versionsOf(root, 'absent', 10)).toEqual([]);
});

test.concurrent('index illisible un instant, remplacé par une autre commande : la lecture est reprise', async () => {
  const { root, write, commit } = repo();
  write('a.txt', 'un\n');
  commit('départ');
  const index = join(root, '.git', 'index');
  const close = () => (WINDOWS ? sh(root, 'icacls', index, '/deny', '*S-1-1-0:(R)') : chmodSync(index, 0));
  const open = () => (WINDOWS ? sh(root, 'icacls', index, '/remove:d', '*S-1-1-0') : chmodSync(index, 0o644));
  for (const [read, expected] of [
    [() => git.base(root, 'a.txt'), 'un\n'],
    [async () => (await git.blame(root, 'a.txt', 'un\n')).commits[0].subject, 'départ'],
    [async () => (await git.status(root)).branch, 'master'],
  ] as const) {
    close();
    const found = read();
    await new Promise((done) => setTimeout(done, 100));
    open();
    expect(await found).toBe(expected);
  }
  // Illisible pour de bon : l'échec finit par se dire.
  close();
  try {
    expect(await git.base(root, 'a.txt')).toBeNull();
    await expect(git.blame(root, 'a.txt', 'un\n')).rejects.toThrow('Permission denied');
  } finally {
    open();
  }
});
