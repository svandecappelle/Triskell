import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, exe, join } from '../src/main/paths';
import { beforeAll, describe, expect, test } from 'vitest';
import { Analyzer, apply } from '../src/go-lsp/analyze';
import { visible } from '../src/go-lsp/imports';
import { tempDir } from './fixture';

const go = join(execFileSync('go', ['env', 'GOROOT'], { encoding: 'utf8' }).trim(), 'bin', exe('go'));
let analyzer: Analyzer;
beforeAll(async () => {
  process.env.GOCACHE = execFileSync(go, ['env', 'GOCACHE'], { encoding: 'utf8' }).trim();
  process.env.XDG_CACHE_HOME = tempDir('triskell-cache-');
  analyzer = new Analyzer(go, join(__dirname, '..', 'resources', 'go'));
  await analyzer.helper(tempDir('triskell-go-'));
}, 240_000);

const FILES: Record<string, string> = {
  'go.mod': 'module ex\n\ngo 1.24\n',
  'util/util.go': 'package util\n\n// Joindre assemble des mots.\nfunc Joindre(sep string, mots ...string) string { return "" }\n\ntype Boite[T any] struct{}\n\nfunc (b *Boite[T]) Poser(v T, n int) error { return nil }\n\nfunc Appliquer[T, U any](l []T, f func(T) U) []U { return nil }\n',
  'internal/prive/p.go': 'package prive\n\nfunc F() {}\n',
  'autre/strings.go': 'package strings\n\nfunc Special() {}\n',
};
function setup(marked: string, name = 'main.go') {
  const root = tempDir('triskell-go-aide-');
  for (const [f, t] of Object.entries(FILES)) {
    mkdirSync(dirname(join(root, f)), { recursive: true });
    writeFileSync(join(root, f), t);
  }
  const at = marked.indexOf('|');
  const text = at < 0 ? marked : marked.slice(0, at) + marked.slice(at + 1);
  const file = join(root, name);
  writeFileSync(file, text);
  return { file, text, offset: Buffer.byteLength(marked.slice(0, Math.max(at, 0))), open: new Map([[file, text]]), root };
}
const vet = (root: string, file: string, text: string) => {
  writeFileSync(file, text);
  execFileSync(go, ['vet', './...'], { cwd: root, stdio: 'pipe' });
};

describe.concurrent('assistance Go sans gopls', () => {
  test.for([
    ['fmt.Println(|)', 'Println(<a ...any>) (n int, err error)'],
    ['fmt.Println(|', 'Println(<a ...any>) (n int, err error)'],
    ['fmt.Fprintf(nil, "é, (", |', 'Fprintf(w io.Writer, format string, <a ...any>) (n int, err error)'],
    ['fmt.Fprintf(nil, |"%d", 1)', 'Fprintf(w io.Writer, <format string>, a ...any) (n int, err error)'],
    ['fmt.Fprintf(nil, "%d", 1, 2, 3|)', 'Fprintf(w io.Writer, format string, <a ...any>) (n int, err error)'],
    ['_ = util.Joindre(util.Joindre("a", "b"|), "c")', 'Joindre(sep string, <mots ...string>) string'],
    ['_ = util.Joindre(util.Joindre("a", "b"), |"c")', 'Joindre(sep string, <mots ...string>) string'],
    ['if local(1, |', 'local(a int, <b string>) bool'],
    ['if local(1, |) {\n\t}', 'local(a int, <b string>) bool'],
    ['var b util.Boite[int]\n\tb.Poser(1, |)', 'Poser(v int, <n int>) error'],
    ['_ = util.Appliquer([]int{1}, |)', 'Appliquer[T any, U any](l []T, <f func(T) U>) []U'],
    ['f := func(x int) {}\n\tf(|)', 'f(<x int>)'],
    ['_ = append([]int{}, |)', 'append(slice []T, <elems ...T>) []T'],
    ['_ = len(|)', 'len(<v T>) int'],
    ['local(\n\t\t1,\n\t\t|\n\t)', 'local(a int, <b string>) bool'],
    ['_ = int64(|1)', null],
    ['_ = (|1)', null],
    ['x := 1|', null],
    ['_ = util.Appliquer([]int{1}, func(i int) int { return i| })', null],
  ] as const)('paramètres : %s', async ([body, expected]) => {
    const { file, offset, open } = setup(`package main\n\nimport (\n\t"ex/util"\n\t"fmt"\n)\n\nvar _ = fmt.Sprint\nvar _ = util.Joindre\n\nfunc local(a int, b string) bool { return true }\n\nfunc main() {\n\t${body}\n}\n`);
    const r = await analyzer.signature(file, offset, open);
    const s = r?.signatures[0];
    const [from, to] = (s?.parameters?.[r!.activeParameter!]?.label ?? [0, 0]) as [number, number];
    expect(s ? `${s.label.slice(0, from)}<${s.label.slice(from, to)}>${s.label.slice(to)}` : null).toBe(expected);
  });

  test('paramètres : la documentation suit', async () => {
    const { file, offset, open } = setup('package main\n\nimport "ex/util"\n\nfunc main() { util.Joindre(|) }\n');
    expect((await analyzer.signature(file, offset, open))!.signatures[0].documentation).toMatchObject({ value: 'Joindre assemble des mots.' });
  });

  test('complétion : un paquet pas encore importé s’importe en étant choisi', async () => {
    const { file, offset, open, text, root } = setup('package main\n\nimport "fmt"\n\nfunc main() {\n\té := "é"\n\tfmt.Println(é, strings.|)\n}\n');
    const items = await analyzer.complete(file, offset, open);
    const upper = items.find((i) => i.label === 'ToUpper')!;
    expect(upper).toMatchObject({ labelDetails: { description: 'strings' }, insertText: 'ToUpper($0)' });
    expect(items.find((i) => i.label === 'Special')).toMatchObject({ labelDetails: { description: 'ex/autre' } });
    const done = apply(text.replace('strings.', 'strings.ToUpper(é)'), upper.additionalTextEdits![0]);
    expect(done).toContain('import (\n\t"fmt"\n\t"strings"\n)\n');
    vet(root, file, done);
    const names = setup('package main\n\nfunc main() {\n\tut|\n}\n');
    // La liste des paquets n'est attendue que 300 ms : à part, son cache n'est pas vidé par les autres tests.
    const alone = new Analyzer(go, join(__dirname, '..', 'resources', 'go'));
    await alone.importable(names.file, names.open);
    const found = await alone.complete(names.file, names.offset, names.open);
    expect(found.find((i) => i.label === 'util')).toMatchObject({ labelDetails: { description: 'ex/util' }, additionalTextEdits: [{ newText: 'import "ex/util"\n\n' }] });
    expect(found.filter((i) => i.label === 'utf8')).toHaveLength(1);
    // Une variable inconnue ne propose rien.
    const none = setup('package main\n\nfunc main() {\n\tpersonne.|\n}\n');
    expect(await analyzer.complete(none.file, none.offset, none.open)).toEqual([]);
  });

  test('corrections : paquets qui ont bien le membre demandé', async () => {
    const { file, open } = setup('package main\n\nfunc main() { rand.Intn(3) }\n');
    expect((await analyzer.importFixes(file, open, 'rand', 'Intn')).map((f) => f.path)).toEqual(['math/rand']);
    expect((await analyzer.importFixes(file, open, 'rand', 'Int')).map((f) => f.path)).toEqual(['math/rand', 'crypto/rand', 'math/rand/v2']);
    expect((await analyzer.importFixes(file, open, 'strings', 'Special')).map((f) => f.path)).toEqual(['ex/autre']);
    expect((await analyzer.importFixes(file, open, 'prive', 'F')).map((f) => f.path)).toEqual(['ex/internal/prive']);
    expect(await analyzer.importFixes(file, open, 'rien', 'F')).toEqual([]);
  });

  test('organiser : ajoute, retire, et le résultat compile', async () => {
    const body = '\nfunc main() {\n\tfmt.Println(strings.ToUpper("a"), util.Joindre(""), os.Args)\n}\n';
    for (const [imports, expected] of [
      ['', 'import (\n\t"fmt"\n\t"os"\n\t"strings"\n\n\t"ex/util"\n)\n'],
      ['import "bytes"\n', 'import (\n\t"fmt"\n\t"os"\n\t"strings"\n\n\t"ex/util"\n)\n'],
      ['import (\n\t"bytes"\n\t"fmt" // affichage\n\n\t// le projet\n\t"ex/util"\n)\n', 'import (\n\t"fmt" // affichage\n\t"os"\n\t"strings"\n\n\t// le projet\n\t"ex/util"\n)\n'],
      ['import ("bytes"; "fmt")\n', null],
      ['import "bytes"\nimport "fmt"\nimport _ "embed"\n', null],
      ['import (\n\t"bytes"\n)\n', null],
    ] as const) {
      const { file, open, text, root } = setup(`// Programme.\npackage main\n${imports && `\n${imports}`}${body}`);
      const { edit, doubts } = await analyzer.organize(file, open);
      const done = apply(text, edit!);
      expect(doubts).toEqual([]);
      if (expected) expect(done).toBe(`// Programme.\npackage main\n\n${expected}${body}`);
      vet(root, file, done);
      expect((await analyzer.organize(file, new Map([[file, done]]))).edit).toBeUndefined();
    }
  });

  test('organiser : doute, alias, import introuvable, erreur de syntaxe', async () => {
    const doubt = setup('package main\n\nfunc main() { rand.Int() }\n');
    expect(await analyzer.organize(doubt.file, doubt.open)).toMatchObject({ doubts: [expect.stringContaining('crypto/rand')] });
    const kept = setup('package main\n\nimport (\n\t_ "embed"\n\n\t"example.com/go-inconnu"\n\ts "strings"\n)\n\nfunc main() { inconnu.F() }\n');
    const r = await analyzer.organize(kept.file, kept.open);
    expect(apply(kept.text, r.edit!)).toBe('package main\n\nimport (\n\t_ "embed"\n\n\t"example.com/go-inconnu"\n)\n\nfunc main() { inconnu.F() }\n');
    const broken = setup('package main\n\nimport "os"\n\nfunc main() {\n');
    await expect(analyzer.organize(broken.file, broken.open)).rejects.toThrow('syntaxe');
  });
});

test('paquets internes : visibles seulement de leur dossier', () => {
  expect([visible('ex/internal/a', 'ex/b'), visible('ex/internal/a', 'autre'), visible('internal/abi', 'ex'), visible('ex/a/internal', 'ex/a'), visible('ex/a/internal/b', 'ex/ab')]).toEqual([true, false, false, true, false]);
});

test('bibliothèque standard : liste gardée sur le disque, refaite si elle est illisible ou périmée', async () => {
  const { file, open } = setup('package main\n\nfunc main() {}\n|');
  // Chaque analyseur est neuf, comme après un redémarrage.
  const std = async () => (await new Analyzer(go, join(__dirname, '..', 'resources', 'go')).importable(file, open)).filter((p) => p.Std).map((p) => p.Path);
  const first = await std();
  expect(first).toEqual(expect.arrayContaining(['fmt', 'net/http']));
  const dir = join(process.env.XDG_CACHE_HOME!, 'triskell');
  const names = readdirSync(dir).filter((f) => f.startsWith('go-std-'));
  expect(names).toHaveLength(1);
  const kept = join(dir, names[0]);
  const list = JSON.parse(readFileSync(kept, 'utf8'));

  writeFileSync(kept, JSON.stringify(list.slice(0, 3)));
  expect(await std()).toHaveLength(3);
  writeFileSync(kept, '{ coupé');
  expect(await std()).toEqual(first);
  // Go désinstallé de ce dossier.
  writeFileSync(kept, JSON.stringify(list.map((p: { Dir: string }) => ({ ...p, Dir: join(dir, 'absent') }))));
  expect(await std()).toEqual(first);
  expect(JSON.parse(readFileSync(kept, 'utf8'))).toEqual(list);
});
