import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, exe, join } from '../src/main/paths';
import { expect, test } from 'vitest';
import { checkPackage, checkProject } from '../src/go-lsp/check';
import { project, tempDir } from './fixture';

const go = join(execFileSync('go', ['env', 'GOROOT'], { encoding: 'utf8' }).trim(), 'bin', exe('go'));
/** « ligne:colonne message » pour chaque erreur du fichier. */
async function goErrors(dir: string, open: Record<string, string>, file: string) {
  const result = await checkPackage(go, dir, new Map(Object.entries(open).map(([f, t]) => [join(dir, f), t])));
  return result.get(join(dir, file))!.map((d) => `${d.range.start.line + 1}:${d.range.start.character + 1}-${d.range.end.character + 1} ${d.message}`);
}

test('Go : un projet correct ne signale rien', async () => {
  const root = project();
  const read = (f: string) => readFileSync(join(root, f), 'utf8');
  expect(await goErrors(root, { 'main.go': read('main.go'), 'main_test.go': read('main_test.go') }, 'main.go')).toEqual([]);
});

test('Go : références introuvables dans le texte non enregistré, tests compris', async () => {
  const root = project();
  const main = 'package main\n\nimport "fmt"\n\nfunc main() {\n\tx := 1\n\t/* é */ fmt.Println(inconnu)\n\tfmt.Printn("a")\n\tvar n int = "texte"\n\t_ = n\n}\n';
  const spec = 'package main\n\nimport "testing"\n\nfunc TestA(t *testing.T) { absente() }\n';
  const errors = await goErrors(root, { 'main.go': main, 'main_test.go': spec }, 'main.go');
  expect(errors).toHaveLength(4);
  expect(errors[0]).toBe('6:2-3 declared and not used: x');
  expect(errors[1]).toBe('7:22-29 undefined: inconnu');
  expect(errors[2]).toContain('undefined: fmt.Printn');
  expect(errors[3]).toContain('cannot use "texte"');
  expect(await goErrors(root, { 'main.go': main, 'main_test.go': spec }, 'main_test.go')).toEqual(['5:28-35 undefined: absente']);
});

test('Go : syntaxe, import introuvable et erreur dans un paquet importé', async () => {
  const root = project();
  const broken = 'package main\n\nimport "exemple.org/absent"\n\nfunc main() {\n\tabsent.F(1\n}\n';
  const errors = await goErrors(root, { 'main.go': broken }, 'main.go');
  expect(errors.some((e) => e.startsWith('3:8-28 ') && e.includes('exemple.org/absent'))).toBe(true);
  expect(errors.some((e) => e.startsWith('6:') && e.includes('syntax error'))).toBe(true);
  mkdirSync(join(root, 'sub'));
  writeFileSync(join(root, 'sub', 'sub.go'), 'package sub\n\nfunc F() { rien() }\n');
  const user = 'package main\n\nimport "exemple/sub"\n\nfunc main() { sub.F() }\n';
  expect((await goErrors(root, { 'main.go': user }, 'main.go')).join()).toMatch(/Vérification incomplète.*sub\.go:3 : undefined: rien/);
});

test('Go : fichiers indépendants hors de tout module', async () => {
  const dir = tempDir('triskell-sansmod-');
  const text = 'package main\n\nfunc main() { rien() }\n';
  writeFileSync(join(dir, 'a.go'), text);
  writeFileSync(join(dir, 'b.go'), 'package main\n\nfunc main() {}\n');
  expect(await goErrors(dir, { 'a.go': text }, 'a.go')).toEqual(['3:15-19 undefined: rien']);
});

test('Perl : fonctions introuvables, sans fausse alerte sur le code dynamique', () => {
  const root = project();
  const check = (name: string, code: string) => {
    writeFileSync(join(root, name), code);
    const r = spawnSync('perl', ['-I', join(__dirname, '..', 'resources', 'perl'), '-MTriskellLib', '-c', name], { cwd: root, encoding: 'utf8' });
    expect(r.stdout).toBe('');
    return r.stderr.split(/\r?\n/).filter((l) => l.includes('introuvable')).map((l) => l.replace(/.*introuvable : /, ''));
  };
  expect(check('ko.pl', [
    'use strict; use lib "lib"; use Calc; use List::Util qw(sum);',
    'pas_la(1);',
    'sub f { return Calc::nope(sum(1, 2)) }',
    'my $g = sub { if ($_[0]) {',
    '  encore();',
    '} };',
    'f(); Calc::add(1, 2); apres(); Calc->rien;',
    'sub apres { 1 }',
  ].join('\n'))).toEqual(expect.arrayContaining(['pas_la at ko.pl line 2.', 'Calc::nope at ko.pl line 3.', 'encore at ko.pl line 5.']));
  expect(check('ko.pl', 'pas_la(1);\npas_la(1);\n')).toHaveLength(2);
  for (const [i, code] of [
    'require Late; Late::hello();',
    'optionnelle() if defined &optionnelle;',
    '*alias = sub { 1 }; alias();',
    'no strict "refs"; for my $n ("a1") { *{"main::$n"} = sub { 1 } } a1();',
    'eval "sub tard { 1 }"; tard();',
    'require Calc; Calc->import("x"); x();',
    'require "./outils.pl"; outil();',
    'do "./outils.pl"; outil();',
    'sub AUTOLOAD { 1 } nimporte();',
    'sub avant; avant();',
    'use POSIX (); POSIX::floor(1.5); use constant PI => 3; print PI(), "\\n";',
    'open(my $fh, "<", $0); while (my $l = <$fh>) { print {*STDOUT} lc $l } close $fh;',
  ].entries()) expect(check(`ok${i}.pl`, code), code).toEqual([]);
  for (const f of ['main.pl', 'lib/Calc.pm', 't/calc.t']) {
    const r = spawnSync('perl', ['-I', join(__dirname, '..', 'resources', 'perl'), '-Ilib', '-MTriskellLib', '-c', f], { cwd: root, encoding: 'utf8' });
    expect(r.stderr).not.toContain('introuvable');
  }
});

test('tout le projet : plusieurs modules, tests, texte non enregistré, go.mod', async () => {
  const root = tempDir('triskell-projet-');
  const put = (name: string, text: string) => {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), text);
  };
  put('a/go.mod', 'module a\n\ngo 1.24\n');
  put('a/a.go', 'package a\n\nfunc A() { un() }\n');
  put('a/b/b_test.go', 'package b\n\nimport "testing"\n\nfunc TestB(t *testing.T) { deux() }\n');
  put('a/b/juste.go', 'package b\n');
  put('c/go.mod', 'module c\n\ngo 1.24\n');
  put('c/c.go', 'package c\n\nfunc C( {\n');
  const run = async (open = new Map<string, string>()) =>
    Object.fromEntries([...(await checkProject(go, root, open))].map(([f, d]) => [f.slice(root.length + 1), d.map((x) => `${x.range.start.line + 1}: ${x.message}`)]));
  const found = await run();
  expect(Object.keys(found).sort()).toEqual(['a/a.go', 'a/b/b_test.go', 'c/c.go']);
  expect(found['a/a.go']).toEqual(['3: undefined: un']);
  expect(found['a/b/b_test.go']).toEqual(['5: undefined: deux']);
  expect(found['c/c.go'][0]).toContain('syntax error');
  expect(await run(new Map([[join(root, 'a/a.go'), 'package a\n']]))).not.toHaveProperty('a/a.go');
  put('c/go.mod', 'module c\n\nn’importe quoi\n');
  expect(Object.keys(await run())).toContain('c/go.mod');
});
