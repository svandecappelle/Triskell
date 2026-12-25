import { existsSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import type { LaunchConfig, Settings } from '../shared/types';
import type { ProcSpec } from './processes';
import { exec } from './exec';
import { goEnv, nodeProcess } from './servers';
import { resolveTool } from './tools';

export interface DebugPlan {
  adapter: string;
  spec: ProcSpec;
  launch: Record<string, unknown>;
}
export interface DebugRequest extends LaunchConfig {
  /** Test à déboguer : motif Go ou identifiant pytest ; chaîne vide = tout le fichier. */
  test?: string;
}

export function expand(root: string, path: string): string {
  const p = path.replace('${workspace}', root);
  return isAbsolute(p) ? p : join(root, p);
}

export const perlIncludes = (root: string, settings: Settings) =>
  settings.perlInclude.map((p) => expand(root, p)).filter((p) => existsSync(p));

export function debugPlan(root: string, settings: Settings, req: DebugRequest): DebugPlan {
  const program = expand(root, req.program);
  const cwd = req.cwd ? expand(root, req.cwd) : req.language === 'go' ? dirname(program) : root;
  const common = { request: 'launch', cwd, args: req.args ?? [], env: req.env ?? {} };
  const isTest = req.test !== undefined;
  switch (req.language) {
    case 'go': {
      const dlv = resolveTool('dlv', settings, root);
      if (!dlv) throw new Error('Delve n’est pas installé : ouvrez « Outils de langage » pour l’ajouter');
      const go = resolveTool('go', settings, root);
      const pkg = program.endsWith('.go') ? dirname(program) : program;
      return {
        adapter: 'go',
        spec: { command: dlv, args: ['dap', '--listen=127.0.0.1:0'], cwd: pkg, env: go ? goEnv(go) : undefined, tcp: /listening at: ([\d.]+):(\d+)/ },
        launch: { ...common, name: req.name, mode: isTest ? 'test' : 'debug', program: pkg, args: isTest ? ['-test.v', ...(req.test ? ['-test.run', req.test] : [])] : common.args },
      };
    }
    case 'python': {
      const debugpy = resolveTool('debugpy', settings, root);
      if (!debugpy) throw new Error('debugpy n’est pas installé : ouvrez « Outils de langage » pour l’ajouter');
      const python = resolveTool('python', settings, root);
      return {
        adapter: 'python',
        spec: { command: debugpy, args: ['-m', 'debugpy.adapter'], cwd: root },
        launch: {
          ...common,
          type: 'python',
          python: [python],
          console: 'internalConsole',
          redirectOutput: true,
          subProcess: false,
          justMyCode: true,
          ...(isTest ? { module: 'pytest', args: ['-q', req.test || program] } : { program }),
        },
      };
    }
    case 'perl':
      return {
        adapter: 'perl',
        spec: { ...nodeProcess(join(__dirname, 'perl-dap.js')), cwd: root },
        launch: { ...common, program, perl: resolveTool('perl', settings, root), includePaths: perlIncludes(root, settings) },
      };
  }
}

/** debugpy se bloque sans message si l'interpréteur a été compilé sans ctypes (pyenv sans libffi-dev). */
export async function preflight(plan: DebugPlan): Promise<void> {
  if (plan.adapter !== 'python') return;
  const [python] = plan.launch.python as string[];
  const r = await exec(python, ['-c', 'import ctypes'], { cwd: '/' });
  if (r.code === 0) return;
  if (!r.stderr.includes('_ctypes')) throw new Error(`${python} ne démarre pas : ${r.stderr.trim().split('\n').pop()}`);
  throw new Error(
    `Débogage impossible avec ${python} : ce Python a été compilé sans le module ctypes. ` +
      'Installez libffi-dev puis recompilez-le (pyenv install --force), ou choisissez un autre interpréteur dans les réglages (tools.python).',
  );
}
