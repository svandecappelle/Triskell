import { join } from 'node:path';
import type { LspServer, Settings } from '../shared/types';
import type { ProcSpec } from './processes';
import { merge } from './settings';
import { resolveTool, which } from './tools';

/** Une fois empaqueté, les modules lancés comme processus sont hors de l'archive asar. */
const modulePath = (...p: string[]) => join(__dirname, '..', 'node_modules', ...p).replace(/app\.asar(?=\/)/, 'app.asar.unpacked');
export const resourcesDir = () => join(__dirname, 'resources').replace(/app\.asar(?=\/)/, 'app.asar.unpacked');
export const nodeProcess = (script: string, args: string[] = []) => ({
  command: process.execPath,
  args: [script, ...args],
  env: { ELECTRON_RUN_AS_NODE: '1' },
});

export function serverSpecs(root: string, settings: Settings): { server: LspServer; spec: ProcSpec }[] {
  const out: { server: LspServer; spec: ProcSpec }[] = [];
  const python = resolveTool('python', settings, root) ?? 'python3';
  const gopls = resolveTool('gopls', settings, root);
  if (gopls) {
    out.push({ server: { id: 'gopls', language: 'go', settings: { gopls: settings.lsp.gopls } }, spec: { command: gopls, args: ['serve'], cwd: root } });
  } else {
    const go = resolveTool('go', settings, root);
    if (go) out.push({ server: { id: 'triskell-go', language: 'go', settings: {} }, spec: { ...nodeProcess(join(__dirname, 'go-lsp.js'), [go, join(resourcesDir(), 'go')]), cwd: root } });
  }
  out.push({
    server: {
      id: 'basedpyright',
      language: 'python',
      settings: { python: { pythonPath: python }, basedpyright: settings.lsp.basedpyright, 'basedpyright.analysis': settings.lsp.basedpyright?.analysis },
    },
    spec: { ...nodeProcess(modulePath('basedpyright', 'langserver.index.js'), ['--stdio']), cwd: root },
  });
  const ruff = resolveTool('ruff', settings, root);
  if (ruff) out.push({ server: { id: 'ruff', language: 'python', settings: { ruff: settings.lsp.ruff ?? {} } }, spec: { command: ruff, args: ['server'], cwd: root } });
  const perl = resolveTool('perl', settings, root);
  if (perl) {
    const perlnavigator = merge(
      {
        perlPath: perl,
        enableWarnings: true,
        perlParams: [`-I${join(resourcesDir(), 'perl')}`, '-MTriskellLib'],
        includePaths: settings.perlInclude.map((p) => (p.startsWith('/') ? p : join(root, p))),
        includeLib: true,
        perlcriticEnabled: !!which('perlcritic'),
        perltidyEnabled: true,
        logging: false,
      },
      settings.lsp.perlnavigator,
    );
    out.push({
      server: { id: 'perlnavigator', language: 'perl', settings: { perlnavigator } },
      spec: { ...nodeProcess(modulePath('perlnavigator-server', 'out', 'server.js'), ['--stdio']), cwd: root },
    });
  }
  out.push({ server: { id: 'triskell-perl', language: 'perl', settings: {} }, spec: { ...nodeProcess(join(__dirname, 'perl-lsp.js')), cwd: root } });
  return out;
}
