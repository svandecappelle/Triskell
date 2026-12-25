/** Tests repérés dans un texte, pour placer les boutons : immédiat, même si le code ne compile pas encore. */
import type { Language } from './types';

export interface TestLine {
  line: number;
  /** Nom attendu par le lanceur ; vide pour le fichier ou le paquet entier. */
  name: string;
}

export const isTestFile = (language: Language, path: string): boolean =>
  ({ go: /_test\.go$/, python: /(^|\/)(test_[^/]*|[^/]*_test)\.py$/, perl: /\.t$/ })[language].test(path);

export function testLines(language: Language, text: string): TestLine[] {
  const lines = text.split(/\r?\n/);
  if (language === 'perl') return [{ line: 1, name: '' }];
  const out = language === 'go' ? goTests(lines) : pythonTests(lines);
  if (!out.length) return [];
  const top = language === 'go' ? lines.findIndex((l) => /^package\s/.test(l)) + 1 : 1;
  return [{ line: top || 1, name: '' }, ...out];
}

function goTests(lines: string[]): TestLine[] {
  return lines.flatMap((l, i) => {
    const name = /^func ((?:Test|Example|Fuzz)(?!\p{Ll})[\p{L}\p{N}_]*)\s*\(/u.exec(l)?.[1];
    return name && name !== 'TestMain' ? [{ line: i + 1, name }] : [];
  });
}

function pythonTests(lines: string[]): TestLine[] {
  const out: TestLine[] = [];
  /** Blocs ouverts autour de la ligne ; `name` manque pour ceux où pytest ne cherche rien. */
  const blocks: { indent: number; name?: string }[] = [];
  let quote = '';
  lines.forEach((text, i) => {
    const inside = quote;
    // Un exemple de code dans une chaîne n'est pas un test.
    for (const [mark] of text.replace(quote ? /^$/ : /^\s*#.*/, '').matchAll(/"""|'''/g)) quote = !quote ? mark : quote === mark ? '' : quote;
    const m = !inside && /^(\s*)(class|(?:async\s+)?def)\s+(\w+)(.*)/.exec(text);
    if (!m) return;
    const [, space, kind, name, rest] = m;
    while (blocks.length && blocks.at(-1)!.indent >= space.length) blocks.pop();
    const parents = blocks.map((b) => b.name);
    const path = [...parents, name].join('::');
    const wanted = !parents.includes(undefined) && (kind === 'class' ? name.startsWith('Test') || /TestCase\b/.test(rest) : name.startsWith('test'));
    if (wanted) out.push({ line: i + 1, name: path });
    blocks.push({ indent: space.length, name: wanted && kind === 'class' ? name : undefined });
  });
  return out;
}
