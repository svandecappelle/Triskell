/** Déclarations d'un fichier, lues dans son texte : sans serveur de langage, et même si le code ne compile pas. */
import { pythonBlocks } from './python';
import type { Language } from './types';

export type SymbolKind = 'function' | 'method' | 'class' | 'struct' | 'interface' | 'variable' | 'constant' | 'module' | 'property';
export interface CodeSymbol {
  name: string;
  kind: SymbolKind;
  line: number;
  column: number;
  /** Type, classe ou paquet Perl qui le contient. */
  container?: string;
}

export function symbolsIn(language: Language, text: string): CodeSymbol[] {
  const out: CodeSymbol[] = [];
  const lines = text.split(/\r?\n/);
  const add = (line: number, name: string, kind: SymbolKind, container?: string, from = 0) =>
    out.push({ name, kind, line: line + 1, column: lines[line].indexOf(name, from) + 1, ...(container && { container }) });
  ({ go, python, perl })[language](lines, add);
  return out;
}

type Add = (line: number, name: string, kind: SymbolKind, container?: string, from?: number) => void;
const NAME = '[\\p{L}_][\\p{L}\\p{N}_]*';
const GO_FUNC = new RegExp(`^func\\s+(?:\\(\\s*(?:${NAME}\\s+)?\\*?\\s*(${NAME})[^)]*\\)\\s*)?(${NAME})`, 'u');
const GO_TYPE = new RegExp(`^(?:type\\s+|\\t)(${NAME})(?:\\[[^\\]]*\\S\\s+[^\\]]*\\])?\\s+(?:=\\s*)?(struct|interface)?`, 'u');
const GO_VALUES = new RegExp(`^(?:(?:var|const)\\s+|\\t)(${NAME}(?:\\s*,\\s*${NAME})*)\\s*(?:,\\s*)?(?=\\s|$)`, 'u');
const PYTHON_VALUE = new RegExp(`^(${NAME})\\s*(?::[^=]+)?=(?!=)`, 'u');

/** Code mis en forme par gofmt : les déclarations sont en début de ligne, ou après une tabulation dans un groupe. */
function go(lines: string[], add: Add): void {
  let group = '';
  let comment = false;
  lines.forEach((l, i) => {
    if (comment || /^\s*\/\*/.test(l)) return void (comment = !l.includes('*/'));
    if (group && l.startsWith(')')) return void (group = '');
    const opened = /^(type|var|const)\s*\(\s*(?:\/\/.*)?$/.exec(l);
    if (opened) return void (group = opened[1]);
    const func = GO_FUNC.exec(l);
    if (func) return func[2] === '_' ? undefined : add(i, func[2], func[1] ? 'method' : 'function', func[1], func[0].length - func[2].length);
    const word = l.startsWith('\t') ? group : /^(type|var|const)\s/.exec(l)?.[1];
    if (word === 'type') {
      const m = GO_TYPE.exec(l);
      if (m) add(i, m[1], m[2] === 'interface' ? 'interface' : m[2] ? 'struct' : 'class', undefined, l.startsWith('\t') ? 0 : 5);
    } else if (word) {
      let from = l.startsWith('\t') ? 0 : word.length;
      for (const name of GO_VALUES.exec(l)?.[1].split(/\s*,\s*/) ?? []) {
        if (name !== '_') add(i, name, word === 'const' ? 'constant' : 'variable', undefined, from);
        from = l.indexOf(name, from) + name.length;
      }
    }
  });
}

function python(lines: string[], add: Add): void {
  const seen = new Set<string>();
  const blocks = pythonBlocks(lines, (text, line) => {
    const value = PYTHON_VALUE.exec(text)?.[1];
    if (value && !seen.has(value)) add(line, value, /^[A-Z][A-Z0-9_]*$/.test(value) ? 'constant' : 'variable');
    if (value) seen.add(value);
  });
  // L'intérieur d'une fonction n'est pas listé.
  for (const { line, indent, kind, name, classes } of blocks) {
    if (classes) add(line, name, kind === 'class' ? 'class' : classes.length ? 'method' : 'function', classes.join('.'), indent + kind.length);
  }
}

function perl(lines: string[], add: Add): void {
  let container = '';
  let pod = false;
  let constants = false;
  for (const [i, l] of lines.entries()) {
    if (/^__(END|DATA)__/.test(l)) return;
    if (pod || /^=[a-zA-Z]/.test(l)) {
      pod = !/^=cut\b/.test(l);
      continue;
    }
    if (constants) {
      for (const m of l.matchAll(/(?:^|[,{])\s*(\w+)\s*=>/g)) add(i, m[1], 'constant', container);
      constants = !/^\s*\}\s*;/.test(l);
      continue;
    }
    let m;
    if ((m = /^\s*package\s+([\w:]+)/.exec(l))) {
      container = m[1];
      add(i, container, 'module');
    }
    // Sur une même ligne : package X; sub y { … }
    if ((m = /(?:^|[;{])\s*sub\s+([\w:']+)/.exec(l))) {
      const at = m[1].lastIndexOf('::');
      add(i, at < 0 ? m[1] : m[1].slice(at + 2), 'function', at < 0 ? container : m[1].slice(0, at), m.index);
    } else if ((m = /^\s*use\s+constant\s+(\w+)/.exec(l))) add(i, m[1], 'constant', container, m[0].length - m[1].length);
    else if ((m = /^\s*use\s+constant\s*\{(.*)/.exec(l))) {
      for (const c of m[1].matchAll(/(?:^|,)\s*(\w+)\s*=>/g)) add(i, c[1], 'constant', container);
      constants = !m[1].includes('}');
    } else if ((m = /^our\s+([$@%]\w+)/.exec(l))) add(i, m[1], 'variable', container);
    else if ((m = /^\s*has\s+['"]?\+?(\w+)['"]?\s*(?:=>|,)/.exec(l))) add(i, m[1], 'property', container);
  }
}
