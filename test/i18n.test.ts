import { spawn, spawnSync } from 'node:child_process';
import { globSync, readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { parseAst } from 'vitest/node';
import { EN } from '../src/shared/en';
import { keyOf, locale, localeOf, tr, translate } from '../src/shared/i18n';

const FRENCH = /[À-ÿœŒ«»’]/;
/** Identifiants d'onglets, touches, et nom d'une langue dans cette langue. */
const KEPT = new Set(['aperçu:{0}', 'réponse:{0}', 'ctrl+à', 'ctrl+é', 'Français']);
const slash = (p: string) => p.replaceAll('\\', '/');

interface Found {
  at: string;
  text: string;
  values: number;
}
/** Textes du code : ceux passés à `tr`, et les autres. */
function texts(): { translated: Found[]; plain: Found[] } {
  const translated: Found[] = [], plain: Found[] = [];
  for (const file of globSync('src/**/*.ts').map(slash).filter((f) => !f.endsWith('shared/en.ts') && !f.endsWith('.d.ts'))) {
    const code = readFileSync(file, 'utf8');
    const visit = (node: any, tagged = false): void => {
      if (Array.isArray(node)) return node.forEach((n) => visit(n));
      if (!node || typeof node.type !== 'string') return;
      const add = (list: Found[], text: string, values = 0) => list.push({ at: `${file}:${code.slice(0, node.start).split('\n').length}`, text, values });
      if (node.type === 'TemplateLiteral') add(tagged ? translated : plain, keyOf(node.quasis.map((q: any) => q.value.cooked)), node.expressions.length);
      if (node.type === 'Literal' && typeof node.value === 'string') add(plain, node.value);
      const isTr = node.type === 'TaggedTemplateExpression' && node.tag.name === 'tr';
      for (const [key, child] of Object.entries(node)) if (key !== 'parent') key === 'quasi' ? visit(child, isTr) : visit(child);
    };
    visit(parseAst(code, { lang: 'ts' }, file));
  }
  return { translated, plain };
}
const SLOT = /\{(\d+)(?:\|[^|{}]*\|[^|{}]*)?\}/g;

describe('langue de l’interface', () => {
  const { translated, plain } = texts();

  test('chaque texte est traduit, et aucune traduction ne traîne', () => {
    const used = new Set(translated.map((t) => t.text));
    expect(used.size).toBeGreaterThan(1000);
    expect(translated.filter((t) => !Object.hasOwn(EN, t.text)).map((t) => `${t.at} ${t.text}`)).toEqual([]);
    expect(Object.keys(EN).filter((key) => !used.has(key))).toEqual([]);
  });

  test('aucun texte français hors de `tr`', () => {
    expect(plain.filter((t) => FRENCH.test(t.text) && !KEPT.has(t.text)).map((t) => `${t.at} ${t.text}`)).toEqual([]);
  });

  test('les traductions emploient les valeurs du texte, et n’ont plus de français', () => {
    const values = new Map(translated.map((t) => [t.text, t.values]));
    for (const [key, english] of Object.entries(EN)) {
      const slots = [...english.matchAll(SLOT)].map((m) => Number(m[1]));
      // Au-delà des valeurs du texte, « {0} » serait écrit tel quel ou vaudrait « undefined ».
      expect(slots.every((i) => i < values.get(key)!), `${key} → ${english}`).toBe(true);
      // Une valeur peut disparaître quand elle ne servait qu'à accorder le français.
      if (values.get(key)) expect(slots.length, `${key} → ${english}`).toBeGreaterThan(0);
      expect(english, key).not.toMatch(/[À-ÿ«»]| [:;?!](?:\s|$)/);
      for (const name of key.match(/\{[A-Z]\w+\}/g) ?? []) expect(english, key).toContain(name);
    }
  });

  test('valeurs et accords', () => {
    const say = (to: 'fr' | 'en', strings: TemplateStringsArray, ...values: unknown[]) => translate(to, strings, values);
    const commit = (to: 'fr' | 'en', n: number) => translate(to, ['Valider ', ' fichier(s)'], [n]);
    expect([commit('fr', 2), commit('en', 1), commit('en', 2), commit('en', 0)]).toEqual(['Valider 2 fichier(s)', 'Commit 1 file', 'Commit 2 files', 'Commit 0 files']);
    // Une valeur qui ressemble à un emplacement reste telle quelle.
    expect(say('en', ['Fichier introuvable : ', ''] as unknown as TemplateStringsArray, '{0} $1 $&')).toBe('File not found: {0} $1 $&');
    expect(translate('en', ['jamais traduit ', ''], ['x'])).toBe('jamais traduit x');
  });

  test('langue du système, et français sans indication', () => {
    expect(['fr', 'fr-FR', 'fr_CA.UTF-8', 'FR'].map(localeOf)).toEqual(['fr', 'fr', 'fr', 'fr']);
    expect(['en-US', 'de_DE.UTF-8', 'C', '', 'frr', 'fy-NL'].map(localeOf)).toEqual(Array(6).fill('en'));
    expect([locale(), tr`Fichier`]).toEqual(['fr', 'Fichier']);
  });
});

describe('programme d’aide de Go', () => {
  const sources = globSync('resources/go/*.go').map(slash);
  const strings = (f: string) => [...readFileSync(f, 'utf8').replace(/^\s*\/\/.*$|\s\/\/ .*$/gm, (c) => (/"/.test(c) ? c : '')).matchAll(/"((?:[^"\\\n]|\\.)*)"/g)].map((m) => m[1]);
  const catalog = new Map([...readFileSync('resources/go/messages.go', 'utf8').matchAll(/^\t"(.*)":\s+"(.*)",$/gm)].map((m) => [m[1], m[2]]));

  test('chaque message est traduit, avec les mêmes valeurs', () => {
    const used = new Set(sources.filter((f) => !f.endsWith('messages.go')).flatMap(strings));
    expect(catalog.size).toBeGreaterThan(20);
    expect([...catalog.keys()].filter((k) => !used.has(k))).toEqual([]);
    expect([...used].filter((t) => FRENCH.test(t) && !catalog.has(t))).toEqual([]);
    for (const [french, english] of catalog) expect(english.match(/%\w/g), french).toEqual(french.match(/%\w/g));
  });
});

describe('programmes lancés par Triskell : sa langue leur est transmise', () => {
  test.each([['en', 'Unknown method: rien'], ['fr', 'Méthode inconnue : rien'], ['', 'Méthode inconnue : rien']])('agent, « %s »', async (lang, message) => {
    const agent = spawn(process.execPath, ['dist/agent.js'], { env: { ...process.env, TRISKELL_LANG: lang, TRISKELL_NO_SHELL_ENV: '1' }, stdio: ['pipe', 'pipe', 'inherit'] });
    try {
      let out = '';
      agent.stdin.write(`${JSON.stringify({ id: 1, method: 'rien', args: [] })}\n`);
      for await (const part of agent.stdout.setEncoding('utf8')) if ((out += part).includes('"id":1')) break;
      expect(out).toContain(JSON.stringify({ id: 1, error: message }));
    } finally {
      agent.kill();
    }
  });

  test('vérification de Perl', () => {
    const run = (lang: string) => spawnSync('perl', ['-Iresources/perl', '-MTriskellLib', '-c', '-'], { env: { ...process.env, TRISKELL_LANG: lang }, input: 'pas_la(1);\n', encoding: 'utf8' }).stderr;
    expect(run('en')).toContain('=PerlWarning=Function not found: pas_la at - line 1.');
    expect(run('fr')).toContain('=PerlWarning=Fonction introuvable : pas_la at - line 1.');
  });
});
