/** Fichiers où pytest cherche des tests : « python_files » de sa configuration, ou ses motifs habituels. */

export const PYTEST_FILES = ['test_*.py', '*_test.py'];
/** Dans l'ordre où pytest les essaie ; le premier qui parle de lui est le seul lu. */
export const PYTEST_CONFIGS = ['pytest.toml', '.pytest.toml', 'pytest.ini', '.pytest.ini', 'pyproject.toml', 'tox.ini', 'setup.cfg'];

/** Motifs donnés par ce fichier ; `undefined` s'il ne configure pas pytest. */
export function pytestFiles(name: string, text: string): string[] | undefined {
  text = text.replace(/^\ufeff/, '');
  // Ces fichiers ne servent qu'à pytest : même vides, ils comptent.
  const own = /^\.?pytest\./.test(name);
  if (name.endsWith('.toml')) {
    // Depuis pytest 9, [tool.pytest] accepte les types de TOML ; [tool.pytest.ini_options] reste permis.
    const tables = name === 'pyproject.toml' ? ['tool.pytest.ini_options', 'tool.pytest'] : ['pytest'];
    const values = tomlValues(text);
    // Un [tool.pytest] vide ne compte pas, contrairement à l'ancienne section.
    if (!own && ![...values.keys()].some((k) => k === tables[0] || k.startsWith('tool.pytest.'))) return;
    return tables.map((t) => tomlStrings(values.get(`${t}.python_files`))).find(Boolean) ?? PYTEST_FILES;
  }
  const section = name === 'setup.cfg' ? '[tool:pytest]' : '[pytest]';
  let found = own;
  let inside = false;
  const body: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (line[0] === '[') found = (inside = line.startsWith(section)) || found;
    else if (inside) body.push(line);
  }
  return found ? (iniValue(body) ?? PYTEST_FILES) : undefined;
}

const TOML_KEY = `(?:[\\w-]+|"[^"\\n]*"|'[^'\\n]*')`;
const TOML_PATH = `${TOML_KEY}(?:[ \\t]*\\.[ \\t]*${TOML_KEY})*`;
const TOML_STRING = `"""[^]*?"""|'''[^]*?'''|"(?:\\\\.|[^"\\\\\\n])*"|'[^'\\n]*'`;
/** Valeurs d'un texte TOML, non interprétées, par chemin complet ; les tables y sont aussi, sans valeur. */
function tomlValues(text: string): Map<string, string> {
  const out = new Map<string, string>();
  const path = (raw: string) => raw.match(new RegExp(TOML_KEY, 'g'))!.map((k) => k.replace(/^(["'])(.*)\1$/, '$2')).join('.');
  const statement = new RegExp(`[ \\t]*(?:\\[{1,2}[ \\t]*(${TOML_PATH})[ \\t]*\\]{1,2}|(${TOML_PATH})[ \\t]*=)?`, 'y');
  const token = new RegExp(`${TOML_STRING}|#.*|[^]`, 'y');
  let table = '';
  while (statement.lastIndex < text.length) {
    const [, header, key] = statement.exec(text)!;
    if (header) out.set((table = path(header)), '');
    // Jusqu'à la fin de la ligne, ou de la liste ouverte.
    let value = '';
    let depth = 0;
    token.lastIndex = statement.lastIndex;
    for (let t; (t = token.exec(text)?.[0]) && (t !== '\n' || depth); ) {
      if (t === '[' || t === '{') depth++;
      else if (t === ']' || t === '}') depth--;
      if (t[0] !== '#') value += t;
      if (token.lastIndex >= text.length) break;
    }
    statement.lastIndex = token.lastIndex || text.length;
    if (key) out.set([table, path(key)].filter(Boolean).join('.'), value.trim());
  }
  return out;
}

/** Une liste, ou un texte à découper, comme dans un fichier .ini. */
function tomlStrings(value?: string): string[] | undefined {
  if (!value) return;
  const items = (value.match(new RegExp(TOML_STRING, 'g')) ?? []).map((s) => {
    const marks = /^("""|'''|.)/.exec(s)![0];
    const inner = s.slice(marks.length, -marks.length);
    return marks[0] === "'" ? inner : inner.replace(/\\(["\\])/g, '$1');
  });
  return value[0] === '[' ? items : words(items[0] ?? '');
}

function iniValue(body: string[]): string[] | undefined {
  const start = body.findIndex((l) => /^python_files\s*[=:]/.test(l));
  if (start < 0) return;
  const lines = [body[start].replace(/^python_files\s*[=:]/, '')];
  // La valeur continue sur les lignes en retrait.
  for (const l of body.slice(start + 1)) {
    if (/^\S/.test(l) && !/^[#;]/.test(l)) break;
    lines.push(l);
  }
  return words(lines.filter((l) => !/^\s*[#;]/.test(l)).map((l) => l.replace(/\s[#;].*/, '')).join(' '));
}

const words = (text: string) => (text.match(/"[^"]*"|'[^']*'|[^\s"']+/g) ?? []).map((w) => w.replace(/^(["'])(.*)\1$/, '$2'));

/** Comme pytest : un motif sans « / » porte sur le nom, les autres sur la fin du chemin, où « * » traverse les dossiers. */
export function isPytestFile(path: string, patterns: string[] = PYTEST_FILES): boolean {
  if (!path.endsWith('.py')) return false;
  const windows = /^(?:[A-Z]:|\/\/)/.test(path);
  const name = path.slice(path.lastIndexOf('/') + 1);
  return patterns.some((p) => {
    if (windows) p = p.replaceAll('\\', '/');
    const whole = p.includes('/');
    const absolute = p.startsWith('/') || /^[A-Za-z]:\//.test(p);
    return fnmatch(whole && !absolute ? `*/${p}` : p, windows).test(whole ? path : name);
  });
}

function fnmatch(pattern: string, anyCase: boolean): RegExp {
  const source = pattern.replace(/\[(!?)(\]?[^\]]*)\]|[^]/g, (c, not?: string, set?: string) =>
    set ? `[${not ? '^' : ''}${set.replace(/[\\\]^[]/g, '\\$&')}]` : c === '*' ? '.*' : c === '?' ? '.' : c.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&'));
  try {
    return new RegExp(`^${source}$`, anyCase ? 'is' : 's');
  } catch {
    // Intervalle à l'envers, comme « [z-a] » : ne correspond à rien.
    return /(?!)/;
  }
}
