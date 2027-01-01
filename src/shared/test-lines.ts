/** Tests repérés dans un texte, pour placer les boutons : immédiat, même si le code ne compile pas encore. */
import { isPytestFile } from './pytest';
import { pythonBlocks } from './python';
import type { Language } from './types';

export interface TestLine {
  line: number;
  /** Nom attendu par le lanceur ; vide pour le fichier ou le paquet entier. */
  name: string;
  /** Classe : elle réunit des tests, sans en être un. */
  group?: boolean;
}

/** `pytest` : motifs de la configuration du projet, pour Python. */
export const isTestFile = (language: Language, path: string, pytest?: string[]): boolean =>
  language === 'python' ? isPytestFile(path, pytest) : path.endsWith(language === 'go' ? '_test.go' : '.t');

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
  /** Classes où pytest cherche des tests. */
  const kept = new Set(['']);
  for (const { line, kind, name, rest, classes } of pythonBlocks(lines)) {
    if (!classes || !kept.has(classes.join('::'))) continue;
    const path = [...classes, name].join('::');
    if (kind === 'class' ? !name.startsWith('Test') && !/TestCase\b/.test(rest) : !name.startsWith('test')) continue;
    if (kind === 'class') kept.add(path);
    out.push({ line: line + 1, name: path, ...(kind === 'class' && { group: true }) });
  }
  return out;
}
