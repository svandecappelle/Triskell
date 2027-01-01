import { findHits, fingerprint, matcher, replaceHits } from '../src/shared/search';
import { expect, test } from 'vitest';
import { encodeMessage, MessageDecoder } from '../src/shared/framing';
import { RpcClient } from '../src/shared/rpc';
import { fuzzyScore, splitArgs } from '../src/shared/text';
import { isPytestFile, PYTEST_FILES, pytestFiles } from '../src/shared/pytest';
import { isTestFile, testLines } from '../src/shared/test-lines';
import { merge } from '../src/main/settings';
import { parseStatus } from '../src/main/git';

test('décodage : messages accolés, fragmentés à chaque octet, accents', () => {
  const messages = [{ a: 'é€😀' }, { b: 'x'.repeat(5000) }, { c: 1 }];
  const bytes = Buffer.concat(messages.map(encodeMessage));
  for (const step of [1, 7, bytes.length]) {
    const got: unknown[] = [];
    const d = new MessageDecoder((m) => got.push(m));
    for (let i = 0; i < bytes.length; i += step) d.push(bytes.subarray(i, i + step));
    expect(got).toEqual(messages);
  }
});

test('RPC : réponse, erreur, annulation, requête entrante, fermeture', async () => {
  const sent: any[] = [];
  const rpc = new RpcClient((m) => sent.push(m));
  const a = rpc.request('a');
  await rpc.receive({ id: 1, result: 42 });
  expect(await a).toBe(42);
  let cancel = () => {};
  const b = rpc.cancellable('b', {}, (c) => (cancel = c));
  cancel();
  expect(sent.at(-1)).toMatchObject({ method: '$/cancelRequest', params: { id: 2 } });
  await rpc.receive({ id: 2, error: { code: -32800, message: 'annulée' } });
  await expect(b).rejects.toThrow('annulée');
  rpc.on('q', () => undefined);
  await rpc.receive({ id: 9, method: 'q' });
  expect(sent.at(-1)).toEqual({ jsonrpc: '2.0', id: 9, result: null });
  await rpc.receive({ id: 10, method: 'inconnue' });
  expect(sent.at(-1).error.code).toBe(-32601);
  const c = rpc.request('c');
  rpc.close();
  await expect(c).rejects.toThrow('Serveur arrêté');
  const count = sent.length;
  rpc.notify('d');
  expect(sent.length).toBe(count);
});

test('arguments, recherche floue et fusion des réglages', () => {
  expect(splitArgs(`a "b c" --x='d e' "q\\"r\\""`)).toEqual(['a', 'b c', '--x=d e', 'q"r"']);
  expect(fuzzyScore('mgo', 'main.go')).toBeGreaterThan(0);
  expect(fuzzyScore('zz', 'main.go')).toBe(0);
  expect(fuzzyScore('main', 'main.go')).toBeGreaterThan(fuzzyScore('main', 'src/domain.go'));
  expect(merge({ a: { b: 1, c: 2 }, l: [1] }, { a: { b: 3 }, l: [] })).toEqual({ a: { b: 3, c: 2 }, l: [] });
});

test('statut Git : espaces, renommage, conflit', () => {
  const raw = ['# branch.head main', '# branch.upstream origin/main', '# branch.ab +2 -1', '1 MM N... 100644 100644 100644 aaa bbb un fichier.go', '2 R. N... 100644 100644 100644 aaa bbb R100 neuf.py', 'vieux.py', 'u UU N... 1 2 3 4 a b c conflit.pl', '? nouveau.t', ''].join('\0');
  expect(parseStatus(raw)).toEqual({
    branch: 'main', upstream: 'origin/main', ahead: 2, behind: 1,
    files: [
      { path: 'un fichier.go', status: 'M', staged: true },
      { path: 'un fichier.go', status: 'M', staged: false },
      { path: 'neuf.py', from: 'vieux.py', status: 'R', staged: true },
      { path: 'conflit.pl', status: 'U', staged: false, conflict: { kind: 'UU', versions: 'b c' } },
      { path: 'nouveau.t', status: '?', staged: false },
    ],
  });
});

const OPTIONS = { regex: false, caseSensitive: true, wholeWord: false, files: '', ignored: false };
function replaceIn(text: string, query: string, template: string, options: Partial<typeof OPTIONS> = {}, choose: (i: number) => boolean = () => true) {
  const o = { ...OPTIONS, ...options };
  const hits = findHits(text, matcher(query, o));
  return replaceHits(text, hits, new Set(hits.filter((_, i) => choose(i))), template, o.regex);
}

test('remplacement : texte littéral, groupes, mot entier, fins de ligne', () => {
  const done = (...a: Parameters<typeof replaceIn>) => replaceIn(...a).text;
  expect(done('a.b a.b axb', 'a.b', '$1$&')).toBe('$1$& $1$& axb');
  expect(done('nom prénom nom_x nom', 'nom', 'N', { wholeWord: true })).toBe('N prénom nom_x N');
  expect(done('été Été', 'ÉTÉ', 'x', { caseSensitive: false })).toBe('x x');
  expect(done('f(a, b)', '(\\w), (?<deux>\\w)', '$<deux>, $1 $$ $& $9 $12', { regex: true })).toBe('f(b, a $ a, b $9 a2)');
  expect(done('x\r\ny\r\n', '^(.)$', '$1\\n\\t!', { regex: true })).toBe('x\r\n\t!\r\ny\r\n\t!\r\n');
  expect(done('a\n\nb', '^', '# ', { regex: true })).toBe('# a\n# \n# b');
  expect(done('un deux', 'un ', '')).toBe('deux');
  expect(done('😀a😀', 'a', 'é')).toBe('😀é😀');
  expect(() => matcher('(', { ...OPTIONS, regex: true })).toThrow();
});

test('remplacement partiel : les autres occurrences sont suivies à leur nouvelle place', () => {
  let seed = 3;
  const random = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
  for (let i = 0; i < 300; i++) {
    const text = Array.from({ length: random(60) }, () => ['a', 'b', ' ', '\n', '\r\n', 'é'][random(6)]).join('');
    const kept = replaceIn(text, 'a', ['', 'bb', 'x\\ny'][random(3)], { regex: true }, () => random(2) === 0);
    const applied = [...kept.edits].reverse().reduce((t, e) => t.slice(0, e.start) + e.text + t.slice(e.end), text);
    expect(applied).toBe(kept.text);
    // Aucun texte de remplacement ne contient « a » : une nouvelle recherche doit rendre exactement le reste.
    expect(kept.rest).toEqual(findHits(kept.text, matcher('a', OPTIONS)));
  }
  expect(fingerprint('ab')).not.toBe(fingerprint('ba'));
});

test('tests repérés dans le texte : Go, Python et Perl', () => {
  const names = (language: 'go' | 'python' | 'perl', text: string) => testLines(language, text).map((t) => `${t.line} ${t.name}`);
  expect(names('go', '// é\npackage a\n\nfunc TestA(t *testing.T) {}\nfunc TestMain(m *testing.M) {}\nfunc Testament() {}\nfunc TestÉté(t *testing.T) {}\n\tfunc TestB() {}\nfunc FuzzC(f *testing.F) {}\nfunc Example() {}\n'))
    .toEqual(['2 ', '4 TestA', '7 TestÉté', '9 FuzzC', '10 Example']);
  expect(names('go', 'package a\nfunc aide() {}\n')).toEqual([]);
  expect(names('python', [
    'import unittest', '"""', 'def test_doc(): pass', '"""', '# def test_non(): """',
    '@pytest.mark.x', 'async def test_a():', '    def test_interne(): pass', '',
    'class TestB:', '    """Doc."""', '    def aide(self): pass', '    def test_c(self): pass', '    class TestD:', '        def test_e(self): pass', '    def test_f(self): pass',
    'class Autre:', '    def test_non(self): pass', 'class Cas(unittest.TestCase):', '    def test_g(self): pass',
  ].join('\n'))).toEqual(['1 ', '7 test_a', '10 TestB', '13 TestB::test_c', '14 TestB::TestD', '15 TestB::TestD::test_e', '16 TestB::test_f', '19 Cas', '20 Cas::test_g']);
  expect(names('perl', 'ok(1);')).toEqual(['1 ']);
  expect([isTestFile('python', 'a/test_x.py'), isTestFile('python', 'a/x.py'), isTestFile('go', 'x_test.go'), isTestFile('perl', 't/a.t')]).toEqual([true, false, true, true]);
});

test('pytest : motifs de python_files, selon le fichier de configuration', () => {
  expect(pytestFiles('setup.cfg', '[aliases]\ntest=pytest\n\n[tool:pytest]\naddopts = -s\npython_files = tests/*/*.py\n\n# note\n[autre]\npython_files = non.py\n')).toEqual(['tests/*/*.py']);
  expect(pytestFiles('pytest.ini', '[pytest]\r\npython_files =\r\n    test_*.py  # usuels\r\n    # seul\r\n    check_*.py "a b.py"\r\naddopts = -q\r\n')).toEqual(['test_*.py', 'check_*.py', 'a b.py']);
  expect(pytestFiles('pyproject.toml', '[project]\nname = "x"\n[tool.pytest.ini_options]\npython_files = [\n  "test_[ab]*.py", # "non"\n  \'*_spec.py\',\n]\n[tool.ruff]\n')).toEqual(['test_[ab]*.py', '*_spec.py']);
  expect(pytestFiles('pyproject.toml', '[tool.pytest.ini_options]\npython_files = "a.py b.py"\n')).toEqual(['a.py', 'b.py']);
  // Configuré sans ce réglage, ou pas du tout : la recherche ne continue que dans le second cas.
  expect([pytestFiles('tox.ini', '[pytest]\naddopts = -q\n'), pytestFiles('pytest.ini', '')]).toEqual([PYTEST_FILES, PYTEST_FILES]);
  expect([pytestFiles('tox.ini', '[tox]\n'), pytestFiles('setup.cfg', '[metadata]\n'), pytestFiles('pyproject.toml', '[project]\n')]).toEqual([undefined, undefined, undefined]);
});

test('pytest 9 : pytest.toml et [tool.pytest]', () => {
  expect(pytestFiles('pytest.toml', '# c\r\n[pytest] # d\r\npython_files = [\r\n  "x.py", # "non" ]\r\n  \'y_[ab].py\',\r\n]\r\n')).toEqual(['x.py', 'y_[ab].py']);
  // Même vides, ces fichiers passent avant les autres ; un [tool.pytest] vide, non.
  expect([pytestFiles('pytest.toml', ''), pytestFiles('.pytest.toml', '[pytest]\n')]).toEqual([PYTEST_FILES, PYTEST_FILES]);
  const project = (text: string) => pytestFiles('pyproject.toml', text);
  expect([project('[tool.pytest]\n'), project('[tool.pytest]\naddopts = ["-q"]\n'), project('[tool.pytest.ini_options]\n')]).toEqual([undefined, PYTEST_FILES, PYTEST_FILES]);
  expect(project('[project]\nname = "x"\n[tool.pytest]\nmarkers = [\n  "lent: [tool.x]",\n]\npython_files = ["n_*.py"]\n[tool.ruff]\npython_files = ["non.py"]\n')).toEqual(['n_*.py']);
  expect([project('[tool]\npytest.python_files = ["p.py"]\n'), project('[ tool . "pytest" ]\npython_files = ["t\\\\u.py"]')]).toEqual([['p.py'], ['t\\u.py']]);
  // Un texte sur plusieurs lignes n'est pas une section.
  expect(project('[project]\ndescription = '+"'''"+'\n[tool.pytest]\npython_files = ["non.py"]\n'+"'''"+'\n')).toBeUndefined();
});

test('pytest : fichiers que ces motifs désignent', () => {
  const kept = (pattern: string, ...paths: string[]) => paths.filter((p) => isPytestFile(p, [pattern]));
  expect(kept('tests/*/*.py', '/p/tests/api/admin.py', '/p/tests/api/game/ships.py', '/p/tests/conftest.py', '/p/app/models.py', '/p/tests/api/a.txt')).toEqual(['/p/tests/api/admin.py', '/p/tests/api/game/ships.py']);
  expect(kept('check_?.py', '/p/a/check_1.py', '/p/check_12.py', '/check_1.py/b.py')).toEqual(['/p/a/check_1.py']);
  expect(kept('t[!a-c].py', '/p/td.py', '/p/ta.py')).toEqual(['/p/td.py']);
  // Windows ne distingue pas les majuscules.
  expect([kept('test_*.py', 'C:/p/Test_A.py'), kept('test_*.py', '/p/Test_A.py')]).toEqual([['C:/p/Test_A.py'], []]);
});
