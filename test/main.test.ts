import { mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from '../src/main/paths';
import { expect, test } from 'vitest';
import * as files from '../src/main/files';
import * as git from '../src/main/git';
import { TestRunner } from '../src/main/testing';
import { watchTree } from '../src/main/watch';
import type { TestEvent } from '../src/shared/types';
import { PERL, project, PYTEST_PATH, settings, sh, sleep, tempDir, until } from './fixture';

test('fichiers : conflit sur le disque, binaire, renommage sans écrasement', async () => {
  const root = project();
  const path = join(root, 'app.py');
  const { mtime } = await files.readText(path);
  const next = await files.writeText(path, 'x = 1\n', mtime);
  utimesSync(path, new Date(), new Date(Date.now() + 5000));
  await expect(files.writeText(path, 'y', next)).rejects.toThrow('CONFLICT');
  expect(readFileSync(path, 'utf8')).toBe('x = 1\n');
  writeFileSync(join(root, 'bin'), Buffer.from([1, 0, 2]));
  await expect(files.readText(join(root, 'bin'))).rejects.toThrow('binaire');
  await expect(files.move(path, join(root, 'main.go'))).rejects.toThrow('existe déjà');
});

test('recherche, parcours et frontière du dossier', async () => {
  const root = project();
  mkdirSync(join(root, 'node_modules'));
  writeFileSync(join(root, 'node_modules', 'x.js'), 'Calc');
  // Un lien qui sort du dossier n'est pas suivi ; « junction » : sous Windows, un autre lien demande des droits particuliers.
  const outside = tempDir('triskell-ailleurs-');
  writeFileSync(join(outside, 'x.pl'), 'Calc::add');
  symlinkSync(outside, join(root, 'dehors'), 'junction');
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

test('langages présents : dépendances écartées, arrêt dès que tous sont vus, limite', async () => {
  const root = tempDir('triskell-langages-');
  const add = (name: string) => (mkdirSync(join(root, name, '..'), { recursive: true }), writeFileSync(join(root, name), ''));
  add('README.md');
  add('node_modules/x/outil.py');
  add('.venv/lib/a.pl');
  expect(await files.languages(root)).toEqual([]);
  add('src/interne/types.pyi');
  expect(await files.languages(root)).toEqual(['python']);
  add('src/main.go');
  add('t/base.t');
  expect((await files.languages(root)).sort()).toEqual(['go', 'perl', 'python']);
  // Le plus proche de la racine d'abord.
  add('zero.pm');
  expect(await files.languages(root, 1)).toEqual(['perl']);
  expect(await files.languages(join(root, 'absent'))).toEqual([]);
});

test('surveillance : modification signalée, dossiers ignorés passés sous silence', async () => {
  const root = project();
  mkdirSync(join(root, '__pycache__'));
  const seen: string[] = [];
  const stop = watchTree(root, (p) => seen.push(...p));
  await sleep(200);
  writeFileSync(join(root, '__pycache__', 'a'), '');
  writeFileSync(join(root, 'lib', 'Calc.pm'), '1;');
  await sleep(700);
  stop();
  expect(seen).toContain(join(root, 'lib', 'Calc.pm'));
  expect(seen.some((p) => p.includes('__pycache__'))).toBe(false);
});

test('surveillance : fichier remplacé plusieurs fois, dossiers créés, renommés, supprimés puis recréés', async () => {
  const root = tempDir('triskell-remplace-');
  mkdirSync(join(root, 'src'));
  mkdirSync(join(root, 'node_modules', 'x'), { recursive: true });
  writeFileSync(join(root, 'src', 'a.txt'), '0');
  let seen: string[] = [];
  const stop = watchTree(root, (p) => seen.push(...p));
  await sleep(200);
  const step = async (act: () => void, ...expected: string[]) => {
    seen = [];
    act();
    await until(() => expected.every((p) => seen.includes(join(root, p))), `${expected} : ${seen}`);
    await sleep(300);
  };
  // Comme vim, « sed -i » ou « git checkout ».
  const replace = (file: string) => (writeFileSync(join(root, 'neuf'), String(Math.random())), renameSync(join(root, 'neuf'), join(root, file)));
  for (let i = 0; i < 3; i++) await step(() => replace('src/a.txt'), 'src/a.txt');
  await step(() => (mkdirSync(join(root, 'n1/n2'), { recursive: true }), writeFileSync(join(root, 'n1/n2/f'), '')), 'n1/n2/f');
  await step(() => replace('n1/n2/f'), 'n1/n2/f');
  await step(() => renameSync(join(root, 'n1'), join(root, 'm1')), 'n1', 'm1');
  await step(() => replace('m1/n2/f'), 'm1/n2/f');
  await step(() => rmSync(join(root, 'm1'), { recursive: true }), 'm1');
  await step(() => mkdirSync(join(root, 'm1')), 'm1');
  await step(() => writeFileSync(join(root, 'm1/g'), ''), 'm1/g');
  seen = [];
  writeFileSync(join(root, 'node_modules/x/y'), '');
  await sleep(500);
  expect(seen).toEqual([]);
  stop();
  writeFileSync(join(root, 'src/b.txt'), '');
  await sleep(500);
  expect(seen).toEqual([]);
});

test('surveillance : rien d’oublié quand trop de fichiers changent d’un coup', async () => {
  const root = tempDir('triskell-rafale-');
  for (const d of ['src', 'node_modules']) mkdirSync(join(root, d));
  writeFileSync(join(root, 'src', 'parti'), '');
  let seen: string[] = [];
  const stop = watchTree(root, (p) => seen.push(...p));
  await sleep(300);
  // Deux rafales : la seconde ne compte pas sur le rattrapage de la première. Sans pause, Windows perd des signaux.
  for (const turn of [1, 2]) {
    seen = [];
    if (turn === 2) rmSync(join(root, 'src', 'parti'));
    for (let i = 0; i < 1000; i++) writeFileSync(join(root, 'src', `un-nom-assez-long-pour-remplir-le-tampon-${i}`), String(turn));
    writeFileSync(join(root, 'node_modules', 'x'), String(turn));
    writeFileSync(join(root, 'dernier'), String(turn));
    await until(() => seen.includes(join(root, 'dernier')) && new Set(seen.filter((p) => p.includes('tampon'))).size === 1000, `rafale ${turn}`);
    // Un fichier disparu : lui-même, ou son dossier.
    if (turn === 2) expect(seen.some((p) => [join(root, 'src'), join(root, 'src', 'parti')].includes(p))).toBe(true);
    expect(seen.filter((p) => p.includes('node_modules/'))).toEqual([]);
    await sleep(500);
  }
  stop();
});

test('surveillance : commit, branche et fetch faits dans un terminal, dépôt entier, sous-dossier ou copie de travail', async () => {
  const origin = tempDir('triskell-origine-');
  sh(origin, 'git', 'init', '-q', '--bare', '-b', 'master');
  const root = tempDir('triskell-surveille-');
  const run = (at: string, ...args: string[]) => sh(at, 'git', ...args);
  run(root, 'init', '-q', '-b', 'master');
  for (const [k, v] of [['user.email', 't@example.com'], ['user.name', 'T'], ['commit.gpgsign', 'false']]) run(root, 'config', k, v);
  run(root, 'remote', 'add', 'origin', origin);
  mkdirSync(join(root, 'sous'));
  writeFileSync(join(root, 'sous', 'a.txt'), 'a');
  run(root, 'add', '-A');
  run(root, 'commit', '-qm', 'départ');
  const copy = join(tempDir('triskell-copie-'), 'copie');
  run(root, 'worktree', 'add', '-q', '-b', 'copie', copy);

  for (const [open, repo] of [[root, root], [join(root, 'sous'), root], [copy, copy]]) {
    let seen: string[] = [];
    const stop = watchTree(open, (p) => seen.push(...p));
    await sleep(300);
    const step = async (what: string, act: () => unknown) => {
      seen = [];
      act();
      await until(() => seen.some((p) => p.startsWith(join(open, '.git/'))), `${what} dans ${open}`);
      await sleep(400);
      expect(seen.filter((p) => /\.lock$|objects|logs/.test(p))).toEqual([]);
    };
    // Deux fois : la référence est remplacée à chaque commit, pas réécrite.
    for (const n of [1, 2]) {
      await step('index', () => (writeFileSync(join(repo, 'sous', 'a.txt'), `${open}${n}`), run(repo, 'add', '-A')));
      await step('commit', () => run(repo, 'commit', '-qm', `n${n}`));
    }
    await step('push', () => run(repo, 'push', '-q', 'origin', 'HEAD'));
    await step('branche', () => run(repo, 'switch', '-qc', `b${open.length}`));
    // Lire l'état ne doit pas relancer la surveillance.
    seen = [];
    await git.status(open);
    await sleep(500);
    expect(seen).toEqual([]);
    stop();
  }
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

test.skipIf(!PYTEST_PATH || !PERL)('tests Go, pytest et prove : découverte et résultats', async () => {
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

test('tests Python : liste lue dans le source, sans pytest, avec une commande de test', async () => {
  const root = tempDir('triskell-source-');
  writeFileSync(join(root, 'conftest.py'), 'import module_absent\n');
  writeFileSync(join(root, 'test_a.py'), 'import pytest\n\n\nclass TestCas:\n    def test_a(self): pass\n\n\n@pytest.mark.parametrize("n", [1, 2])\ndef test_param(n): pass\n');
  writeFileSync(join(root, 'test_vide.py'), 'class TestVide:\n    pass\n');
  // Un interpréteur absent : le lancer serait une erreur.
  const discover = (python: any, remote = false) =>
    new TestRunner(root, () => ({ ...settings(), tools: { python: '/absent/python' }, testCommands: { python } }), join(__dirname, '..', 'resources'), () => {}, remote).discover();
  const names = ['', 'TestCas::test_a', 'test_param'];
  const found = await discover('pytest {File}::{TestName}');
  expect(found.errors).toEqual([]);
  expect(found.items.map((i) => i.name)).toEqual(names);
  expect(found.items[0]).toMatchObject({ language: 'python', target: join(root, 'test_a.py') });
  // « remote: false » rend le lanceur intégré sur un serveur ; il échoue, la liste reste.
  expect((await discover({ command: 'pytest {File}', remote: false })).errors).toEqual([]);
  const builtin = await discover({ command: 'pytest {File}', remote: false }, true);
  expect(builtin.errors).toEqual([expect.stringContaining('python est introuvable')]);
  expect(builtin.items.map((i) => i.name)).toEqual(names);
});

test.skipIf(!PYTEST_PATH)('tests Python : ce que pytest ne peut pas charger est lu dans le source, avec la cause', async () => {
  const root = tempDir('triskell-import-');
  writeFileSync(join(root, 'test_bon.py'), 'import pytest\n\n\n@pytest.mark.parametrize("n", [1, 2])\ndef test_param(n): pass\n');
  for (const n of [1, 2, 3, 4]) writeFileSync(join(root, `test_ko${n}.py`), 'import module_absent\n\n\ndef test_ko(): pass\n');
  const runner = new TestRunner(root, settings, join(__dirname, '..', 'resources'), () => {});
  const some = await runner.discover();
  expect(some.items.map((i) => i.name).filter(Boolean)).toEqual(['test_param[1]', 'test_param[2]', 'test_ko', 'test_ko', 'test_ko', 'test_ko']);
  expect(some.errors).toHaveLength(1);
  expect(some.errors[0]).toContain("test_ko1.py, test_ko2.py, test_ko3.py et 1 autre(s) : ModuleNotFoundError: No module named 'module_absent'");
  // Un conftest.py en défaut arrête pytest avant toute recherche.
  writeFileSync(join(root, 'conftest.py'), 'import module_absent\n');
  const all = await runner.discover();
  expect(all.items.map((i) => i.name).filter(Boolean).sort()).toEqual(['test_ko', 'test_ko', 'test_ko', 'test_ko', 'test_param']);
  expect(all.errors[0]).toContain('conftest.py');
  expect(all.errors[0]).toContain("No module named 'module_absent'");
});

test('tests pytest : découverte quand seul python_files désigne les fichiers', async () => {
  const root = tempDir('triskell-motifs-');
  mkdirSync(join(root, 'tests', 'api'), { recursive: true });
  writeFileSync(join(root, 'setup.cfg'), '[tool:pytest]\npython_files = tests/*/*.py\n');
  writeFileSync(join(root, 'tests', 'api', 'admin.py'), 'def test_a(): pass\n');
  // Lus dans le source, puis par pytest s'il est là.
  for (const python of ['pytest {File}::{TestName}', ...(PYTEST_PATH ? [''] : [])]) {
    const { items, errors } = await new TestRunner(root, () => ({ ...settings(), testCommands: { python } }), join(__dirname, '..', 'resources'), () => {}).discover();
    expect([items.map((i) => i.name), errors]).toEqual([['', 'test_a'], []]);
  }
});

test.skipIf(!PERL)('tests : relance pendant un lancement, exemple Go sans sortie attendue', async () => {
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

test('tests arrêtés : un résultat déjà connu reste, les autres redeviennent inconnus', async () => {
  const root = tempDir('triskell-arret-');
  writeFileSync(join(root, 'go.mod'), 'module exemple.fr/arret\n\ngo 1.24\n');
  writeFileSync(join(root, 'a_test.go'), 'package arret\n\nimport (\n\t"testing"\n\t"time"\n)\n\nfunc TestVite(t *testing.T) {}\nfunc TestLent(t *testing.T) { time.Sleep(time.Minute) }\nfunc TestJamais(t *testing.T) {}\n');
  const last = new Map<string, string | undefined>();
  const runner: TestRunner = new TestRunner(root, settings, join(__dirname, '..', 'resources'), (e) => {
    const name = e.id.split('\0')[2];
    last.set(name, e.state);
    // Le premier a réussi, mais « go test » tourne encore.
    if (name === 'TestLent' && last.get('TestVite') === 'passed') runner.stop();
  });
  const items = (await runner.discover()).items;
  const expected = { TestVite: 'passed', TestLent: 'unknown', TestJamais: 'unknown' };
  await runner.run(items.filter((i) => i.name));
  expect(Object.fromEntries(last)).toEqual(expected);
  // Le paquet entier : lui non plus n'a pas fini.
  last.clear();
  await runner.run(items);
  expect(Object.fromEntries(last)).toEqual({ '': 'unknown', ...expected });
}, 120_000);
