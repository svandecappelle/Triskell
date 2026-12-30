import { existsSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from '../src/main/paths';
import { expect, test } from 'vitest';
import { folderNames, recentItems } from '../src/main/recent';
import { createWorkspace } from '../src/main/workspace';
import type { SearchOptions } from '../src/shared/search';
import { sh, tempDir, until } from './fixture';

const folder = (files: Record<string, string>) => {
  const root = tempDir('triskell-dossier-');
  for (const [name, text] of Object.entries(files)) writeFileSync(join(root, name), text);
  return root;
};
const options: SearchOptions = { regex: false, caseSensitive: false, wholeWord: false, files: '', ignored: false } as SearchOptions;

test('plusieurs dossiers : recherche, symboles, fichiers, écriture et surveillance', async () => {
  const a = folder({ 'a.py': 'def commun_a(): pass\n' });
  const b = folder({ 'b.py': 'def commun_b(): pass\n', '.gitignore': 'cache.py\n', 'cache.py': 'def commun_cache(): pass\n' });
  const outside = folder({ 'c.py': 'def commun_c(): pass\n' });
  sh(b, 'git', 'init', '-q');
  const changed: string[] = [];
  const { methods, control } = createWorkspace({ emit: (event, payload) => event === 'fs-changed' && changed.push(...(payload as string[])), trash: async () => {}, userSettings: () => ({}) });
  try {
    control.open(a, true);
    const found = async () => (await methods.search('commun', options, {})).files.map((f) => f.path);
    expect(await found()).toEqual([join(a, 'a.py')]);
    expect(() => methods.writeFile(join(b, 'b.py'), 'x')).toThrow('hors des dossiers ouverts');

    control.addFolder(b, true);
    expect(await found()).toEqual([join(a, 'a.py'), join(b, 'b.py')]);
    expect((await methods.symbols({})).map((f) => f.path)).toEqual([join(a, 'a.py'), join(b, 'b.py')]);
    expect(await methods.allFiles()).toEqual(expect.arrayContaining([join(a, 'a.py'), join(b, 'b.py')]));
    await methods.createEntry(join(b, 'neuf.txt'), false);
    expect(existsSync(join(b, 'neuf.txt'))).toBe(true);
    await until(() => changed.includes(join(b, 'neuf.txt')), 'surveillance du dossier ajouté');
    // Ni ailleurs, ni par un lien qui en sort.
    // « junction » : sous Windows, un autre lien demande des droits particuliers.
    symlinkSync(outside, join(b, 'lien'), 'junction');
    expect(() => methods.writeFile(join(outside, 'c.py'), 'x')).toThrow('Écriture refusée');
    expect(() => methods.writeFile(join(b, 'lien', 'c.py'), 'x')).toThrow('Écriture refusée');

    // Sans confiance, Git n'est pas lancé : le fichier ignoré apparaît.
    control.addFolder(b, false);
    expect(await found()).toContain(join(b, 'cache.py'));

    control.removeFolder(b);
    expect(await found()).toEqual([join(a, 'a.py')]);
    expect(() => methods.writeFile(join(b, 'b.py'), 'x')).toThrow('Écriture refusée');
    control.addFolder(b, true);
    control.open(a, true);
    expect(await found()).toEqual([join(a, 'a.py')]);
  } finally {
    control.close();
  }
});

test('chaque projet a ses réglages, ses tâches, son terminal et sa confiance', async () => {
  const [a, b] = [folder({ 'a.py': '' }), folder({ 'b.py': '', 'essai.t': '' })];
  for (const [root, n] of [[a, 2], [b, 8]] as const) {
    mkdirSync(join(root, '.triskell'));
    writeFileSync(join(root, '.triskell', 'settings.json'), JSON.stringify({ tabSize: n, tasks: [{ name: `t${n}`, command: 'true' }] }));
  }
  const { methods, control } = createWorkspace({ emit: () => {}, trash: async () => {}, userSettings: () => ({}) });
  try {
    control.open(a, true);
    expect(() => methods.settings(b)).toThrow('pas ouvert');
    expect(() => control.termPrepare(1, undefined, b)).toThrow('pas ouvert');
    control.addFolder(b, false);
    // Non approuvé : ses réglages ne comptent pas, et rien ne s'y lance, même si le principal l'est.
    expect(methods.settings(b).tabSize).toBe(4);
    await expect(methods.tasks(b)).rejects.toThrow('non approuvé');
    expect(() => methods.lspServers(b)).toThrow('non approuvé');
    expect(() => methods.testDiscover(b)).toThrow('non approuvé');
    expect(() => methods.runCommand({ name: '', language: 'python', program: 'b.py' }, b)).toThrow('non approuvé');
    expect(() => control.termPrepare(1, { name: '', command: 'true', cwd: b, source: 'settings', folder: b }, a)).toThrow('non approuvé');
    control.addFolder(b, true);
    expect([methods.settings().tabSize, methods.settings(b).tabSize]).toEqual([2, 8]);
    expect((await methods.tasks(b)).find((t) => t.source === 'settings')).toMatchObject({ name: 't8', cwd: b, folder: b });
    expect((await methods.tasks()).find((t) => t.source === 'settings')).toMatchObject({ name: 't2', cwd: a, folder: a });
    expect(control.termPrepare(1, undefined, b).cwd).toBe(b);
    expect(methods.runCommand({ name: '', language: 'python', program: 'b.py' }, b)).toContain(join(b, 'b.py'));
    expect((await methods.testDiscover(b)).items.map((i) => i.target)).toContain(join(b, 'essai.t'));
    expect((await methods.testDiscover(a)).items).toEqual([]);
  } finally {
    control.close();
  }
});

test('plusieurs dossiers : limite commune de résultats', async () => {
  const a = folder({ 'a.txt': 'mot\n'.repeat(3000) });
  const b = folder({ 'b.txt': 'mot\n'.repeat(3000) });
  const { methods, control } = createWorkspace({ emit: () => {}, trash: async () => {}, userSettings: () => ({}) });
  control.open(a, false);
  control.addFolder(b, false);
  const { files, truncated } = await methods.search('mot', options, {});
  control.close();
  expect([files.map((f) => f.hits.length), truncated]).toEqual([[3000, 2000], true]);
});

test('noms des dossiers, et récents', () => {
  expect(folderNames(['/w/api', '/w/web'])).toEqual(['api', 'web']);
  expect(folderNames(['/x/api', '/y/api', '/y/web'])).toEqual(['x/api', 'y/api', 'web']);
  const [a, b] = [folder({}), folder({ 'b.go': '' })];
  mkdirSync(join(b, 'cmd'));
  const items = recentItems({ recent: [a], recentFiles: [{ folder: a, path: join(b, 'b.go') }], folders: { [a]: [b] } }, a, '/aucun');
  const name = b.split('/').pop();
  expect(items.files[0].label).toBe(`${name}/b.go`);
  expect(recentItems({ recent: [a], recentFiles: [], folders: { [a]: [b] } }, null, '/aucun').folders[0].label).toBe(`${a} + ${name}`);
});

test('Git : chaque dossier a son dépôt, et sa confiance', async () => {
  const [a, b] = [folder({ 'a.txt': 'a' }), folder({ 'b.txt': 'b' })];
  sh(a, 'git', 'init', '-q', '-b', 'un');
  sh(b, 'git', 'init', '-q', '-b', 'deux');
  const { methods, control } = createWorkspace({ emit: () => {}, trash: async () => {}, userSettings: () => ({}) });
  try {
    control.open(a, true);
    expect(() => methods.gitStatus(b)).toThrow('pas ouvert');
    await expect(methods.gitStage(b, ['b.txt'])).rejects.toThrow('pas ouvert');
    control.addFolder(b, false);
    expect(() => methods.gitStatus(b)).toThrow('non approuvé');
    control.addFolder(b, true);
    expect([(await methods.gitStatus(a)).branch, (await methods.gitStatus(b)).branch]).toEqual(['un', 'deux']);
    await methods.gitStage(b, ['b.txt']);
    expect((await methods.gitStatus(b)).files).toMatchObject([{ path: 'b.txt', staged: true }]);
    expect((await methods.gitStatus(a)).files).toMatchObject([{ path: 'a.txt', staged: false }]);
  } finally {
    control.close();
  }
});
