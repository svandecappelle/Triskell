import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { testTask } from '../src/main/testing';
import { commandResults, fillCommand, readTestOutput, testCommand } from '../src/shared/test-command';
import type { TestItem } from '../src/shared/types';
import { project, settings } from './fixture';

test('commande de test : paramètres protégés selon les guillemets', () => {
  const values = { File: `a b/l'été $x_test.go`, Dir: 'a b', TestName: '.*' };
  const shell = (command: string) => execFileSync('/bin/sh', ['-c', fillCommand(`printf '<%s>' ${command}`, values)], { encoding: 'utf8' });
  expect(shell(`{File} '{File}' "{File}" pre{Dir}/x \\{Dir} "\\"{Dir}"`)).toBe(`<${values.File}><${values.File}><${values.File}><prea b/x><{Dir}><"a b>`);
  expect(shell(`--run=^{TestName}$ '--run=^{TestName}$' "--run=^{TestName}$" \${HOME:+{Dir}}`).startsWith('<--run=^.*$><--run=^.*$><--run=^.*$>')).toBe(true);
  expect(() => fillCommand('go test {Dir}', {})).toThrow('{Dir}');
});

test('commande de test : autre choix sur un serveur SSH', () => {
  const on = (go: any, remote: boolean) => testCommand({ ...settings(), testCommands: { go } }, 'go', remote);
  for (const remote of [false, true]) {
    expect(on('a', remote)).toEqual({ command: 'a' });
    expect(on({ command: 'a', all: 'b' }, remote)).toMatchObject({ command: 'a', all: 'b' });
    expect(on(undefined, remote)).toBeUndefined();
  }
  expect(on({ command: 'a', all: 'b', remote: false }, false)).toMatchObject({ command: 'a', all: 'b' });
  expect(on({ command: 'a', all: 'b', remote: false }, true)).toBeUndefined();
  expect(on({ command: 'a', all: 'b', remote: true }, true)).toMatchObject({ command: 'a', all: 'b' });
  // « all » de la commande locale ne doit pas servir sur le serveur.
  expect(on({ command: 'a', all: 'b', remote: 'c' }, true)).toEqual({ command: 'c' });
  expect(on({ command: 'a', remote: { command: 'c', all: 'd' } }, true)).toEqual({ command: 'c', all: 'd' });
});

const item = (name: string, target = '/p/a'): TestItem => ({ id: `go\0${target}\0${name}`, language: 'go', target, name });
const results = (asked: TestItem[], text: string, code: number) =>
  Object.fromEntries(commandResults(asked, readTestOutput(asked[0].language, text), text, code, (t) => ({ 'x/a': '/p/a', 'x/b': '/p/b', 't/a.t': '/p/t/a.t', 't/b.t': '/p/t/b.t' })[t]).map((e) => [e.id.split('\0').slice(1).join(' ').trim(), e.state]));

test('commande de test : lecture de go test au milieu d’autres sorties', () => {
  const verbose = [
    '\x1b[1;36mm\x1b[0m Building', 'FAIL', '\x1b[36m=== RUN   TestA\x1b[0m', '    a_test.go:3: détail', '=== RUN   TestA/sous', '\x1b[1;32m--- PASS: TestA (0.25s)\x1b[0m', '    --- PASS: TestA/sous (0.00s)',
    '=== RUN   TestB', '--- FAIL: TestB (0.00s)', '    a_test.go:9: raté', 'FAIL', '\x1b[1;31mFAIL\tx/a\t0.3s\x1b[0m', '=== RUN   TestA', '--- SKIP: TestA (0.00s)', 'PASS', 'ok  \tx/b\t0.1s', '?   \tx/c\t[no test files]',
  ].join('\r\n');
  expect(results([item(''), item('TestA'), item('TestB'), item('TestC'), item('', '/p/b'), item('TestA', '/p/b'), item('ExampleX', '/p/b')], verbose, 1)).toEqual({
    '/p/a': 'failed', '/p/a TestA': 'passed', '/p/a TestB': 'failed', '/p/a TestC': 'unknown', '/p/b': 'passed', '/p/b TestA': 'skipped', '/p/b ExampleX': 'skipped',
  });
  const [a, b] = readTestOutput('go', verbose).tests;
  expect([a.ms, a.output, b.output]).toEqual([250, expect.stringContaining('détail'), expect.stringContaining('raté')]);
  expect(b.output).not.toContain('détail');

  // Sans -v, la ligne du paquet suffit ; un linter en échec ensuite n'y change rien.
  expect(results([item('TestA')], 'ok  \tx/a\t(cached)\nlint: erreur\n', 1)).toEqual({ '/p/a TestA': 'passed' });
  expect(results([item('TestA')], 'ok  \tx/a\t0.1s [no tests to run]\n', 0)).toEqual({ '/p/a TestA': 'skipped' });
  expect(results([item('TestA')], 'a.go:1:1: syntax error\nFAIL\tx/a [build failed]\n', 1)).toEqual({ '/p/a TestA': 'failed' });
  // Arguments refusés, avec ou sans code d'erreur : jamais « réussi ».
  expect(results([item('TestA')], 'usage: …\n', 0)).toEqual({ '/p/a TestA': 'unknown' });
  expect(results([item('TestA')], 'commande introuvable\n', 127)).toEqual({ '/p/a TestA': 'failed' });
});

test('commande de test : pytest et prove', () => {
  const py = (name: string): TestItem => ({ id: `python\0/p/test_a.py\0${name}`, language: 'python', target: '/p/test_a.py', name });
  const run = 'test_a.py::test_ok PASSED [ 33%]\ntest_a.py::test_p[1 a] PASSED [ 66%]\ntest_a.py::test_p[2] FAILED [100%]\n=== 1 failed, 2 passed in 0.02s ===\n';
  expect(results([py(''), py('test_ok'), py('test_p')], run, 1)).toEqual({ '/p/test_a.py': 'failed', '/p/test_a.py test_ok': 'passed', '/p/test_a.py test_p[1 a]': 'passed', '/p/test_a.py test_p[2]': 'failed' });
  expect(results([py('test_ok')], '.\n1 passed in 0.01s\n', 0)).toEqual({ '/p/test_a.py test_ok': 'passed' });
  const pl = (target: string): TestItem => ({ id: `perl\0${target}\0`, language: 'perl', target, name: '' });
  expect(results([pl('/p/t/a.t'), pl('/p/t/b.t')], 't/a.t .. ok\nTest Summary Report\n-------------------\nt/b.t (Wstat: 256 Tests: 1 Failed: 1)\nResult: FAIL\n', 1)).toEqual({ '/p/t/a.t': 'passed', '/p/t/b.t': 'failed' });
});

test('commande de test : tâche d’un test, d’un paquet, de tout le projet, et vrai go test', async () => {
  const root = project();
  mkdirSync(join(root, 'sous dossier'));
  const file = join(root, 'sous dossier', 'x_test.go');
  writeFileSync(file, 'package x\n\nimport "testing"\n\nfunc TestX(t *testing.T) {}\nfunc TestXY(t *testing.T) { t.Fatal("non") }\n');
  const config = { ...settings(), testCommands: { go: { command: "go test -v -run '^{TestName}$' ./{Dir}", all: 'go test -v ./...' }, python: 'pytest {File}::{TestName}' } };
  const dir = join(root, 'sous dossier');
  const items = ['', 'TestX', 'TestXY'].map((name) => ({ ...item(name, dir), file }));
  const run = async (asked: TestItem[], all = false) => {
    const { task, targets } = await testTask(root, config, asked, all);
    const r = spawnSync('/bin/sh', ['-c', task.command], { cwd: task.cwd, encoding: 'utf8' });
    return Object.fromEntries(commandResults(asked, readTestOutput('go', r.stdout), r.stdout, r.status!, (t) => targets[t]).map((e) => [e.id.split('\0').slice(2).join(), e.state]));
  };
  // go refuse un dossier avec une espace : c'est bien la commande qui le dit.
  expect((await testTask(root, config, [items[1]], false)).task).toMatchObject({ command: "go test -v -run '^TestX$' ./'sous dossier'", cwd: root, name: 'TestX' });
  const clean = join(root, 'x');
  mkdirSync(clean);
  writeFileSync(join(clean, 'x_test.go'), 'package x\n\nimport "testing"\n\nfunc TestX(t *testing.T) {}\nfunc TestXY(t *testing.T) { t.Fatal("non") }\n');
  const asked = ['', 'TestX', 'TestXY'].map((name) => ({ ...item(name, clean), file: join(clean, 'x_test.go') }));
  expect(await run([asked[1]])).toEqual({ TestX: 'passed' });
  expect(await run(asked)).toEqual({ '': 'failed', TestX: 'passed', TestXY: 'failed' });
  expect(await run(asked, true)).toMatchObject({ TestX: 'passed', TestXY: 'failed' });

  const py = { id: 'p', language: 'python' as const, target: join(root, 'test_app.py'), name: '', file: join(root, 'test_app.py') };
  expect((await testTask(root, config, [py], false)).task.command).toBe('pytest test_app.py');
  expect((await testTask(root, config, [{ ...py, name: 'test_param[1]' }], false)).task.command).toBe("pytest test_app.py::'test_param[1]'");
  await expect(testTask(root, { ...config, testCommands: { go: {} as any } }, [asked[0]], false)).rejects.toThrow('testCommands.go');
  // Module dans un sous-dossier : la commande part de là.
  mkdirSync(join(root, 'svc', 'in'), { recursive: true });
  writeFileSync(join(root, 'svc', 'go.mod'), 'module svc\n');
  execFileSync('rm', [join(root, 'go.mod')]);
  const inner = { ...item('TestX', join(root, 'svc', 'in')), file: join(root, 'svc', 'in', 'x_test.go') };
  expect(await testTask(root, { ...config, testCommands: { go: 'outil {Dir} {File}' } }, [inner], false)).toMatchObject({ task: { command: 'outil in in/x_test.go', cwd: join(root, 'svc') }, targets: { 'svc/in': join(root, 'svc', 'in') } });
});
