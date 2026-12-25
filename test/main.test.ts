import { mkdirSync, readFileSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import * as files from '../src/main/files';
import * as git from '../src/main/git';
import { TestRunner } from '../src/main/testing';
import type { TestEvent } from '../src/shared/types';
import { has, project, settings, sh, sleep, tempDir, until } from './fixture';

test('fichiers : conflit sur le disque, binaire, latin-1, renommage sans écrasement', async () => {
  const root = project();
  const path = join(root, 'app.py');
  const { mtime } = await files.readText(path);
  const next = await files.writeText(path, 'x = 1\n', mtime);
  utimesSync(path, new Date(), new Date(Date.now() + 5000));
  await expect(files.writeText(path, 'y', next)).rejects.toThrow('CONFLICT');
  expect(readFileSync(path, 'utf8')).toBe('x = 1\n');
  writeFileSync(join(root, 'bin'), Buffer.from([1, 0, 2]));
  await expect(files.readText(join(root, 'bin'))).rejects.toThrow('binaire');
  writeFileSync(join(root, 'latin'), Buffer.from([0x63, 0xe9]));
  await expect(files.readText(join(root, 'latin'))).rejects.toThrow('UTF-8');
  await expect(files.move(path, join(root, 'main.go'))).rejects.toThrow('existe déjà');
});

test('recherche, parcours et frontière du dossier', async () => {
  const root = project();
  mkdirSync(join(root, 'node_modules'));
  writeFileSync(join(root, 'node_modules', 'x.js'), 'Calc');
  symlinkSync('/', join(root, 'racine'));
  const options = { regex: false, caseSensitive: false, wholeWord: false, files: '', ignored: false };
  const search = async (query: string, more: Partial<typeof options> = {}, ...rest: [Record<string, string>?, string[]?]) =>
    (await files.search(root, query, { ...options, ...more }, ...rest)).files.map((f) => f.path.slice(root.length + 1));
  expect(await search('calc::ADD')).toEqual(['main.pl', 't/calc.t']);
  expect(await search('calc::ADD', { caseSensitive: true })).toEqual([]);
  expect(await search('calc::add', { files: '*.pl' })).toEqual(['main.pl']);
  expect(await search('calc::add', { files: '!t/' })).toEqual(['main.pl']);
  expect(await search('calc::add', { files: 't' })).toEqual(['t/calc.t']);
  expect(await search('calc::add', { files: 'lib/*, *.t, !bad*' })).toEqual(['t/calc.t']);
  expect(await search('inédit', {}, { [join(root, 'app.py')]: 'inédit' })).toEqual(['app.py']);
  // Les fichiers ignorés par Git sont écartés, dossiers compris.
  sh(root, 'git', 'init', '-q');
  writeFileSync(join(root, '.gitignore'), 't/\nmain.pl\n');
  expect(await search('calc::add', {}, {}, await git.ignored(root))).toEqual([]);
  expect(await git.ignored(tempDir('triskell-sans-git-'))).toEqual([]);
  writeFileSync(join(root, 'long.txt'), 'zz\n'.repeat(6000));
  const long = await files.search(root, 'zz', options);
  expect([long.truncated, long.files[0].hits.length]).toEqual([true, 5000]);
  expect(files.isInside('/a/b', '/a/bc')).toBe(false);
  expect(files.isInside('/a/b', '/a/b/..c')).toBe(true);
});

test('surveillance : modification signalée, dossiers ignorés passés sous silence', async () => {
  const root = project();
  mkdirSync(join(root, '__pycache__'));
  const seen: string[] = [];
  const stop = files.watchTree(root, (p) => seen.push(...p));
  await sleep(200);
  writeFileSync(join(root, '__pycache__', 'a'), '');
  writeFileSync(join(root, 'lib', 'Calc.pm'), '1;');
  await sleep(700);
  stop();
  expect(seen).toContain(join(root, 'lib', 'Calc.pm'));
  expect(seen.some((p) => p.includes('__pycache__'))).toBe(false);
});

test('Git : du dépôt vide au commit, au diff et à la branche', async () => {
  const root = project();
  expect((await git.status(root)).repo).toBe(false);
  await git.init(root);
  sh(root, 'git', 'config', 'user.email', 'test@example.com');
  sh(root, 'git', 'config', 'user.name', 'Test');
  sh(root, 'git', 'config', 'commit.gpgsign', 'false');
  await git.stage(root, ['app.py', 'main.go']);
  await git.unstage(root, ['main.go']);
  expect((await git.status(root)).files.filter((f) => f.staged).map((f) => f.path)).toEqual(['app.py']);
  await git.commit(root, '-premier « commit »');
  expect((await git.log(root))[0].subject).toBe('-premier « commit »');
  writeFileSync(join(root, 'app.py'), 'modifié\n');
  expect(await git.content(root, '', 'app.py')).toContain('def add');
  await git.discard(root, ['app.py']);
  expect(readFileSync(join(root, 'app.py'), 'utf8')).toContain('def add');
  await git.createBranch(root, 'essai');
  expect((await git.branches(root)).some((b) => b.name === 'essai' && b.current)).toBe(true);
  await expect(git.push(root)).rejects.toThrow('Aucun dépôt distant');
});

test.skipIf(!has('debugpy'))('tests Go, pytest et prove : découverte et résultats', async () => {
  const root = project();
  const last = new Map<string, TestEvent>();
  const runner = new TestRunner(root, settings, join(__dirname, '..', 'resources'), (e) => last.set(e.id, { ...last.get(e.id), ...e }));
  const { items, errors } = await runner.discover();
  expect(errors).toEqual([]);
  expect(items.map((i) => i.name).filter(Boolean)).toEqual(['TestAdd', 'TestBad', 'TestSkip', 'test_ok', 'test_ko', 'test_param[1]', 'test_param[2]', 'test_skip']);
  await runner.run(items);
  const state = (name: string) => last.get(items.find((i) => i.name === name || i.target.endsWith(name))!.id)!;
  expect(state('TestAdd').state).toBe('passed');
  expect(state('TestBad')).toMatchObject({ state: 'failed', output: expect.stringContaining('échec voulu') });
  expect(state('TestSkip').state).toBe('skipped');
  expect(state('test_ok').state).toBe('passed');
  expect(state('test_ko')).toMatchObject({ state: 'failed', output: expect.stringContaining('assert 1 == 2') });
  expect(state('test_param[2]').state).toBe('passed');
  expect(state('test_skip').state).toBe('skipped');
  expect(state('calc.t').state).toBe('passed');
  expect(state('bad.t')).toMatchObject({ state: 'failed', output: expect.stringContaining('faux') });
  // Un seul test ciblé, puis une erreur de compilation Go.
  last.clear();
  await runner.run(items.filter((i) => i.name === 'TestAdd'));
  expect([...last.values()].map((e) => e.state)).toEqual(['passed']);
  writeFileSync(join(root, 'main.go'), 'package main\nfunc {');
  await runner.run(items.filter((i) => i.name === 'TestAdd'));
  expect(state('TestAdd')).toMatchObject({ state: 'failed', output: expect.stringContaining('syntax error') });
});

test('tests : relance pendant un lancement, exemple Go sans sortie attendue', async () => {
  const root = project();
  const events: TestEvent[] = [];
  const runner = new TestRunner(root, settings, join(__dirname, '..', 'resources'), (e) => events.push(e));
  writeFileSync(join(root, 't', 'lent.t'), 'use Test::More tests => 1;\nsleep 20 if !-e "pret";\nok(1);\n');
  const slow = (await runner.discover()).items.filter((i) => i.target.endsWith('lent.t'));
  const first = runner.run(slow);
  await until(() => events.some((e) => e.state === 'running'), 'premier lancement');
  writeFileSync(join(root, 'pret'), '');
  await Promise.all([first, runner.run(slow), runner.run(slow)]);
  expect(events.at(-1)).toMatchObject({ id: slow[0].id, state: 'passed' });
  expect(events.map((e) => e.state).filter((s) => s === 'passed')).toHaveLength(1);
  writeFileSync(join(root, 'ex_test.go'), 'package main\n\nfunc ExampleAdd() { Add(1, 2) }\n');
  await runner.run([{ id: 'x', language: 'go', target: root, name: 'ExampleAdd' }]);
  expect(events.at(-1)!.state).toBe('skipped');
});
