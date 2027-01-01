import { readFileSync, writeFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { decode, encode } from '../src/main/encoding';
import * as files from '../src/main/files';
import * as git from '../src/main/git';
import { join } from '../src/main/paths';
import { SymbolIndex } from '../src/main/symbols';
import { missing } from '../src/shared/encoding';
import { sh, tempDir } from './fixture';

const latin = (text: string) => Buffer.from(text, 'latin1');

test('Windows-1252 : chaque octet revient tel quel, et a le caractère prévu par la norme', () => {
  const bytes = Buffer.from([...Array(256).keys()].filter((b) => b > 13 && (b > 31 || b === 27)));
  const { text, encoding } = decode(bytes)!;
  expect(encoding).toBe('windows-1252');
  expect(encode(text, encoding).equals(bytes)).toBe(true);
  expect(decode(Buffer.from([0x80, 0x85, 0x92, 0x9c, 0xe9, 0xff]))!.text).toBe('€…’œéÿ');
});

test('encodage reconnu : UTF-8 d’abord, marque d’ordre gardée, binaire refusé', () => {
  expect(decode(Buffer.from('été €'))).toEqual({ text: 'été €' });
  expect(decode(Buffer.from(''))).toEqual({ text: '' });
  expect(decode(Buffer.from('\ufeffété'))!.text).toBe('\ufeffété');
  // De l'UTF-8 abîmé par une ligne en Latin-1 : mal affiché, mais rendu à l'octet près.
  const mixed = Buffer.concat([Buffer.from('é\n'), latin('é\n')]);
  const read = decode(mixed)!;
  expect(encode(read.text, read.encoding).equals(mixed)).toBe(true);
  expect(decode(Buffer.from([1, 0, 2]))).toBeNull();
  expect(decode(Buffer.from([0xff, 1, 2, 3, 0x41]))).toBeNull();
});

test('caractère absent de l’encodage : trouvé, et jamais remplacé', () => {
  expect(missing('é€—\n')).toBeUndefined();
  expect(missing('é → b')).toEqual({ char: '→', index: 2 });
  expect(missing('a😀')).toEqual({ char: '😀', index: 1 });
  expect(() => encode('a → b', 'windows-1252')).toThrow('« → » n’existe pas');
});

test('fichiers : lecture, écriture, recherche et symboles', async () => {
  const root = tempDir('triskell-latin-');
  const path = join(root, 'a.pl');
  const source = 'my $nom = "Zoé"; # 5 €\nsub salué { }\nsub suite { }\n';
  writeFileSync(path, encode(source, 'windows-1252'));
  const { text, mtime, encoding } = await files.readText(path);
  expect([text, encoding]).toEqual([source, 'windows-1252']);
  await expect(files.writeText(path, 'a → b', mtime, encoding)).rejects.toThrow('n’existe pas');
  expect((await files.readText(path)).text).toBe(source);
  await files.writeText(path, source.replace('Zoé', 'Noël'), mtime, encoding);
  expect(readFileSync(path).includes(latin('"Noël"'))).toBe(true);
  const found = await files.search(root, 'noël', { regex: false, caseSensitive: false, wholeWord: false, files: '', ignored: false });
  expect(found.files.map((f) => f.hits.length)).toEqual([1]);
  expect((await new SymbolIndex(root).list({}, [])).flatMap((f) => f.symbols.map((s) => s.name))).toContain('suite');
});

test('Git : contenu, blocs et auteurs d’un fichier en Latin-1', async () => {
  const root = tempDir('triskell-latin-git-');
  const run = (...args: string[]) => sh(root, 'git', ...args).trim();
  run('init', '-q', '-b', 'master');
  for (const [k, v] of [['user.email', 't@example.com'], ['user.name', 'Zoé'], ['commit.gpgsign', 'false'], ['core.autocrlf', 'false']]) run('config', k, v);
  const path = join(root, 'a.pl');
  const lines = ['été', 'b', 'c', 'd', 'e', 'f', 'hiver à'];
  const write = (list: string[]) => writeFileSync(path, latin(list.join('\n') + '\n'));
  write(lines);
  run('add', '-A');
  run('commit', '-qm', 'départ');
  const changed = ['été', 'bé', 'c', 'd', 'e', 'f', 'hiver là'];
  write(changed);
  expect(await git.content(root, 'HEAD', 'a.pl')).toBe(lines.join('\n') + '\n');
  expect(await git.base(root, 'a.pl')).toBe(lines.join('\n') + '\n');

  const { commits, lines: of } = await git.blame(root, 'a.pl', changed.join('\n') + '\n');
  expect(of.map((i) => !!commits[i].hash)).toEqual([true, false, true, true, true, true, false]);
  expect(commits.find((c) => c.hash)!.author).toBe('Zoé');

  const [first, second] = await git.hunks(root, 'a.pl', false);
  await git.applyHunks(root, 'a.pl', false, [{ id: second.id }], 'stage');
  expect(await git.content(root, '', 'a.pl')).toBe([...lines.slice(0, 6), 'hiver là'].join('\n') + '\n');
  await git.applyHunks(root, 'a.pl', false, [{ id: first.id }], 'discard');
  expect(readFileSync(path).equals(latin([...lines.slice(0, 6), 'hiver là'].join('\n') + '\n'))).toBe(true);
});

test('Git : conflit entre deux versions en Latin-1', async () => {
  const root = tempDir('triskell-latin-conflit-');
  const run = (...args: string[]) => sh(root, 'git', ...args).trim();
  run('init', '-q', '-b', 'master');
  for (const [k, v] of [['user.email', 't@example.com'], ['user.name', 'T'], ['commit.gpgsign', 'false'], ['core.autocrlf', 'false']]) run('config', k, v);
  const commit = (text: string) => (writeFileSync(join(root, 'a.pl'), latin(text)), run('add', '-A'), run('commit', '-qm', 'x'));
  commit('départ\n');
  run('switch', '-qc', 'autre');
  commit('entrée\n');
  run('switch', '-q', 'master');
  commit('gardé\n');
  expect(() => run('merge', 'autre')).toThrow();
  expect(await git.versions(root, 'a.pl')).toEqual(['gardé\n', 'entrée\n']);
});
