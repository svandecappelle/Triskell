import { expect, test } from 'vitest';
// @ts-expect-error script de construction sans types
import { loadSeti } from '../scripts/seti.mjs';
import { fileIcon } from '../src/shared/file-icons';
import { BUILTIN, customFrom, hardToRead, luminance, resolveTheme } from '../src/shared/themes';

test.for(Object.entries(BUILTIN))('thème %s : textes lisibles', ([, theme]) => {
  expect(hardToRead(theme).map((l) => `${l.key}/${l.on} ${l.ratio.toFixed(2)} < ${l.min}`)).toEqual([]);
  expect(theme.base).toBe(luminance(theme.colors.bg) > 0.35 ? 'light' : 'dark');
});

test('couleur peu lisible : nommée, avec le fond en cause', () => {
  const { nord } = BUILTIN;
  const on = (colors: object, syntax = {}) => hardToRead({ ...nord, colors: { ...nord.colors, ...colors }, syntax: { ...nord.syntax, ...syntax } }).map((l) => `${l.key}/${l.on}`);
  expect(on({ muted: nord.colors.bg })).toEqual(['muted/bg', 'muted/side', 'muted/panel']);
  expect(on({}, { comment: nord.colors.bg })).toEqual(['comment/bg']);
});

test('thème écrit dans les réglages : toutes ses couleurs, ou ses seules différences s’il en prolonge un autre', () => {
  const { colors, syntax } = BUILTIN.nord;
  const red = { ...colors, accent: '#ff0000' };
  expect(customFrom('neuf', 'Neuf', red, syntax)).toEqual({ label: 'Neuf', colors: red, syntax });
  const custom = { enfant: { extends: 'nord', colors: { bg: colors.bg } }, nord: { colors: { text: '#ffffff' } } };
  // « bg » était écrit : il le reste, même égal à celui du parent.
  expect(customFrom('enfant', 'Enfant', { ...red, text: '#ffffff' }, syntax, custom)).toEqual({ label: 'Enfant', extends: 'nord', colors: { bg: colors.bg, accent: '#ff0000' }, syntax: {} });
  // Thème intégré retouché : il garde son nom et continue de suivre l'original.
  const retouche = customFrom('nord', 'Nord', red, syntax, custom);
  expect(retouche).toEqual({ label: 'Nord', colors: { text: colors.text, accent: '#ff0000' }, syntax: {} });
  expect(resolveTheme('nord', { nord: retouche }).theme.colors).toEqual(red);
});

test('thèmes personnalisés : héritage, retouche d’un thème intégré, valeurs fautives', () => {
  const custom = {
    equipe: { label: 'Équipe', extends: 'nord', colors: { accent: '#f80' } },
    fille: { extends: 'equipe', syntax: { keyword: '#123456' } },
    nord: { colors: { bg: '#ffffff' } },
    boucle: { extends: 'boucle2' }, boucle2: { extends: 'boucle' },
    faux: { colors: { accent: 'rouge', inconnu: '#fff' } as any },
  };
  const fille = resolveTheme('fille', custom);
  expect(fille.problems).toEqual([]);
  expect(fille.theme.colors).toEqual({ ...BUILTIN.nord.colors, bg: '#ffffff', accent: '#ff8800' });
  expect(fille.theme.base).toBe('light');
  expect(fille.theme.syntax.keyword).toBe('#123456');
  expect(resolveTheme('boucle', custom).problems).toHaveLength(1);
  expect(resolveTheme('absent', custom)).toEqual({ theme: BUILTIN.dark, problems: ['Thème inconnu : « absent »'] });
  const faux = resolveTheme('faux', custom);
  expect(faux.problems).toHaveLength(2);
  expect(faux.theme.colors).toEqual(BUILTIN.dark.colors);
});

test('icônes seti : nom exact, préfixe, extension la plus longue', () => {
  const { map, css } = loadSeti();
  const of = (n: string) => Object.values(fileIcon(map, n)).join(' ');
  expect(Object.fromEntries(['main.go', 'main_test.go', 'go.mod', 'app.py', 'test_app.py', 'mix.py', 'main.pl', 'Calc.pm', 'calc.t', 'Makefile.PL', 'Makefile', 'Dockerfile.dev', 'README.md', 'notes.md', 'a.test.ts', 'IMAGE.PNG', 'build', 'constructor', '.gitignore', 'a.tar.gz', 'sansrien'].map((n) => [n, of(n)]))).toEqual({
    'main.go': 'go2 blue', 'main_test.go': 'go2 orange', 'go.mod': 'go2 pink', 'app.py': 'python blue', 'test_app.py': 'python orange', 'mix.py': 'python blue',
    'main.pl': 'perl blue', 'Calc.pm': 'perl purple', 'calc.t': 'perl orange', 'Makefile.PL': 'perl yellow', Makefile: 'makefile orange', 'Dockerfile.dev': 'docker blue',
    'README.md': 'info blue', 'notes.md': 'markdown blue', 'a.test.ts': 'typescript orange', 'IMAGE.PNG': 'image purple', build: 'default white', constructor: 'default white',
    '.gitignore': 'git grey', 'a.tar.gz': 'zip grey-light', sansrien: 'default white',
  });
  const colors = new Set(['blue', 'green', 'orange', 'pink', 'purple', 'red', 'yellow', 'white', 'grey', 'grey-light']);
  for (const value of Object.values(map).flatMap((m: any) => Object.values(m) as string[])) {
    expect(colors).toContain(value.split(' ')[1]);
    expect(css).toContain(`.seti-${value.split(' ')[0]}{`);
  }
});
