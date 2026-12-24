/** Icônes de fichiers tirées de seti-ui (MIT) : correspondances et dessins d'origine, complétés pour Go, Python et Perl. */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..', 'node_modules', 'seti-ui');
export const setiLicense = join(root, 'LICENSE.md');

const EXTRA = {
  names: {
    'go.mod': 'go2 pink', 'go.sum': 'go2 grey', 'go.work': 'go2 pink', 'go.work.sum': 'go2 grey',
    'requirements.txt': 'python yellow', 'pyproject.toml': 'python yellow', 'setup.cfg': 'python yellow', 'pytest.ini': 'python orange', 'tox.ini': 'python orange', Pipfile: 'python yellow',
    cpanfile: 'perl yellow', 'Makefile.PL': 'perl yellow', 'Build.PL': 'perl yellow', 'dist.ini': 'perl yellow',
    'package-lock.json': 'npm grey', 'package.json': 'npm red', 'mix.exs': 'hex red', 'mix.lock': 'hex red', '.vimrc': 'config grey-light',
  },
  suffixes: {
    '_test.go': 'go2 orange', '_test.py': 'python orange', '.pyi': 'python purple', '.pyw': 'python blue', '.pyx': 'python blue', '.pyc': 'python grey',
    '.pm': 'perl purple', '.t': 'perl orange', '.pod': 'perl grey-light', '.psgi': 'perl blue', '.xs': 'perl red',
    '.ini': 'config grey-light', '.env.local': 'config grey-light', '.lock': 'lock grey', '.log': 'default grey', '.jsonc': 'json yellow', '.jsonl': 'json yellow',
    '.bash': 'shell green', '.bash_profile': 'shell green', '.profile': 'shell green', '.mts': 'typescript blue', '.cts': 'typescript blue',
    '.gz': 'zip grey-light', '.tgz': 'zip grey-light', '.xz': 'zip grey-light', '.bz2': 'zip grey-light', '.zst': 'zip grey-light', '.tar': 'zip grey-light', '.deb': 'zip red', '.rpm': 'zip red',
    '.htm': 'html orange', '.sqlite': 'db pink', '.db': 'db pink', '.proto': 'config blue', '.tmpl': 'html blue',
  },
};

export function loadSeti() {
  const names = {}, suffixes = {}, prefixes = {};
  const mapping = readFileSync(join(root, 'styles/components/icons/mapping.less'), 'utf8');
  for (const [, kind, , key, , image, color] of mapping.matchAll(/^\.icon-(set|partial)\((['"])(.+?)\2, (['"])(.+?)\4, @([\w-]+)\);/gm)) {
    const value = `${image} ${{ ignore: 'grey', 'seti-primary': 'blue' }[color] ?? color}`;
    // « mix » s'appliquerait à mix.py.
    if (kind === 'partial') { if (key !== 'mix') prefixes[key] = value; }
    else if (key.startsWith('.')) suffixes[key.toLowerCase()] = value;
    else names[key] = value;
  }
  Object.assign(names, EXTRA.names);
  Object.assign(suffixes, EXTRA.suffixes);
  const map = { names, suffixes, prefixes };
  const used = new Set(['default', ...Object.values(map).flatMap((m) => Object.values(m).map((v) => v.split(' ')[0]))]);
  const files = new Set(readdirSync(join(root, 'icons')));
  const missing = [...used].filter((i) => !files.has(`${i}.svg`));
  if (missing.length) throw new Error(`Icônes seti absentes : ${missing}`);
  // Le dessin sert de masque : sa couleur vient du thème.
  const css = [...used].sort().map((i) => `.seti-${i}{--seti:url("data:image/svg+xml,${encodeURIComponent(readFileSync(join(root, 'icons', `${i}.svg`), 'utf8').trim())}")}`).join('\n');
  return { map, css };
}
