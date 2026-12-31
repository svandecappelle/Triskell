import { existsSync, mkdirSync } from 'node:fs';
import type { Language, Settings, ToolStatus } from '../shared/types';
import { exec } from './exec';
import { dataDir, exe, homedir, join, slash, venvBin, WINDOWS } from './paths';
import { executable, which } from './which';
import { tr } from '../shared/i18n';

export const toolsDir = () => slash(process.env.TRISKELL_TOOLS || join(dataDir(), 'tools'));

interface Tool {
  label: string;
  language: Language;
  purpose: string;
  install?: () => Promise<[string, string[]][]>;
}

const goInstall = (pkg: string) => async (): Promise<[string, string[]][]> => [['go', ['install', pkg]]];
const venvPython = () => venvBin(join(toolsDir(), 'python'), 'python');
/** Le nom « python3 » n'existe pas sous Windows ; « py » y est le lanceur installé avec Python. */
const systemPython = () => (WINDOWS ? ['python', 'python3', 'py'] : ['python3', 'python']).map(which).find((p) => !!p) ?? null;
const pipInstall = (pkg: string) => async (): Promise<[string, string[]][]> => [
  ...(existsSync(venvPython()) ? [] : ([[systemPython() ?? 'python3', ['-m', 'venv', join(toolsDir(), 'python')]]] as [string, string[]][])),
  [venvPython(), ['-m', 'pip', 'install', '--upgrade', '--disable-pip-version-check', pkg]],
];

const TOOLS: Record<string, Tool> = {
  go: { label: 'Go', language: 'go', purpose: tr`Compilation, exécution et tests` },
  gopls: { label: 'gopls', language: 'go', purpose: tr`Complétion, navigation et vérification`, install: goInstall('golang.org/x/tools/gopls@latest') },
  dlv: { label: 'Delve', language: 'go', purpose: tr`Débogage`, install: goInstall('github.com/go-delve/delve/cmd/dlv@latest') },
  'golangci-lint': { label: 'golangci-lint', language: 'go', purpose: tr`Remarques dans Problèmes, avec la configuration du projet`, install: goInstall('github.com/golangci/golangci-lint/v2/cmd/golangci-lint@latest') },
  python: { label: 'Python', language: 'python', purpose: tr`Interpréteur du projet` },
  ruff: { label: 'ruff', language: 'python', purpose: tr`Style et formatage`, install: pipInstall('ruff') },
  debugpy: { label: 'debugpy', language: 'python', purpose: tr`Débogage`, install: pipInstall('debugpy') },
  perl: { label: 'Perl', language: 'perl', purpose: tr`Interpréteur et débogage` },
  prove: { label: 'prove', language: 'perl', purpose: 'Tests' },
  perltidy: { label: 'perltidy', language: 'perl', purpose: tr`Formatage (paquet système perltidy)` },
  perlcritic: { label: 'perlcritic', language: 'perl', purpose: tr`Style (paquet système libperl-critic-perl)` },
};

export function resolveTool(id: string, settings: Settings, root: string | null): string | null {
  const explicit = settings.tools[id];
  if (explicit) return which(slash(explicit).replace(/^~(?=\/)/, homedir()).replace('${workspace}', root ?? ''));
  if (id === 'python') {
    for (const dir of ['.venv', 'venv']) {
      const p = root && venvBin(join(root, dir), 'python');
      if (p && executable(p)) return p;
    }
    return systemPython();
  }
  if (id === 'debugpy') return existsSync(venvPython()) && hasDebugpy() ? venvPython() : null;
  const own = [join(toolsDir(), 'bin', exe(id)), venvBin(join(toolsDir(), 'python'), id)].find(executable);
  return own ?? which(id) ?? [join(homedir(), 'go', 'bin', exe(id))].find(executable) ?? null;
}

const hasDebugpy = () => executable(venvBin(join(toolsDir(), 'python'), 'debugpy'));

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
  if (!install) throw new Error(tr`${id} doit être installé avec le gestionnaire de paquets du système`);
  mkdirSync(join(toolsDir(), 'bin'), { recursive: true });
  for (const [command, args] of await install()) {
    log(`$ ${command} ${args.join(' ')}\n`);
    const r = await exec(command, args, { cwd: toolsDir(), env: { GOBIN: join(toolsDir(), 'bin') }, onStdout: log, onStderr: log });
    if (r.code !== 0) throw new Error(tr`Échec de l’installation de ${id} : ${r.stderr.trim().split('\n').pop()}`);
  }
}
