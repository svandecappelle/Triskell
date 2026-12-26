/** Assistant des commandes de test : propositions, réglages écrits, programme annoncé. */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { loadSettings, saveTestCommands } from '../src/main/settings';
import { checkCommands, currentCommands, EMPTY, propose, runnerName, writeCommands } from '../src/shared/test-setup';
import type { Settings } from '../src/shared/types';
import { settings, tempDir } from './fixture';

const using = (go: any): Settings => ({ ...settings(), testCommands: { go } });
const c = (over: object) => ({ ...EMPTY, ...over });

test('propositions : acceptées telles quelles, et relues à l’identique', () => {
  for (const language of ['go', 'python', 'perl'] as const) {
    const all = propose(language, 'make_local_tests.sh');
    expect(checkCommands(all)).toEqual({});
    expect(currentCommands({ ...settings(), testCommands: { [language]: writeCommands(undefined, false, all) } }, language, true)).toEqual(all);
  }
});

test('commandes refusées avec leur raison', () => {
  expect(checkCommands(EMPTY)).toEqual({});
  expect(Object.keys(checkCommands(c({ all: 'x' })))).toEqual(['command']);
  expect(checkCommands(c({ command: 'make test' })).command).toContain('{File}');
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

test('programme annoncé, sans les variables qui le précèdent', () => {
  const name = (command: string) => runnerName(using(command), 'go', false);
  expect(name(propose('go', 'make_local_go_tests.sh').debug)).toBe('make_local_go_tests.sh');
  expect(name(`A="x \\" y" B=a\\ b exec /opt/bin/essai.sh --x`)).toBe('essai.sh');
  expect(name('go test ./{Dir}')).toBe('go');
  expect(runnerName(using({ command: 'a' }), 'go', false, 'debug')).toBe('lanceur intégré');
  const start = Date.now();
  name(`${'A=b '.repeat(5000)}'`);
  name(`A=${'b'.repeat(50_000)}`);
  expect(Date.now() - start).toBeLessThan(1000);
});
