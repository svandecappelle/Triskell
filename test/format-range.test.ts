import { execFileSync } from 'node:child_process';
import { describe, expect, test } from 'vitest';
import { applyEdits, formatLines } from '../src/shared/format-range';
import { diffLines, lineEdits } from '../src/shared/line-diff';

const gofmt = (text: string) => execFileSync('gofmt', [], { input: text, encoding: 'utf8' });
const bare = (text: string) => [...text.replace(/\s+/g, '')].sort().join('');
/** Met en forme les lignes `first` à `last`, comptées à partir de 1, comme dans l'éditeur. */
function partly(text: string, first: number, last = first, formatted = gofmt(text)): string {
  const before = text.split('\n');
  return applyEdits(before, formatLines(before, formatted.split('\n'), first - 1, last - 1)).join('\n');
}

describe('mise en forme de la sélection', () => {
  test('un fichier entier à réindenter ne change que sur les lignes choisies', () => {
    const text = 'package p\n\nfunc a() {\n  x:=1\n  _ = x\n}\n\nfunc b() {\n  y:=2\n  _ = y\n}\n';
    expect(partly(text, 9)).toBe(text.replace('  y:=2', '\ty := 2'));
    expect(partly(text, 3, 6)).toBe('package p\n\nfunc a() {\n\tx := 1\n\t_ = x\n}\n\nfunc b() {\n  y:=2\n  _ = y\n}\n');
    expect(partly(text, 1, 12)).toBe(gofmt(text));
    expect(partly(text, 3)).toBe(text);
  });

  test('une ligne coupée en plusieurs, ou des lignes vides en trop', () => {
    const text = 'package p\n\nfunc a() {\n  x:=1; _ = x\n\n\n\n  y:=2; _ = y\n}\n';
    expect(partly(text, 4)).toBe('package p\n\nfunc a() {\n\tx := 1\n\t_ = x\n\n\n\n  y:=2; _ = y\n}\n');
    // Les lignes vides en trop juste au-dessus partent avec elle.
    expect(partly(text, 8)).toBe('package p\n\nfunc a() {\n  x:=1; _ = x\n\n\ty := 2\n\t_ = y\n}\n');
  });

  test('un import déplacé n’est ni perdu ni doublé', () => {
    const text = 'package p\n\nimport (\n  "os"\n  "fmt"\n  "io"\n  "errors"\n)\n\nvar  a = 1\n';
    for (let line = 1; line <= 10; line++) expect(bare(partly(text, line)), `ligne ${line}`).toBe(bare(text));
    expect(partly(text, 7)).toContain('\t"errors"\n\t"fmt"\n\t"io"\n\t"os"\n)\n\nvar  a = 1\n');
    expect(partly(text, 10)).toBe(text.replace('var  a', 'var a'));
  });

  test('toute sélection donne du Go que gofmt ramène au même résultat', () => {
    const text = 'package p\nimport ("os";"fmt")\n\n\n\nvar (\n  a=1\n  long  =  0XFF // un\n  b=2;c=3 //deux\n)\nfunc  f( x int ,y int)int{\n  if x>y {return x}\n\n\n  s:=`brut\n   garde  `\n  fmt.Println(s,os.Args)\n  return y }\ntype T struct{\n  A int\n  Plus string}';
    const lines = text.split('\n').length;
    const whole = gofmt(text);
    const results = new Map<string, string>();
    for (let first = 1; first <= lines; first++) for (let last = first; last <= lines; last++) results.set(partly(text, first, last, whole), `${first}-${last}`);
    for (const [result, chosen] of results) expect(gofmt(result), chosen).toBe(whole);
    expect(partly(text, 1, lines, whole)).toBe(whole);
  });

  test('modifications d’un serveur : même position, fin de texte, retours de Windows', () => {
    const at = (line: number, character: number) => ({ line, character });
    const edit = (start: ReturnType<typeof at>, end: ReturnType<typeof at>, newText: string) => ({ range: { start, end }, newText });
    expect(applyEdits(['ab', 'c'], [edit(at(1, 1), at(2, 0), '!'), edit(at(0, 1), at(0, 1), '1'), edit(at(0, 1), at(0, 1), '2')])).toEqual(['a12b', 'c!']);
    expect(applyEdits(['a', 'b'], [edit(at(0, 1), at(1, 0), '\r\n\r\n')])).toEqual(['a', '', 'b']);
    // Toutes les façons de changer un petit texte.
    const texts = ['', 'a', 'b', 'a\n', 'a\nb', 'b\na', '\na', 'a\nb\n', 'a\n\nb', 'c\na\nb'].map((t) => t.split('\n'));
    for (const from of texts) for (const to of texts) expect(applyEdits(from, lineEdits(from, to, diffLines(from, to))), `${from} → ${to}`).toEqual(to);
  });
});
