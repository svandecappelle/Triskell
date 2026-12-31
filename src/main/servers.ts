import type { Language, LspServer, Settings } from '../shared/types';
import { delimiter, dirname, isAbsolute, join, slash } from './paths';
import type { ProcSpec } from './processes';
import { merge } from './settings';
import { resolveTool } from './tools';
import { which } from './which';
import { tr } from '../shared/i18n';

/** Une fois empaqueté, les modules lancés comme processus sont hors de l'archive asar. */
const modulePath = (...p: string[]) => join(__dirname, '..', 'node_modules', ...p).replace(/app\.asar(?=\/)/, 'app.asar.unpacked');
export const resourcesDir = () => join(__dirname, 'resources').replace(/app\.asar(?=\/)/, 'app.asar.unpacked');
export const nodeProcess = (script: string, args: string[] = []) => ({
  command: slash(process.execPath),
  args: [script, ...args],
  env: { ELECTRON_RUN_AS_NODE: '1' },
});

/** gopls et Delve lancent « go » : celui des réglages doit passer avant celui du PATH. */
export const goEnv = (go: string) => ({ PATH: [dirname(go), process.env.PATH].filter(Boolean).join(delimiter) });

/** Langages sans aucun serveur, avec la raison à afficher. */
export function missingServers(root: string, settings: Settings): Partial<Record<Language, string>> {
  const out: Partial<Record<Language, string>> = {};
  for (const [id, name] of [['go', 'Go'], ['perl', 'Perl']] as const) {
    if (resolveTool(id, settings, root)) continue;
    const set = settings.tools[id];
    out[id] = tr`${name} : ni erreurs ni complétion, ${set ? tr`« ${set} » (réglage tools.${id}) n’existe pas` : tr`la commande « ${id} » est introuvable dans le PATH. Installez ${name}, ou indiquez son chemin dans les réglages : "tools": { "${id}": "/chemin/vers/${id}" }`}`;
  }
  return out;
}

export function serverSpecs(root: string, settings: Settings): { server: LspServer; spec: ProcSpec }[] {
  const out: { server: LspServer; spec: ProcSpec }[] = [];
  const python = resolveTool('python', settings, root) ?? 'python3';
  const go = resolveTool('go', settings, root);
  const gopls = go && resolveTool('gopls', settings, root);
  if (gopls) {
    out.push({ server: { id: 'gopls', language: 'go', settings: { gopls: settings.lsp.gopls } }, spec: { command: gopls, args: ['serve'], cwd: root, env: goEnv(go) } });
  } else if (go) {
    out.push({ server: { id: 'triskell-go', language: 'go', settings: {} }, spec: { ...nodeProcess(join(__dirname, 'go-lsp.js'), [go, join(resourcesDir(), 'go')]), cwd: root } });
  }
  const linter = go && settings.lsp['golangci-lint'] !== false && resolveTool('golangci-lint', settings, root);
  if (linter) {
    out.push({ server: { id: 'golangci-lint', language: 'go', settings: { 'golangci-lint': settings.lsp['golangci-lint'] ?? {} } }, spec: { ...nodeProcess(join(__dirname, 'go-lint.js'), [linter, dirname(go)]), cwd: root } });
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
        includePaths: settings.perlInclude.map((p) => (isAbsolute(p) ? p : join(root, p))),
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
