import { expect, test } from 'vitest';
// @ts-expect-error script de construction sans types
import { loadSeti } from '../scripts/seti.mjs';
import { fileIcon } from '../src/shared/file-icons';
import { BUILTIN, luminance, resolveTheme } from '../src/shared/themes';

const contrast = (a: string, b: string) => {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};

test.for(Object.entries(BUILTIN))('thème %s : textes lisibles', ([, { base, colors: c, syntax }]) => {
  const low: string[] = [];
  const check = (what: string, a: string, b: string, min: number) => {
    const r = contrast(a, b);
    if (!(r >= min)) low.push(`${what} ${r.toFixed(2)} < ${min}`);
  };
  for (const on of ['bg', 'side', 'panel', 'selection', 'hover'] as const) check(`text/${on}`, c.text, c[on], 4.5);
  for (const on of ['bg', 'side', 'panel'] as const) {
    check(`muted/${on}`, c.muted, c[on], 4.5);
    for (const k of ['accent', 'error', 'warning', 'ok'] as const) check(`${k}/${on}`, c[k], c[on], 4);
  }
  check('accentText', c.accentText, c.accent, 4.5);
  for (const [k, v] of Object.entries(syntax)) check(`syntax.${k}`, v, c.bg, 4);
  expect(low).toEqual([]);
  expect(base).toBe(luminance(c.bg) > 0.35 ? 'light' : 'dark');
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
