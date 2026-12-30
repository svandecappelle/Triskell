/** Assistant des commandes de test : propositions, réglages écrits, programme annoncé. */
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, WINDOWS } from '../src/main/paths';
import { terminalProgram } from '../src/main/shells';
import { expect, test } from 'vitest';
import { loadSettings, saveTestCommands, testCommandScopes } from '../src/main/settings';
import { checkCommands, currentCommands, EMPTY, runnerName, templates, writeCommands } from '../src/shared/test-setup';
import type { Settings } from '../src/shared/types';
import { PERL, project, settings, tempDir } from './fixture';

const using = (go: any): Settings => ({ ...settings(), testCommands: { go } });
const c = (over: object) => ({ ...EMPTY, ...over });

test('modèles : acceptés tels quels, relus à l’identique ; ceux des réglages d’abord', () => {
  for (const language of ['go', 'python', 'perl'] as const) {
    const [{ commands }] = templates(settings(), language);
    expect(checkCommands(commands)).toEqual({});
    expect(currentCommands({ ...settings(), testCommands: { [language]: writeCommands(undefined, false, commands) } }, language, true)).toEqual(commands);
  }
  const own = { ...settings(), testTemplates: { Equipe: { go: { command: 't {Dir}', coverage: 'v {Profile}' }, perl: 'p {File}' }, Annule: null } } as unknown as Settings;
  expect(templates(own, 'go').map((t) => t.name)).toEqual(['Equipe', 'Commandes habituelles']);
  expect(templates(own, 'go')[0].commands).toEqual(c({ command: 't {Dir}', coverage: 'v {Profile}' }));
  expect(templates(own, 'perl')[0].commands).toEqual(c({ command: 'p {File}' }));
  expect(templates(own, 'python')).toHaveLength(1);
});

test('commandes habituelles : elles lancent vraiment les tests', () => {
  const root = project();
  const run = (language: 'go' | 'perl', key: 'command' | 'all' | 'coverage' | 'coverageAll', file = '') => {
    const command = templates(settings(), language, WINDOWS)[0].commands[key].replaceAll('{TestName}', 'TestAdd').replaceAll('{Dir}', '.').replaceAll('{File}', file).replaceAll('{Profile}', 'c.out');
    const { file: program, args } = terminalProgram(settings(), { name: '', source: 'test', command, cwd: root });
    return spawnSync(program, args, { cwd: root, encoding: 'utf8' }).stdout;
  };
  expect(run('go', 'command')).toMatch(/--- PASS: TestAdd[^]*ok/);
  expect(run('go', 'all')).toContain('--- FAIL: TestBad');
  for (const key of ['coverage', 'coverageAll'] as const) {
    rmSync(join(root, 'c.out'), { force: true });
    run('go', key);
    expect(readFileSync(join(root, 'c.out'), 'utf8')).toContain('main.go:');
  }
  if (!PERL) return;
  expect(run('perl', 'command', 't/calc.t')).toContain('ok 1 - somme');
  expect(run('perl', 'all')).toContain('not ok 1 - faux');
}, 180_000);

test('commandes refusées avec leur raison', () => {
  expect(checkCommands(EMPTY)).toEqual({});
  expect(Object.keys(checkCommands(c({ all: 'x' })))).toEqual(['command']);
  expect(checkCommands(c({ command: 'make test' })).command).toContain('{File}');
  expect(checkCommands(c({ command: 't {FunctionName}' }))).toEqual({});
  expect(Object.keys(checkCommands(c({ command: 't', all: 'x {FunctionName}' })))).toEqual(['command', 'all']);
  expect(Object.keys(checkCommands(c({ command: 't {Dir}', all: 'x {Dir}', debug: 'd', coverageAll: 'v' })))).toEqual(['debug', 'coverageAll', 'coverage', 'all']);
});

test('réglages : ce que l’assistant ne connaît pas est gardé, le serveur reste à part', () => {
  const run = c({ command: 'n {Dir}' });
  expect(writeCommands('a', true, run)).toEqual({ command: 'n {Dir}' });
  expect(writeCommands({ command: 'a', all: 'b', remote: true, autre: 1 } as any, true, run)).toEqual({ command: 'n {Dir}', remote: true, autre: 1 });
  expect(writeCommands({ command: 'a', all: 'b' }, false, EMPTY)).toBeUndefined();
  // Commandes propres au serveur.
  for (const remote of ['s', { command: 's', all: 't' }, false]) {
    const config = { command: 'a', all: 'b', remote };
    const next = writeCommands(config, true, run);
    expect(next).toEqual({ command: 'a', all: 'b', remote: { command: 'n {Dir}' } });
    expect(currentCommands(using(next), 'go', true)).toEqual(run);
    expect(currentCommands(using(next), 'go', false)).toMatchObject({ command: 'a', all: 'b' });
    expect(writeCommands(config, true, EMPTY)).toEqual({ command: 'a', all: 'b', remote: false });
  }
  expect(() => writeCommands({ command: 'a', remote: 's' }, false, EMPTY)).toThrow('serveur');
});

test('fichier du projet : autres réglages intacts, valeurs de l’utilisateur annulées si on les retire', () => {
  const root = tempDir('triskell-reglages-');
  const path = join(root, '.triskell', 'settings.json');
  mkdirSync(join(root, '.triskell'));
  writeFileSync(path, JSON.stringify({ tabSize: 8, inconnu: [1], testCommands: { python: 'p', go: 'x' } }));
  const own = { testCommands: { go: { command: 'u {Dir}', debug: 'd {Port}', coverage: { command: 'v', all: 'w' } } } };
  const now = () => currentCommands(loadSettings(root, true, own), 'go', false);
  const run = c({ command: 'n {Dir}', coverage: 'm {Profile}' });
  saveTestCommands(root, 'go', writeCommands(undefined, false, run), own);
  expect(now()).toEqual(run);
  expect(JSON.parse(readFileSync(path, 'utf8'))).toMatchObject({ tabSize: 8, inconnu: [1], testCommands: { python: 'p' } });
  saveTestCommands(root, 'go', undefined, own);
  expect(now()).toEqual(EMPTY);
  expect(runnerName(loadSettings(root, true, own), 'go', false)).toBe('lanceur intégré');
  saveTestCommands(root, 'go', undefined, {});
  expect(JSON.parse(readFileSync(path, 'utf8')).testCommands).toEqual({ python: 'p' });
  writeFileSync(path, '{ pas du json');
  expect(() => saveTestCommands(root, 'go', 'x', {})).toThrow('illisibles');
  expect(readFileSync(path, 'utf8')).toBe('{ pas du json');
});

test('réglages globaux : suivis par le projet, sauf ce qu’il redéfinit', () => {
  const root = tempDir('triskell-reglages-');
  const path = join(root, '.triskell', 'settings.json');
  const own = { tasks: [{ name: 'g', command: 'g' }], launch: [{ name: 'l', language: 'go' as const, program: '.' }], tools: { go: '/g', ruff: '/r' }, testCommands: { go: { command: 'g {Dir}', debug: 'd {Port}' }, perl: 'p {File}' } };
  const now = () => loadSettings(root, true, own);
  expect(now()).toMatchObject(own);
  mkdirSync(join(root, '.triskell'));
  // Fichier tel que Triskell le créait : ses listes vides n'effacent pas les globales.
  writeFileSync(path, JSON.stringify({ tools: {}, launch: [], tasks: [] }));
  expect(now()).toMatchObject(own);
  writeFileSync(path, JSON.stringify({ tools: { go: '/p' }, tasks: [{ name: 'p', command: 'p' }] }));
  expect(now()).toMatchObject({ tools: { go: '/p', ruff: '/r' }, tasks: [{ name: 'p' }], launch: own.launch });
  expect(now().tasks).toHaveLength(1);
  // Redéfinies, puis de nouveau semblables : le projet ne garde rien.
  saveTestCommands(root, 'go', { command: 'n {Dir}' }, own);
  expect(currentCommands(now(), 'go', false)).toEqual(c({ command: 'n {Dir}' }));
  expect(currentCommands(now(), 'perl', false).command).toBe('p {File}');
  expect(Object.keys(testCommandScopes(root, own).project)).toEqual(['go']);
  saveTestCommands(root, 'go', { ...own.testCommands.go }, own);
  expect(testCommandScopes(root, own)).toEqual({ global: own.testCommands, project: {} });
  // Dossier non approuvé : seuls les réglages globaux comptent.
  expect(loadSettings(root, false, own).tools.go).toBe('/g');
});

test('programme annoncé, sans les variables qui le précèdent', () => {
  const name = (command: string) => runnerName(using(command), 'go', false);
  expect(name("X=yes Y='--a --b' mes_tests.sh --run {Dir}")).toBe('mes_tests.sh');
  expect(name(`A="x \\" y" B=a\\ b exec /opt/bin/essai.sh --x`)).toBe('essai.sh');
  expect(name('go test ./{Dir}')).toBe('go');
  expect(runnerName(using({ command: 'a' }), 'go', false, 'debug')).toBe('lanceur intégré');
  const start = Date.now();
  name(`${'A=b '.repeat(5000)}'`);
  name(`A=${'b'.repeat(50_000)}`);
  expect(Date.now() - start).toBeLessThan(1000);
});
