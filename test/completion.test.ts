import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { beforeAll, describe, expect, test } from 'vitest';
import { byteOffset, Completer } from '../src/go-lsp/complete';
import { tempDir } from './fixture';

const go = join(execFileSync('go', ['env', 'GOROOT'], { encoding: 'utf8' }).trim(), 'bin', 'go');
let completer: Completer;
beforeAll(() => {
  // Garde le cache de compilation de Go, que XDG_CACHE_HOME déplacerait.
  process.env.GOCACHE = execFileSync(go, ['env', 'GOCACHE'], { encoding: 'utf8' }).trim();
  process.env.XDG_CACHE_HOME = tempDir('triskell-cache-');
  completer = new Completer(go, join(__dirname, '..', 'resources', 'go', 'complete.go'));
});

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
  const items = await completer.complete(file, byteOffset(text, { line: before.length - 1, character: before.at(-1)!.length }), new Map([[file, text]]));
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
