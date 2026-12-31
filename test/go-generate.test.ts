/** Génération de Go : ce qui est écrit doit compiler, et ne toucher à rien d'autre. */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, exe, join } from '../src/main/paths';
import { beforeAll, describe, expect, test } from 'vitest';
import { Analyzer, apply, type Generated } from '../src/go-lsp/analyze';
import { tempDir } from './fixture';

const go = join(execFileSync('go', ['env', 'GOROOT'], { encoding: 'utf8' }).trim(), 'bin', exe('go'));
let analyzer: Analyzer;
beforeAll(async () => {
  process.env.GOCACHE = execFileSync(go, ['env', 'GOCACHE'], { encoding: 'utf8' }).trim();
  process.env.XDG_CACHE_HOME = tempDir('triskell-cache-');
  analyzer = new Analyzer(go, join(__dirname, '..', 'resources', 'go'));
  await analyzer.helper(tempDir('triskell-go-'));
}, 240_000);

const PORTS = 'package ports\n\nimport (\n\t"context"\n\t"time"\n)\n\ntype Tache struct{ ID int }\n\ntype Depot interface {\n\tLire(ctx context.Context, id int) (*Tache, error)\n\tEcrire(context.Context, *Tache, ...time.Duration) error\n}\n\ntype scelle interface{ f() }\n\ntype Scelle interface{ f() }\n\ntype Nombre interface{ ~int | ~string }\n';
function setup(files: Record<string, string>) {
  const root = tempDir('triskell-gen-');
  let file = '';
  let offset = 0;
  for (const [name, marked] of Object.entries({ 'go.mod': 'module ex\n\ngo 1.24\n', 'ports/ports.go': PORTS, ...files })) {
    const at = marked.indexOf('¦');
    if (at >= 0) (file = join(root, name)), (offset = Buffer.byteLength(marked.slice(0, at)));
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), marked.replace('¦', ''));
  }
  return { root, file, offset, open: new Map([[file, readFileSync(file, 'utf8')]]) };
}
/** Écrit le résultat, vérifie mise en forme et compilation, et rend le fichier. */
function write(root: string, r: Generated): string {
  expect(r.error).toBeUndefined();
  if (r.text !== undefined) expect(existsSync(r.file!)).toBe(false);
  const text = r.text ?? apply(readFileSync(r.file!, 'utf8'), r.edit!);
  writeFileSync(r.file!, text);
  expect(execFileSync('gofmt', ['-l', '.'], { cwd: root, encoding: 'utf8' })).toBe('');
  try {
    execFileSync(go, ['vet', './...'], { cwd: root, stdio: 'pipe', encoding: 'utf8' });
  } catch (e) {
    throw new Error(`${(e as { stderr: string }).stderr}\n${text}`);
  }
  return text;
}
const generateTest = async (files: Record<string, string>) => {
  const s = setup(files);
  const r = await analyzer.generateTest(s.file, s.offset, s.open);
  return { ...s, r };
};
const implement = async (files: Record<string, string>, name: string, path = '', type?: string) => {
  const s = setup(files);
  const r = await analyzer.implement(s.file, type ? { type } : { offset: s.offset }, { name, path }, s.open);
  return { ...s, r };
};

test('code écrit en anglais quand Triskell l’est', async () => {
  process.env.TRISKELL_LANG = 'en';
  try {
    const { root, r } = await generateTest({ 'a/a.go': 'package a\n\nfunc Double(n int) int {\n\t¦return 2 * n\n}\n' });
    expect(write(root, r)).toContain('\t\t// TODO: add test cases.\n');
    const more = await implement({ 'a/a.go': 'package a\n\ntype SQL struct¦{}\n' }, 'ports.Depot', 'ex/ports');
    expect(write(more.root, more.r)).toMatch(/\/\/ Ecrire implements ports\.Depot\.\n.*\n\tpanic\("not implemented"\)/);
    expect((await generateTest({ 'a/a.go': 'package a\n\n¦var x = 1\n' })).r.error).toBe('Place the cursor in the function or method to test');
  } finally {
    delete process.env.TRISKELL_LANG;
  }
});

describe.concurrent('test d’une fonction', () => {
  test('nouveau fichier : cas, erreur, contexte, types d’autres paquets', async () => {
    const { root, r } = await generateTest({ 'a/a.go': 'package a\n\nimport (\n\t"context"\n\t"ex/ports"\n\t"time"\n)\n\n// Charger é.\nfunc Charger(ctx context.Context, name string, t *ports.Tache, attente time.Duration, want ...int) (*ports.Tache, int, error) {\n\t¦return nil, 0, nil\n}\n' });
    expect(basename(r.file!)).toBe('a_test.go');
    const text = write(root, r);
    expect(text).toContain('package a\n');
    expect(text).toMatch(/import \(\n\t"context"\n\t"ex\/ports"/);
    expect(text.split('\n')[r.line! - 1]).toBe('func TestCharger(t *testing.T) {');
    expect(text).toContain('got, got2, err := Charger(context.Background(), tt.arg2, tt.t, tt.attente, tt.arg5...)');
    expect(text).toContain('!reflect.DeepEqual(got, tt.want)');
    expect(text).toContain('got2 != tt.want2');
    // Un cas ajouté tourne vraiment.
    writeFileSync(r.file!, text.replace('// TODO: ajouter les cas à tester.', '{name: "vide"}, {name: "faux", want2: 3},'));
    let out = '';
    try {
      execFileSync(go, ['test', './a'], { cwd: root, stdio: 'pipe', encoding: 'utf8' });
    } catch (e) {
      out = (e as { stdout: string }).stdout;
    }
    expect(out).toContain('--- FAIL: TestCharger/faux');
    expect(out).toContain('Charger() got2 = 0, want 3');
    expect(out).not.toContain('TestCharger/vide');
  });

  test('fichier existant : ajouté à la fin, imports complétés, usage externe suivi', async () => {
    const files = {
      'a/a.go': 'package a\n\ntype Point struct{ X, Y int }\n\nfunc (p Point) Plus(q Point) Point {¦ return p }\n\ntype prive struct{}\n\nfunc Rendre() prive { return prive{} }\n',
      'a/a_test.go': 'package a_test\n\nimport "testing"\n\nfunc TestAutre(t *testing.T) {}\n',
    };
    const { root, r } = await generateTest(files);
    expect(r.text).toBeUndefined();
    const text = write(root, r);
    expect(text.startsWith('package a_test\n\nimport (\n\t"ex/a"\n\t"testing"\n)\n\nfunc TestAutre(t *testing.T) {}\n\nfunc TestPoint_Plus(')).toBe(true);
    expect(text).toMatch(/p +a\.Point\n/);
    expect(text).toContain('got := tt.p.Plus(tt.q)');
    expect(text).toContain('if got != tt.want {');
    // Déjà là : rien n'est écrit.
    const again = await analyzer.generateTest(join(root, 'a/a.go'), files['a/a.go'].indexOf('¦'), new Map([[join(root, 'a/a.go'), files['a/a.go'].replace('¦', '')]]));
    expect(again).toMatchObject({ note: '« TestPoint_Plus » existe déjà', line: r.line });
    expect(again.edit).toBeUndefined();
    // Un type privé ne se voit que du paquet.
    const other = await generateTest({ 'a/a.go': files['a/a.go'].replace('¦', '').replace('return prive{}', '¦return prive{}'), 'a/a_test.go': files['a/a_test.go'] });
    expect(basename(other.r.file!)).toBe('a_internal_test.go');
    expect(write(other.root, other.r)).toContain('package a\n');
  });

  test.for([
    ['fonction privée', 'func f(a int, _ string) {¦}', ['func Test_f(', 'f(tt.a, tt.arg2)']],
    ['erreur seule', 'func F() error {¦ return nil }', ['if err := F(); (err != nil) != tt.wantErr {']],
    ['sans nom', 'func F(int, func(x int) error) []byte {¦ return nil }', ['F(tt.arg1, tt.arg2)', 'DeepEqual']],
    ['générique', 'func F[K comparable, V any](m map[K]V) V {¦ var v V; return v }', ['F[int, int](tt.m)', 'map[int]int']],
    ['contrainte', 'func F[T ~string](a T) T {¦ return a }', ['F[string](tt.a)']],
    ['méthode générique', 'type B[T any] struct{ v T }\n\nfunc (b *B[T]) Lire() T {¦ return b.v }', ['*B[int]', 'TestB_Lire', 'tt.b.Lire()']],
    ['noms piégés', 'func F(name string, wantErr, got, t, tt int) (want string, err error) {¦ return "", nil }', ['F(tt.arg1, tt.arg2, tt.got, tt.t, tt.tt)']],
    ['interface rendue', 'func F() any {¦ return nil }', ['reflect.DeepEqual']],
  ] as const)('%s', async ([, code, expected]) => {
    const { root, r } = await generateTest({ 'a.go': `package a\n\n${code}\n` });
    execFileSync('gofmt', ['-w', '.'], { cwd: root });
    const text = write(root, r);
    for (const e of expected) expect(text).toContain(e);
  });

  test('refus expliqués', async () => {
    const error = async (files: Record<string, string>) => (await generateTest(files)).r.error;
    expect(await error({ 'a.go': 'package a\n\n¦var x = 1\n' })).toContain('Placez le curseur');
    expect(await error({ 'a.go': 'package main\n\nfunc main() {¦}\n' })).toContain('main');
    expect(await error({ 'a_test.go': 'package a\n\nfunc F() {¦}\n' })).toContain('déjà des tests');
    expect(await error({ 'a.go': 'package a\n\ntype N interface{ ~[]byte; Len() int }\n\nfunc F[T N](a T) {¦}\n' })).toContain('générique');
  });
});

describe.concurrent('interface', () => {
  test('liste : projet, paquets courants, sans celles que l’on ne peut pas écrire', async () => {
    const { file, open } = setup({ 'a/a.go': 'package a\n\n¦type Local interface{ M() }\n', 'b/internal/c/c.go': 'package c\n\ntype Cachee interface{ M() }\n' });
    const list = await analyzer.interfaces(file, open);
    const names = list.map((i) => i.name);
    expect(names[0]).toBe('Local');
    for (const n of ['ports.Depot', 'io.Reader', 'http.Handler', 'sort.Interface', 'fmt.Stringer', 'error']) expect(names).toContain(n);
    for (const n of ['ports.Scelle', 'ports.scelle', 'ports.Nombre', 'c.Cachee']) expect(names).not.toContain(n);
    expect(list.find((i) => i.name === 'ports.Depot')).toEqual({ name: 'ports.Depot', path: 'ex/ports', methods: 2 });
  });

  test('méthodes ajoutées après celles du type, imports compris', async () => {
    const { root, r } = await implement({ 'a/a.go': 'package a\n\ntype SQL struct¦{}\n\n// Ping é.\nfunc (s *SQL) Ping() {}\n\nfunc apres() {}\n\nvar _ = apres\n' }, 'ports.Depot', 'ex/ports');
    const text = write(root, r);
    expect(text).toContain('func (s *SQL) Ping() {}\n\n// Ecrire implémente ports.Depot.\nfunc (s *SQL) Ecrire(ctx context.Context, arg2 *ports.Tache, arg3 ...time.Duration) error {\n\tpanic("à écrire")\n}\n');
    expect(text).toContain('func (s *SQL) Lire(ctx context.Context, id int) (*ports.Tache, error) {');
    expect(text.indexOf('func apres')).toBeGreaterThan(text.indexOf('Lire'));
    expect(text.split('\n')[r.line! - 1]).toContain('Ecrire(');
    writeFileSync(join(root, 'a/b.go'), 'package a\n\nimport "ex/ports"\n\nvar _ ports.Depot = (*SQL)(nil)\n');
    execFileSync(go, ['build', './...'], { cwd: root });
    // Complet : plus rien à ajouter.
    const again = await new Analyzer(go, join(__dirname, '..', 'resources', 'go')).implement(r.file!, { type: 'SQL' }, { name: 'ports.Depot', path: 'ex/ports' }, new Map([[r.file!, text]]));
    expect(again).toMatchObject({ note: '« SQL » implémente déjà ports.Depot' });
  });

  test('ce qui existe est gardé : méthode déjà là, incorporée, ou d’une autre forme', async () => {
    const part = await implement({ 'a.go': 'package a\n\nimport "io"\n\ntype T struct{ io.Reader }¦\n\nfunc (x T) Close() error { return nil }\n' }, 'io.ReadWriteCloser', 'io');
    const text = write(part.root, part.r);
    expect(text).toContain('func (x T) Write(p []byte) (n int, err error) {');
    expect(text).not.toMatch(/\) Read\(|Close\(\) error \{\n/);
    const other = await implement({ 'a.go': 'package a\n\ntype T struct{}¦\n\nfunc (T) Read() {}\n' }, 'io.Reader', 'io');
    expect(other.r.error).toContain('a déjà Read, avec une autre signature');
    const field = await implement({ 'a.go': 'package a\n\ntype T struct{ Read int }¦\n' }, 'io.Reader', 'io');
    expect(field.r.error).toContain('Read');
  });

  test('type générique, interface du paquet, error, alias d’import, type d’un autre fichier', async () => {
    const g = await implement({ 'a.go': 'package a\n\ntype L[K comparable, V any] map[K]V¦\n\ntype I interface{ M(l string) (int, error) }\n' }, 'I');
    expect(write(g.root, g.r)).toContain('func (recv *L[K, V]) M(l string) (int, error) {');
    const e = await implement({ 'a.go': 'package a\n\ntype (\n\tA int\n\tE struct{}¦ // fin\n)\n' }, 'error');
    expect(write(e.root, e.r)).toContain('E struct{} // fin\n)\n\n// Error implémente error.\nfunc (e *E) Error() string {');
    const h = await implement({ 'a.go': 'package a\n\nimport web "net/http"\n\n¦var _ web.Handler\n', 'b.go': 'package a\n\nimport web "net/http"\n\ntype T struct{ c web.Client }\n' }, 'http.Handler', 'net/http', 'T');
    expect(basename(h.r.file!)).toBe('b.go');
    expect(write(h.root, h.r)).toMatch(/ServeHTTP\(\w+ web\.ResponseWriter, \w+ \*web\.Request\)/);
    const no = await implement({ 'a.go': 'package a\n\ntype T interface{ M() }¦\n' }, 'error');
    expect(no.r.error).toContain('ne peut pas recevoir');
  });

  test('interface dont le paquet importe celui du type', async () => {
    const { root, r } = await implement({ 'a/a.go': 'package a\n\ntype D struct{}\n\ntype T struct{}¦\n\nfunc (t *T) Un(d D) {}\n', 'p/p.go': 'package p\n\nimport "ex/a"\n\ntype I interface {\n\tUn(a.D)\n\tDeux(a.D) *a.D\n}\n\nvar _ I\n' }, 'p.I', 'ex/p');
    expect(write(root, r)).toContain('func (t *T) Deux(arg1 D) *D {');
  });
});
