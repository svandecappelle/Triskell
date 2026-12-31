import { mkdirSync, writeFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { editorConfig } from '../src/main/files';
import { join } from '../src/main/paths';
import { globMatcher, parseEditorConfig, styleFrom } from '../src/shared/editorconfig';
import { tempDir } from './fixture';

const style = (text: string, path = 'a.py') => styleFrom([{ config: parseEditorConfig(text), path }]);

test('.editorconfig : motifs', () => {
  const cases: [glob: string, yes: string[], no: string[]][] = [
    ['*', ['a.py', 'x/y/.env'], []],
    ['*.py', ['a.py', 'x/y/a.py'], ['a.pyc', 'apy']],
    ['*.{pl,pm,t}', ['a.pl', 'lib/A.pm', 't/a.t'], ['a.plx', 'a.p']],
    ['{Makefile,*.{mk,make}}', ['Makefile', 'x/a.mk', 'a.make'], ['Makefile.old']],
    ['/a.py', ['a.py'], ['x/a.py']],
    ['lib/*.pm', ['lib/A.pm'], ['lib/x/A.pm', 'x/lib/A.pm']],
    ['lib/**.pm', ['lib/A.pm', 'lib/x/A.pm'], ['A.pm']],
    ['a/**/b.py', ['a/b.py', 'a/x/y/b.py'], ['ab.py', 'a/xb.py']],
    ['?.py', ['a.py'], ['ab.py', '.py']],
    ['[ab].py', ['a.py'], ['c.py']],
    ['[!ab].py', ['c.py'], ['a.py']],
    ['[a-c].py', ['b.py'], ['d.py']],
    ['v{1..3}.py', ['v1.py', 'v3.py'], ['v0.py', 'v4.py', 'v01.py', 'v.py']],
    ['{x{1..2},y}.py', ['x2.py', 'y.py'], ['x3.py']],
    ['{seul}.py', ['{seul}.py'], ['seul.py']],
    ['a\\*.py', ['a*.py'], ['ab.py']],
    ['a+(b).py', ['a+(b).py'], ['aab.py']],
    ['a{b.py', ['a{b.py'], ['ab.py']],
    ['[z-a].py', [], ['z.py', 'b.py']],
  ];
  for (const [glob, yes, no] of cases) {
    const matches = globMatcher(glob);
    expect([glob, ...yes.filter((p) => !matches(p)), ...no.filter(matches)]).toEqual([glob]);
  }
});

test('.editorconfig : indentation et fins de ligne', () => {
  expect(style('[*]\nindent_style = space\nindent_size = 2\nend_of_line = lf\n')).toEqual({ tabs: false, indentSize: 2, tabSize: 2, eol: 'lf' });
  expect(style('[*]\nIndent_Style=TAB\ntab_width=8\n')).toEqual({ tabs: true, indentSize: 8, tabSize: 8 });
  expect(style('[*]\nindent_style=tab\nindent_size=tab\n')).toEqual({ tabs: true });
  expect(style('[*]\nindent_style=tab\nindent_size=4\ntab_width=8\n')).toEqual({ tabs: true, indentSize: 4, tabSize: 8 });
  // Valeurs inconnues, commentaires, texte d'un autre système.
  expect(style('\ufeff; non\r\n[*]\r\n# non\r\nindent_size = 3 ; trois\r\nend_of_line = cr\r\nindent_style = peut-être\r\ncharset = latin1\r\n')).toEqual({ indentSize: 3, tabSize: 3 });
  expect(style('[*]\nindent_size = 0\ntab_width = 1000\n')).toEqual({});
  // La dernière partie qui convient l'emporte, clé par clé ; « unset » efface.
  const text = '[*]\nindent_style = space\nindent_size = 4\nend_of_line = lf\n[*.pl]\nindent_size = 2\n[*.bat]\nend_of_line = crlf\nindent_size = unset\n';
  expect(style(text, 'a.pl')).toEqual({ tabs: false, indentSize: 2, tabSize: 2, eol: 'lf' });
  expect(style(text, 'x/a.bat')).toEqual({ tabs: false, eol: 'crlf' });
});

test('.editorconfig : du plus proche au plus éloigné, jusqu’à « root »', async () => {
  const top = tempDir('triskell-style-');
  const write = (name: string, text: string) => writeFileSync(join(top, name), text);
  mkdirSync(join(top, 'projet/lib/x'), { recursive: true });
  write('.editorconfig', 'root = true\n[*]\nend_of_line = crlf\ntab_width = 8\n');
  write('projet/.editorconfig', '[*]\nindent_style = space\nindent_size = 4\n[lib/**]\nindent_size = 2\n');
  expect(await editorConfig(join(top, 'projet/a.pl'))).toEqual({ tabs: false, indentSize: 4, tabSize: 8, eol: 'crlf' });
  expect(await editorConfig(join(top, 'projet/lib/x/A.pm'))).toMatchObject({ indentSize: 2, eol: 'crlf' });
  write('projet/lib/.editorconfig', 'root = true\n[*.pm]\nindent_style = tab\n');
  expect(await editorConfig(join(top, 'projet/lib/x/A.pm'))).toEqual({ tabs: true });
  expect(await editorConfig(join(top, 'projet/lib/x/a.t'))).toEqual({});
});
