import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, tmpdir } from '../src/main/paths';
import { describe, expect, test } from 'vitest';
import { goLines, parseGoProfile } from '../src/main/coverage';
import { TestRunner } from '../src/main/testing';
import type { CoverageReport, TestEvent } from '../src/shared/types';
import { has, PERL, PYTEST_PATH, settings, SH, sh, tempDir } from './fixture';

const SOURCES: Record<string, string> = {
  'go.mod': 'module exemple.fr/outil\n\ngo 1.24\n',
  'calc/calc.go': 'package calc\n\n// Signe : é\nfunc Signe(n int) string {\n\tif n < 0 {\n\t\treturn "é-"\n\t} else if n == 0 { return "0" }\n\n\tf := func() string { return "jamais" }\n\t_ = f\n\treturn "+"\n}\n',
  'calc/calc_test.go': 'package calc\n\nimport "testing"\n\nfunc TestPlus(t *testing.T) {\n\tif Signe(1) != "+" {\n\t\tt.Fatal()\n\t}\n}\n\nfunc TestMoins(t *testing.T) {\n\tSigne(-1)\n\tt.Error("échec voulu")\n}\n',
  'calc/types.go': 'package calc\n\ntype T struct{}\n',
  'autre/autre.go': 'package autre\n\nfunc F() {}\n',
  'paquet/__init__.py': '',
  'paquet/mod.py': '"""Doc."""\nX = [\n    1,\n    2,\n]\n\n\ndef signe(n):\n    """Doc."""\n    if n < 0:\n        return "-"\n    return "+"\n\n\ndef exclu():  # pragma: no cover\n    return 1\n',
  'orphelin.py': 'x = 1\n',
  'vide.py': '# rien\n',
  'test_a.py': 'import sys\nfrom paquet.mod import signe\n\n\ndef test_plus():\n    assert signe(1) == "+"\n',
  'test_b.py': 'from paquet.mod import signe\n\n\ndef test_moins():\n    assert signe(-1) == "x"\n',
  'lib/Outil.pm': 'package Outil;\nuse strict;\nuse warnings;\n\nour $V = 1;\nif ($V > 5) {\n    $V = 9;\n}\n\nsub signe {\n    my ($n) = @_;\n    if ($n < 0) {\n        return "-";\n    }\n    return "+";\n}\n\nsub jamais {\n    return 3;\n}\n\n1;\n',
  'lib/Seul.pm': 'package Seul;\nsub x { 1 }\n1;\n',
  't/lib/Aide.pm': 'package Aide;\nsub aide { 1 }\n1;\n',
  't/a.t': 'use strict;\nuse warnings;\nuse Test::More tests => 3;\nuse lib "t/lib";\nuse Aide;\nuse Outil;\nis(Outil::signe(1), "+");\nis((caller(0))[3], undef);\nmy $pid = fork;\nif (!$pid) { Outil::signe(-1); exit 0 }\nwaitpid $pid, 0;\nchdir "/";\nok(1);\n',
};

function sources(): string {
  // Une espace dans le chemin : les options passées à prove sont coupées aux espaces.
  const root = join(tempDir('triskell cover '), 'mon projet');
  for (const [name, text] of Object.entries(SOURCES)) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), text);
  }
  return root;
}
function runner(root: string, python?: string) {
  const last = new Map<string, TestEvent>();
  const s = settings();
  if (python) s.tools.python = python;
  return { last, runner: new TestRunner(root, () => s, join(__dirname, '..', 'resources'), (e) => last.set(e.id, { ...last.get(e.id), ...e })) };
}
const lines = (r: CoverageReport | undefined, end: string) => {
  const f = r!.files.find((f) => f.path.endsWith(end))!;
  return { hit: f.hit, partial: f.partial, miss: f.miss, score: `${f.covered}/${f.total}` };
};
// Un dossier temporaire à part : d'autres fichiers de tests mesurent aussi, en même temps.
process.env.TMPDIR = process.env.TEMP = process.env.TMP = tempDir('triskell-tmp-');
const leftovers = () => readdirSync(tmpdir()).filter((n) => n.startsWith('triskell-cover-')).length;

test('Go : accolades, commentaires et blocs sur une même ligne', () => {
  const text = 'func F() {\n\tif x {\n\t\t// rien\n\t\ta()\n\t} else { b() }\n}\n';
  const blocks = parseGoProfile('mode: set\nm/f.go:1.11,2.7 1 1\nm/f.go:2.7,5.3 1 0\nm/f.go:5.10,5.15 1 1\nligne abîmée\n');
  expect([...goLines(text, blocks)]).toEqual([[2, 3], [4, 1], [5, 3]]);
});

describe('mesure réelle', () => {
  test('Go : blocs atteints, pourcentage identique à go tool cover, test en échec compris', async () => {
    const root = sources();
    const { runner: r, last } = runner(root);
    const items = (await r.discover()).items.filter((i) => i.language === 'go');
    const all = await r.run(items, 'all');
    expect(lines(all, 'calc.go')).toEqual({ hit: [5, 6, 10, 11], partial: [7, 9], miss: [], score: '6/8' });
    sh(join(root, 'calc'), SH, '-c', 'go test -coverprofile=c.out . || true');
    expect(sh(join(root, 'calc'), 'go', 'tool', 'cover', '-func=c.out')).toContain('75.0%');
    expect(last.get(items.find((i) => i.name === 'TestMoins')!.id)!.state).toBe('failed');
    expect(all!.unloaded.map((p) => p.slice(root.length + 1))).toEqual(['autre/autre.go']);
    // Un seul test : le cas négatif n'est plus atteint.
    const one = await r.run(items.filter((i) => i.name === 'TestPlus'), 'some');
    expect(lines(one, 'calc.go').miss).toEqual([6]);
    expect(one!.unloaded).toEqual([]);
    // Un paquet qui ne compile pas n'a pas de mesure.
    writeFileSync(join(root, 'calc/types.go'), 'package calc\nfunc {');
    expect((await r.run(items, 'some'))!.files).toEqual([]);
    expect(await r.run(items)).toBeUndefined();
    expect(leftovers()).toBe(0);
  });

  test.skipIf(!PERL)('Perl : code hors fonction, processus fils, aides de test écartées', async () => {
    const root = sources();
    const { runner: r, last } = runner(root);
    const items = (await r.discover()).items.filter((i) => i.language === 'perl');
    const all = await r.run(items, 'all');
    expect(last.get(items[0].id)).toMatchObject({ state: 'passed' });
    expect(all!.files.map((f) => f.path.slice(root.length + 1))).toEqual(['lib/Outil.pm']);
    expect(lines(all, 'Outil.pm')).toEqual({ hit: [5, 6, 11, 12, 13, 15], partial: [], miss: [7, 19], score: '6/8' });
    expect(all!.unloaded.map((p) => p.slice(root.length + 1))).toEqual(['lib/Seul.pm']);
    expect(leftovers()).toBe(0);
  });

  const python = settings().tools.python;
  test.skipIf(!has('debugpy') || !PYTEST_PATH || !existsSync(python))('Python : lancements réunis, docstrings et pragma écartés, deux façons de mesurer', async () => {
    const root = sources();
    const { runner: r } = runner(root);
    const items = (await r.discover()).items.filter((i) => i.language === 'python');
    const expected = { hit: [2, 8, 10, 11, 12], partial: [], miss: [], score: '5/5' };
    const all = await r.run(items, 'all');
    expect(all!.errors).toEqual([]);
    expect(lines(all, 'mod.py')).toEqual(expected);
    expect(all!.files.map((f) => f.path.slice(root.length + 1))).toEqual(['paquet/mod.py']);
    expect(all!.unloaded.map((p) => p.slice(root.length + 1))).toEqual(['orphelin.py']);
    expect(lines(await r.run(items.filter((i) => i.name === 'test_plus'), 'some'), 'mod.py').miss).toEqual([11]);
    // Avant Python 3.12, la mesure passe par sys.settrace.
    process.env.TRISKELL_COVER_TRACE = '1';
    try {
      expect(lines(await r.run(items, 'some'), 'mod.py')).toEqual(expected);
      writeFileSync(join(root, 'test_a.py'), `${SOURCES['test_a.py']}    sys.settrace(None)\n`);
      expect((await r.run(items.filter((i) => i.name === 'test_plus'), 'some'))!.errors[0]).toContain('autre outil');
    } finally {
      delete process.env.TRISKELL_COVER_TRACE;
    }
  });

  test.skipIf(!PERL)('fichier changé pendant les tests, et arrêt : aucune ligne trompeuse', async () => {
    const root = sources();
    writeFileSync(join(root, 't/a.t'), 'use Test::More tests => 1;\nuse Outil;\nopen my $f, ">>", "lib/Outil.pm"; print $f "# fin\\n"; close $f;\nok(1);\n');
    const { runner: r } = runner(root);
    const items = (await r.discover()).items.filter((i) => i.language === 'perl');
    const report = await r.run(items, 'some');
    expect(report!.files.map((f) => f.mtime)).toEqual([0]);
    writeFileSync(join(root, 't/a.t'), 'use Outil; sleep 20;\n');
    const slow = r.run(items, 'some');
    setTimeout(() => r.stop(), 300);
    expect(await slow).toBeUndefined();
    expect(leftovers()).toBe(0);
  });
});
