import { accessSync, constants, existsSync, mkdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import type { Language, Settings, ToolStatus } from '../shared/types';
import { exec } from './exec';

export const toolsDir = () =>
  process.env.TRISKELL_TOOLS || join(process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share'), 'triskell', 'tools');

function executable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

export function which(name: string): string | null {
  if (name.includes('/')) return executable(name) ? name : null;
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    if (dir && executable(join(dir, name))) return join(dir, name);
  }
  return null;
}

interface Tool {
  label: string;
  language: Language;
  purpose: string;
  install?: () => Promise<[string, string[]][]>;
}

const goInstall = (pkg: string) => async (): Promise<[string, string[]][]> => [['go', ['install', pkg]]];
const venvPython = () => join(toolsDir(), 'python', 'bin', 'python');
const pipInstall = (pkg: string) => async (): Promise<[string, string[]][]> => [
  ...(existsSync(venvPython()) ? [] : ([['python3', ['-m', 'venv', join(toolsDir(), 'python')]]] as [string, string[]][])),
  [venvPython(), ['-m', 'pip', 'install', '--upgrade', '--disable-pip-version-check', pkg]],
];

const TOOLS: Record<string, Tool> = {
  go: { label: 'Go', language: 'go', purpose: 'Compilation, exécution et tests' },
  gopls: { label: 'gopls', language: 'go', purpose: 'Complétion, navigation et vérification', install: goInstall('golang.org/x/tools/gopls@latest') },
  dlv: { label: 'Delve', language: 'go', purpose: 'Débogage', install: goInstall('github.com/go-delve/delve/cmd/dlv@latest') },
  'golangci-lint': { label: 'golangci-lint', language: 'go', purpose: 'Remarques dans Problèmes, avec la configuration du projet', install: goInstall('github.com/golangci/golangci-lint/v2/cmd/golangci-lint@latest') },
  python: { label: 'Python', language: 'python', purpose: 'Interpréteur du projet' },
  ruff: { label: 'ruff', language: 'python', purpose: 'Style et formatage', install: pipInstall('ruff') },
  debugpy: { label: 'debugpy', language: 'python', purpose: 'Débogage', install: pipInstall('debugpy') },
  perl: { label: 'Perl', language: 'perl', purpose: 'Interpréteur et débogage' },
  prove: { label: 'prove', language: 'perl', purpose: 'Tests' },
  perltidy: { label: 'perltidy', language: 'perl', purpose: 'Formatage (paquet système perltidy)' },
  perlcritic: { label: 'perlcritic', language: 'perl', purpose: 'Style (paquet système libperl-critic-perl)' },
};

export function resolveTool(id: string, settings: Settings, root: string | null): string | null {
  const explicit = settings.tools[id];
  if (explicit) return which(explicit.replace(/^~(?=\/)/, homedir()).replace('${workspace}', root ?? ''));
  if (id === 'python') {
    for (const dir of ['.venv', 'venv']) {
      const p = root && join(root, dir, 'bin', 'python');
      if (p && executable(p)) return p;
    }
    return which('python3') ?? which('python');
  }
  if (id === 'debugpy') return existsSync(join(toolsDir(), 'python', 'bin', 'python')) && hasDebugpy() ? venvPython() : null;
  const own = [join(toolsDir(), 'bin', id), join(toolsDir(), 'python', 'bin', id)].find(executable);
  return own ?? which(id) ?? (executable(join(homedir(), 'go', 'bin', id)) ? join(homedir(), 'go', 'bin', id) : null);
}

const hasDebugpy = () => executable(join(toolsDir(), 'python', 'bin', 'debugpy'));

export function toolStatus(settings: Settings, root: string | null): ToolStatus[] {
  return Object.entries(TOOLS).map(([id, t]) => ({
    id,
    label: t.label,
    language: t.language,
    purpose: t.purpose,
    path: resolveTool(id, settings, root),
    installable: !!t.install,
  }));
}

/** Installe dans le dossier propre à Triskell ; proxys et miroirs (GOPROXY, pip.conf) restent ceux du poste. */
export async function installTool(id: string, log: (text: string) => void): Promise<void> {
  const install = TOOLS[id]?.install;
  if (!install) throw new Error(`${id} doit être installé avec le gestionnaire de paquets du système`);
  mkdirSync(join(toolsDir(), 'bin'), { recursive: true });
  for (const [command, args] of await install()) {
    log(`$ ${command} ${args.join(' ')}\n`);
    const r = await exec(command, args, { cwd: toolsDir(), env: { GOBIN: join(toolsDir(), 'bin') }, onStdout: log, onStderr: log });
    if (r.code !== 0) throw new Error(`Échec de l’installation de ${id} : ${r.stderr.trim().split('\n').pop()}`);
  }
}
