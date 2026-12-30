import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, exe, join, realpath, WINDOWS } from '../src/main/paths';
import { beforeAll, describe, expect, test } from 'vitest';
import { Analyzer, byteOffset, format, type NavigateAction } from '../src/go-lsp/analyze';
import { exec } from '../src/main/exec';
import { checkPackage, gofmt } from '../src/go-lsp/check';
import { script, tempDir } from './fixture';

/** Fichier réservé à une autre plateforme que celle des tests. */
const ELSEWHERE = WINDOWS ? 'm_linux.go' : 'm_windows.go';
const go = join(execFileSync('go', ['env', 'GOROOT'], { encoding: 'utf8' }).trim(), 'bin', exe('go'));
let analyzer: Analyzer;
beforeAll(async () => {
  // Garde le cache de compilation de Go, que XDG_CACHE_HOME déplacerait.
  process.env.GOCACHE = execFileSync(go, ['env', 'GOCACHE'], { encoding: 'utf8' }).trim();
  process.env.XDG_CACHE_HOME = tempDir('triskell-cache-');
  analyzer = new Analyzer(go, join(__dirname, '..', 'resources', 'go'));
  // Sur une machine neuve, compiler l'aide et la bibliothèque standard dépasse le délai d'un test.
  await Promise.all([analyzer.helper(tempDir('triskell-go-')), exec(go, ['list', '-deps', '-test', '-export', 'net/http', 'testing'])]);
}, 240_000);

const TYPES = `package main

import (
	"fmt"
	"net/http"
	"exemple/modele"
)

type Base struct{ ID int }

func (b *Base) Cle() string { return "" }

type Adresse struct{ Rue, Ville string }

type Personne struct {
	Base
	Nom     string
	Adresse *Adresse
	amis    []Personne
}

func (p Personne) Saluer(qui string) {}
func (p *Personne) Vieillir()        {}

type Boite[T any] struct{ Contenu T }

func trouver() (*Personne, error) { return nil, nil }

var _ = fmt.Sprint
var _ http.Client
var _ modele.Compte
`;
/** Le repère | marque le curseur, dans le corps d'une fonction. */
async function ask(body: string, options: { files?: Record<string, string>; name?: string; text?: string } = {}) {
  const root = tempDir('triskell-go-comp-');
  const files: Record<string, string> = {
    'go.mod': 'module exemple\n\ngo 1.24\n',
    'modele/compte.go': 'package modele\n\ntype Compte struct{ Solde int; secret int }\n\nfunc (c Compte) Debiter(n int) {}\n',
    ...options.files,
  };
  for (const [f, t] of Object.entries(files)) {
    mkdirSync(dirname(join(root, f)), { recursive: true });
    writeFileSync(join(root, f), t);
  }
  const marked = options.text ?? `${TYPES}\nfunc main() {\n\tp := Personne{}\n\t${body}\n}\n`;
  const at = marked.indexOf('|');
  const before = marked.slice(0, at).split('\n');
  const text = marked.slice(0, at) + marked.slice(at + 1);
  const file = join(root, options.name ?? 'main.go');
  const items = await analyzer.complete(file, byteOffset(text, { line: before.length - 1, character: before.at(-1)!.length }), new Map([[file, text]]));
  return items.sort((a, b) => (a.sortText! < b.sortText! ? -1 : 1));
}
const labels = async (...args: Parameters<typeof ask>) => (await ask(...args)).map((i) => i.label);
const MEMBERS = ['Adresse', 'Base', 'Nom', 'amis', 'ID', 'Cle', 'Saluer', 'Vieillir'];

describe.concurrent('complétion Go', () => {
  test.for([
    ['p.|', MEMBERS],
    ['p.N|', MEMBERS],
    ['é := "é"; _ = é; p.|', MEMBERS],
    ['p.|\n\tfmt.Println("suite")', MEMBERS],
    ['p.Adresse.|', ['Rue', 'Ville']],
    ['p.amis[0].|', MEMBERS],
    ['fmt.Println(p.|', MEMBERS],
    ['fmt.Println(p.|)', MEMBERS],
    ['if p.|', MEMBERS],
    ['if p.| {\n\t}', MEMBERS],
    ['if p.| == "a" {\n\t}', MEMBERS],
    ['for _, a := range p.|', MEMBERS],
    ['for _, a := range p.amis {\n\t\ta.|\n\t}', MEMBERS],
    ['q, err := trouver()\n\tif err != nil {\n\t\treturn\n\t}\n\tq.|', MEMBERS],
    ['f := func(a Adresse) { a.| }', ['Rue', 'Ville']],
    ['x := p.|', MEMBERS],
    ['return p.|', MEMBERS],
    ['b := Boite[Adresse]{}\n\tb.Contenu.|', ['Rue', 'Ville']],
    ['c := modele.Compte{}\n\tc.|', ['Solde', 'Debiter']],
    ['switch p.| {\n\t}', MEMBERS],
    ['p.Nom = "a"; p.Adresse = &Adresse{|}', null],
  ] as const)('%s', async ([body, expected]) => {
    if (expected) expect(await labels(body)).toEqual(expected);
    else expect((await labels(body)).slice(0, 2)).toEqual(['Rue', 'Ville']);
  });

  test('littéraux de structure : champs restants seulement', async () => {
    expect(await labels('_ = Personne{Nom: "a", |}')).toEqual(['Adresse', 'Base', 'amis']);
    expect(await labels('_ = Personne{\n\t\tNom: "a",\n\t\t|\n\t}')).toEqual(['Adresse', 'Base', 'amis']);
    expect((await labels('_ = []Adresse{{R|}}')).slice(0, 2)).toEqual(['Rue', 'Ville']);
    expect((await ask('_ = Adresse{|}'))[0]).toMatchObject({ label: 'Rue', detail: 'string', insertText: 'Rue: ' });
  });

  test('paquets, noms locaux, et silence hors du code', async () => {
    const http = await labels('var r http.Request; r.|');
    expect(http).toEqual(expect.arrayContaining(['URL', 'Header', 'FormValue']));
    expect(http).not.toContain('ctx');
    const pkg = await ask('fmt.|');
    expect(pkg.find((i) => i.label === 'Println')).toMatchObject({ insertText: 'Println($0)', insertTextFormat: 2 });
    const names = await labels('valeur := 1\n\tva|\n\tapres := 2');
    expect(names[0]).toBe('p');
    expect(names).toEqual(expect.arrayContaining(['valeur', 'Personne', 'fmt', 'append', 'return']));
    expect(names).not.toContain('apres');
    expect(await labels('s := "p.|"')).toEqual([]);
    expect(await labels('// p.|')).toEqual([]);
    expect(await labels('nou| := 1')).toEqual([]);
  });

  test('type d’un autre fichier du paquet, ou d’un paquet qui ne compile pas', async () => {
    const files = { 'autre.go': 'package main\n\ntype Autre struct{ Champ int }\n', 'casse/c.go': 'package casse\n\ntype C struct{ Visible int }\n\nfunc F() { rien() }\n' };
    expect(await labels('', { files, text: 'package main\n\nfunc main() {\n\tvar a Autre\n\ta.|\n}\n' })).toEqual(['Champ']);
    expect(await labels('', { files, text: 'package main\n\nimport "exemple/casse"\n\nfunc main() {\n\tvar c casse.C\n\tc.|\n}\n' })).toEqual(['Visible']);
  });

  test('fichiers de test, internes et externes', async () => {
    const files = { 'modele/interne_test.go': 'package modele\n\ntype Aide struct{ X int }\n' };
    expect(await labels('', { files, name: 'modele/a_test.go', text: 'package modele\n\nfunc f() {\n\tvar c Compte\n\tc.|\n}\n' })).toEqual(['Solde', 'secret', 'Debiter']);
    expect(await labels('', { files, name: 'modele/b_test.go', text: 'package modele_test\n\nimport "exemple/modele"\n\nfunc f() {\n\tvar c modele.Compte\n\tc.|\n}\n' })).toEqual(['Solde', 'Debiter']);
  });
});

const PROJECT: Record<string, string> = {
  'go.mod': 'module ex\n\ngo 1.24\n',
  'main.go': `package main

import (
	"fmt"
	alias "strings"

	"ex/m"
)

type Local struct {
	m.Base
	Nom string
}

func main() {
	é := "é"; l := Local{Nom: é}
	fmt.Println(l.Nom, l.Base.ID, m.Total, alias.ToUpper("a"))
	var s m.Forme = m.Rond{}
	s.Aire()
	switch x := any(l).(type) {
	case Local:
		_ = x.Nom
	case int:
		_ = x
	}
}
`,
  'm/m.go': `package m

// Base porte l'identifiant.
type Base struct{ ID int }

// Total est public.
const Total = 3

type Forme interface{ Aire() float64 }
type Rond struct{}

func (Rond) Aire() float64 { return aide() }
func (Rond) String() string { return "rond" }

func aide() float64 { return Total }

type Pile[T any] struct{ hauts []T }

func (p *Pile[T]) Empiler(v T) { p.hauts = append(p.hauts, v) }
`,
  'm/interne_test.go': 'package m\n\nimport "testing"\n\nfunc TestAide(t *testing.T) { _ = aide(); var p Pile[int]; p.Empiler(1) }\n',
  'm/externe_test.go': 'package m_test\n\nimport ("fmt"; "testing"; "ex/m")\n\nfunc TestTotal(t *testing.T) { _ = m.Total; m.Rond{}.Aire(); _ = fmt.Sprint(m.Rond{}) }\n',
  [`m/${ELSEWHERE}`]: 'package m\n\nvar _ = aide()\n',
};

/** `where` : « fichier texte|avec curseur ». Rend « fichier:ligne:colonne ». */
async function nav(action: NavigateAction, where: string, options: { files?: Record<string, string>; newName?: string; open?: Record<string, string> } = {}) {
  const root = tempDir('triskell-go-nav-');
  const files = { ...PROJECT, ...options.files };
  for (const [f, t] of Object.entries(files)) {
    mkdirSync(dirname(join(root, f)), { recursive: true });
    writeFileSync(join(root, f), t);
  }
  const [name, marked] = [where.slice(0, where.indexOf(' ')), where.slice(where.indexOf(' ') + 1)];
  const text = options.open?.[name] ?? files[name];
  const at = text.indexOf(marked.replace('|', ''));
  if (at < 0) throw new Error(`introuvable : ${marked}`);
  const open = new Map(Object.entries({ [name]: text, ...options.open }).map(([f, t]) => [join(root, f), t]));
  const r = await analyzer.navigate(action, join(root, name), Buffer.byteLength(text.slice(0, at + marked.indexOf('|'))), open, root, options.newName);
  const result = Object.fromEntries(Object.entries(files).map(([f]) => [f, options.open?.[f] ?? files[f]]));
  // Applique les modifications de la fin vers le début.
  for (const l of [...(r.locations ?? [])].reverse()) {
    const f = l.file.slice(root.length + 1);
    if (!(f in result)) continue;
    const lines = result[f].split('\n');
    const { start, end } = l.range;
    lines[start.line] = lines[start.line].slice(0, start.character) + (options.newName ?? '') + lines[end.line].slice(end.character);
    result[f] = lines.join('\n');
  }
  return { ...r, at: (r.locations ?? []).map((l) => `${l.file.startsWith(root) ? l.file.slice(root.length + 1) : l.file}:${l.range.start.line + 1}:${l.range.start.character + 1}`), result, root };
}
/** Compile le résultat, tests compris : la preuve que le renommage est complet. */
function builds(result: Record<string, string>) {
  const root = tempDir('triskell-go-vet-');
  for (const [f, t] of Object.entries(result)) {
    mkdirSync(dirname(join(root, f)), { recursive: true });
    writeFileSync(join(root, f), t);
  }
  execFileSync(go, ['vet', './...'], { cwd: root, stdio: 'pipe' });
}

describe.concurrent('navigation Go sans gopls', () => {
  test.for([
    ['main.go fmt.Println(l.N|om', 'main.go:12:2'],
    ['main.go l.Base.I|D', 'm/m.go:4:19'],
    ['main.go |m.Total', 'main.go:7:2'],
    ['main.go m.Tot|al', 'm/m.go:7:7'],
    ['main.go Local{Nom: é|}', 'main.go:16:2'],
    ['main.go s.Aire|()', 'm/m.go:9:23'],
    ['main.go "ex/|m"', 'm/m.go:1:9'],
    ['main.go _ = x|.Nom', 'main.go:20:9'],
    ['m/interne_test.go aide|()', 'm/m.go:15:6'],
    ['m/interne_test.go p.Emp|iler', 'm/m.go:19:19'],
    ['m/externe_test.go m.Tot|al', 'm/m.go:7:7'],
  ] as const)('définition : %s', async ([where, expected]) => {
    const { at } = await nav('definition', where);
    expect(at).toEqual([expected]);
  });

  test('définition dans la bibliothèque standard, puis à partir de là', async () => {
    const { locations } = await nav('definition', 'main.go fmt.Print|ln');
    const [{ file, range }] = locations!;
    expect(file).toMatch(/\/src\/fmt\/print\.go$/);
    const text = readFileSync(file, 'utf8');
    expect(text.split('\n')[range.start.line]).toMatch(/^func Println\(/);
    expect(range.start.character).toBe(5);
    const at = Buffer.byteLength(text.slice(0, text.indexOf('Fprintln(os.Stdout')));
    const next = await analyzer.navigate('definition', file, at, new Map([[file, text]]), '/ailleurs');
    expect(text.split('\n')[next.locations![0].range.start.line]).toMatch(/^func Fprintln\(/);
    const method = await nav('definition', 'a.go r.Hea|der', { files: { 'a.go': 'package main\n\nimport "net/http"\n\nfunc a(r *http.Request) { _ = r.Header }\n' } });
    expect(readFileSync(method.locations![0].file, 'utf8').split('\n')[method.locations![0].range.start.line]).toMatch(/^\tHeader Header/);
  });

  test('références : paquets, tests internes et externes, interface et types qui la réalisent', async () => {
    expect((await nav('references', 'm/m.go Tot|al = 3')).at).toEqual(['m/externe_test.go:5:38', 'm/m.go:7:7', 'm/m.go:15:30', 'main.go:17:34']);
    expect((await nav('references', 'main.go s.Ai|re()')).at).toEqual(['m/externe_test.go:5:54', 'm/m.go:9:23', 'm/m.go:12:13', 'main.go:19:4']);
    expect((await nav('references', 'main.go switch x| :=')).at).toEqual(['main.go:20:9', 'main.go:22:7', 'main.go:24:7']);
  });

  test('renommages : le projet compile toujours, tests compris', async () => {
    for (const [where, newName, count] of [
      ['main.go m.Tot|al', 'Somme', 4],
      ['m/m.go type Ba|se', 'Socle', 3], // champ incorporé, sa lecture et la déclaration
      ['main.go s.Ai|re()', 'Surface', 4],
      ['m/m.go func ai|de', 'secours', 3],
      ['m/m.go hau|ts []T', 'pile', 3],
      ['main.go switch x| :=', 'valeur', 3],
      ['main.go |é := "é"', 'accent', 2],
      ['main.go ali|as "strings"', 'texte', 2],
      ['m/interne_test.go p.Empi|ler', 'Poser', 2],
    ] as const) {
      const r = await nav('rename', where, { newName });
      expect([where, r.error, r.at.length]).toEqual([where, undefined, count]);
      builds(r.result);
    }
  });

  test('renommages refusés sans rien proposer', async () => {
    for (const [where, newName, reason] of [
      ['main.go fmt.Print|ln', 'Ecrire', 'hors du projet'],
      ['main.go m.Tot|al', 'total', 'ne compilerait plus'],
      ['m/m.go func ai|de', 'Rond', 'ne compilerait plus'],
      ['main.go func ma|in', 'autre', 'réservé'],
      ['main.go |m.Total', 'n', 'paquet'],
      ['main.go m.Tot|al', '1x', 'pas un nom'],
      ['main.go m.Tot|al', 'func', 'pas un nom'],
    ] as const) {
      const r = await nav('rename', where, { newName });
      expect([where, r.at, r.error]).toEqual([where, [], expect.stringContaining(reason)]);
    }
    // Compile dans les deux cas, mais le nom désignerait une autre variable.
    const files = { 'a.go': 'package main\n\nvar dehors = 1\n\nfunc a() int {\n\tdedans := 2\n\t_ = dedans\n\treturn dehors\n}\n' };
    expect((await nav('rename', 'a.go dedans| :=', { files, newName: 'dehors' })).error).toContain('changerait de sens');
    expect((await nav('rename', 'a.go var dehors|', { files, newName: 'dedans' })).error).toContain('changerait de sens');
  });

  test('avertissements : fichiers d’une autre plateforme, interface perdue en silence', async () => {
    expect((await nav('rename', 'm/m.go func ai|de', { newName: 'secours' })).warnings).toEqual([expect.stringContaining(ELSEWHERE)]);
    const files = { 'a.go': 'package main\n\nimport "fmt"\n\ntype A int\n\nfunc (A) String() string { return "" }\n\nfunc a() { fmt.Println(A(1)) }\n' };
    expect((await nav('rename', 'a.go Str|ing()', { files, newName: 'Texte' })).warnings).toEqual([expect.stringContaining('fmt.Stringer')]);
    const broken = { 'b.go': 'package main\n\nfunc b() { rien() }\n' };
    const r = await nav('rename', 'main.go m.Tot|al', { files: broken, newName: 'Somme' });
    expect([r.at.length, r.warnings]).toEqual([4, [expect.stringContaining('contient des erreurs')]]);
  });

  test('texte non enregistré, fichier inachevé, fichier hors module', async () => {
    const open = { 'm/m.go': `package m\n\n\n${PROJECT['m/m.go'].slice(10)}` };
    expect((await nav('definition', 'main.go m.Tot|al', { open: { ...open, 'main.go': PROJECT['main.go'] } })).at).toEqual(['m/m.go:9:7']);
    const draft = { 'a.go': 'package main\n\nfunc a() {\n\tnom := 1\n\tprintln(nom\n}\n' };
    expect((await nav('definition', 'a.go println(no|m', { files: draft })).at).toEqual(['a.go:4:2']);
    const alone = { 'go.mod': '', 'seul/a.go': 'package main\n\nimport "fmt"\n\nfunc main() { v := 1; fmt.Println(v) }\n' };
    const root = tempDir('triskell-go-seul-');
    writeFileSync(join(root, 'a.go'), alone['seul/a.go']);
    const at = alone['seul/a.go'].indexOf('v :=');
    expect((await analyzer.navigate('references', join(root, 'a.go'), at, new Map([[join(root, 'a.go'), alone['seul/a.go']]]), root)).locations).toHaveLength(2);
    const elsewhere = await nav('definition', `m/${ELSEWHERE} var |_ = aide`, {});
    expect(elsewhere.at).toEqual([`m/${ELSEWHERE}:3:5`]);
  });

  test('survol et plan du fichier', async () => {
    expect((await nav('hover', 'main.go m.Tot|al')).hover).toBe('```go\nconst m.Total untyped int = 3\n```\n\nTotal est public.');
    expect((await nav('hover', 'main.go m.Ba|se')).hover).toContain('type Base struct{ ID int }\n```\n\nBase porte');
    expect((await nav('hover', 'main.go fmt.Print|ln')).hover).toMatch(/func fmt\.Println\(a \.\.\.any\).*\n```\n\nPrintln formats/);
    const { symbols } = await nav('symbols', 'm/m.go |package');
    expect(symbols!.map((s) => s.name)).toEqual(['Base', 'Total', 'Forme', 'Rond', '(Rond).Aire', '(Rond).String', 'aide', 'Pile', '(*Pile[T]).Empiler']);
    expect(symbols![0].children![0]).toMatchObject({ name: 'ID', detail: 'int' });
  });
});

test('gofmt : modifications minimales, erreur de syntaxe, fins de ligne', async () => {
  const apply = (text: string, edits: Awaited<ReturnType<typeof format>>) => {
    const lines = text.split('\n');
    const offset = (p: { line: number; character: number }) => lines.slice(0, p.line).reduce((n, l) => n + l.length + 1, 0) + p.character;
    return [...edits].reverse().reduce((t, e) => t.slice(0, offset(e.range.start)) + e.newText + t.slice(offset(e.range.end)), text);
  };
  const dir = tempDir('triskell-gofmt-');
  for (const [text, count] of [
    ['package a\n\nvar x=1\n\nfunc f() {}\n\nvar y  = 2\n', 2],
    ['package a\nvar x=1', 1],
    ['package a\n\n\n\n', 1],
    ['package a\n', 0],
    ['  package a', 1],
  ] as const) {
    const edits = await format(go, join(dir, 'a.go'), text);
    expect([text, edits.length]).toEqual([text, count]);
    expect(apply(text, edits)).toBe(execFileSync(join(dirname(go), 'gofmt'), { input: text, encoding: 'utf8' }));
  }
  expect(await format(go, join(dir, 'a.go'), 'package a\r\n\r\nvar x = 1\r\n')).toEqual([]);
  await expect(format(go, join(dir, 'a.go'), 'package a\nfunc {')).rejects.toThrow('ligne:2');
});

test('gofmt : trouvé derrière un lien vers go', (ctx) => {
  const bin = tempDir('triskell-lien-');
  try {
    symlinkSync(go, join(bin, exe('go')));
  } catch (e) {
    // Windows réserve ces liens aux administrateurs et au mode développeur.
    if (WINDOWS && (e as NodeJS.ErrnoException).code === 'EPERM') ctx.skip('liens refusés par Windows');
    throw e;
  }
  expect(gofmt(join(bin, exe('go')))).toBe(join(dirname(realpath(go)), exe('gofmt')));
});

test('gofmt : son absence n’arrête pas la vérification', async () => {
  const root = tempDir('triskell-gofmt-');
  const file = join(root, 'main.go');
  const text = 'package main\n\nfunc main() {\n\tpasLa()\n}\n';
  writeFileSync(join(root, 'go.mod'), 'module exemple\n\ngo 1.21\n');
  writeFileSync(file, text);
  // Un script à la place de go : ni voisin, ni lien, ni PATH ne mènent à gofmt.
  const alone = script(join(tempDir('triskell-seul-'), 'go'), `${WINDOWS ? '' : `PATH='${process.env.PATH}' `}exec '${go}' "$@"`);
  const path = process.env.PATH;
  process.env.PATH = '/absent';
  try {
    const found = await checkPackage(alone, root, new Map([[file, text]]));
    expect(found.get(file)!.map((d) => d.message).join()).toContain('pasLa');
  } finally {
    process.env.PATH = path;
  }
});
