import { mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from '../src/main/paths';
import { expect, test } from 'vitest';
import { SymbolIndex } from '../src/main/symbols';
import { symbolsIn } from '../src/shared/symbols';
import { testLines } from '../src/shared/test-lines';
import type { Language } from '../src/shared/types';
import { project } from './fixture';

const list = (language: Language, text: string) => symbolsIn(language, text).map((s) => `${s.line}:${s.column} ${s.kind} ${s.container ? `${s.container}.` : ''}${s.name}`);

test('symboles Go : méthodes, génériques, groupes, listes sur plusieurs lignes', () => {
  expect(list('go', [
    'package a', '/*', 'func Non() {}', '*/', 'func F[T any](x T) {', '\tvar local = 1', '}', 'func (s *Pile[T]) Été() {}', 'func (Vide) V() {}', 'func _() {}',
    'type Pile[T any] struct {', '\tchamp int', '}', 'type (', '\tA interface{ M() }', '\tB = int', ')', 'type Tab [3]int',
    'var x, y = 1, 2', 'const (', '\tUn = iota // a', '\tDeux', '\t_', ')', 'var (', '\tp,', '\tq int', ')', 'var _ A = nil',
  ].join('\n'))).toEqual([
    '5:6 function F', '8:19 method Pile.Été', '9:13 method Vide.V', '11:6 struct Pile', '15:2 interface A', '16:2 class B', '18:6 class Tab',
    '19:5 variable x', '19:8 variable y', '21:2 constant Un', '22:2 constant Deux', '26:2 variable p', '27:2 variable q',
  ]);
});

test('symboles Python : classes imbriquées, branches, guillemets triples dans une chaîne', () => {
  const text = [
    'X = 1', 'X = 2', 'nom: str = "a"', 'x == 1', "q = '\"\"\"'", 'class A:', '    """', '    def non(): pass', '    """', '    def f(', '        self,', '    ):', '        def interne(): pass',
    '    if X:', '        async def g(self): pass', '    else:', '        def g(self): pass', '    class B:', '        def h(self): pass', 'if X:', '    def libre(): pass', 's = """a""" + """', 'def non(): pass', '"""', 'def fin(): pass',
  ].join('\r\n');
  expect(list('python', text)).toEqual(['1:1 constant X', '3:1 variable nom', '5:1 variable q', '22:1 variable s', '6:7 class A', '10:9 method A.f', '15:19 method A.g', '17:13 method A.g', '18:11 class A.B', '19:13 method A.B.h', '21:9 function libre', '25:5 function fin']);
  // Les boutons au-dessus des tests lisent les mêmes blocs.
  expect(testLines('python', 'class TestA:\n    def test_a(self):\n        x = 1\n    if x:\n        def test_b(self): pass\n').map((t) => t.name)).toEqual(['', 'TestA', 'TestA::test_a', 'TestA::test_b']);
});

test('symboles Perl : paquets, constantes, attributs, documentation ignorée', () => {
  expect(list('perl', [
    'package A::B;', 'use constant PI => 3;', 'use constant {', '    UN => 1,', '    DEUX => 2,', '};', 'use constant { X => 1, Y => 2 };', 'our $VERSION = 1;', "has 'nom' => (is => 'ro');", 'has age => (', ');',
    '=head1 DOC', 'sub non {}', '=cut', 'sub f { 1 }', 'sub C::g { 1 }', 'package D { sub h { 1 } }', '# sub non2 {', '__END__', 'sub fin {}',
  ].join('\n'))).toEqual([
    '1:9 module A::B', '2:14 constant A::B.PI', '4:5 constant A::B.UN', '5:5 constant A::B.DEUX', '7:16 constant A::B.X', '7:24 constant A::B.Y', '8:5 variable A::B.$VERSION', '9:6 property A::B.nom', '10:5 property A::B.age',
    '15:5 function A::B.f', '16:8 function C.g', '17:9 module D', '17:17 function D.h',
  ]);
});

test('index du projet : texte non enregistré, fichier modifié ou supprimé, dépendances et fichiers écartés', async () => {
  const root = project();
  for (const dir of ['vendor/x', 'cache']) mkdirSync(join(root, dir), { recursive: true });
  writeFileSync(join(root, 'vendor/x/x.go'), 'package x\nfunc Dependance() {}\n');
  writeFileSync(join(root, 'cache/c.py'), 'def ignore(): pass\n');
  const index = new SymbolIndex(root);
  const names = async (unsaved: Record<string, string> = {}) => (await index.list(unsaved, ['cache/'])).flatMap((f) => f.symbols.map((s) => s.name));
  const first = await names();
  expect(first).toEqual(expect.arrayContaining(['Add', 'main', 'TestAdd', 'add', 'test_ok', 'Calc', 'hello']));
  expect(first.filter((n) => ['Dependance', 'ignore'].includes(n))).toEqual([]);
  const app = join(root, 'app.py');
  expect(await names({ [app]: 'def brouillon(): pass\n' })).toContain('brouillon');
  expect(await names()).not.toContain('brouillon');
  writeFileSync(app, 'def neuf(): pass\n');
  utimesSync(app, new Date(), new Date(Date.now() + 5000));
  rmSync(join(root, 'lib/Late.pm'));
  const next = await names();
  expect(next).toContain('neuf');
  expect(next).not.toContain('hello');
});
