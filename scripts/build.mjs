import { build } from 'esbuild';
import { cp, mkdir, readFile, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { remoteBundle } from './remote.mjs';
import { loadSeti, setiLicense } from './seti.mjs';

await rm('dist', { recursive: true, force: true });
await mkdir('dist/renderer', { recursive: true });

const node = { bundle: true, platform: 'node', format: 'cjs', target: 'node24', sourcemap: true, logLevel: 'warning' };
const web = { bundle: true, platform: 'browser', target: 'chrome140', sourcemap: true, logLevel: 'warning', minify: true, loader: { '.ttf': 'file' } };

const { license = '' } = JSON.parse(await readFile('package.json', 'utf8'));

const seti = {
  name: 'seti',
  setup(b) {
    const { map, css } = loadSeti();
    b.onResolve({ filter: /^virtual:seti/ }, (a) => ({ path: a.path, namespace: 'seti' }));
    b.onLoad({ filter: /.*/, namespace: 'seti' }, (a) => (a.path.endsWith('.css') ? { contents: css, loader: 'css' } : { contents: JSON.stringify(map), loader: 'json' }));
  },
};

/** monaco-vim vise les chemins d'un Monaco plus ancien, que son « exports » ne publie plus ; `browser` donnerait une version qui attend un Monaco global. */
const vim = {
  name: 'monaco-vim',
  setup(b) {
    b.onResolve({ filter: /^monaco-vim$/ }, () => ({ path: resolve('node_modules/monaco-vim/dist/index.mjs') }));
    b.onResolve({ filter: /^monaco-editor\/esm\// }, (a) => ({ path: resolve('node_modules', `${a.path}.js`) }));
  },
};

await Promise.all([
  build({ ...node, entryPoints: ['src/main/main.ts'], outfile: 'dist/main.js', external: ['electron', 'node-pty'] }),
  build({ ...node, entryPoints: ['src/preload/preload.ts'], outfile: 'dist/preload.js', external: ['electron'] }),
  build({ ...node, entryPoints: ['src/perl-dap/main.ts'], outfile: 'dist/perl-dap.js', loader: { '.pl': 'text' } }),
  build({ ...node, entryPoints: ['src/perl-lsp/main.ts'], outfile: 'dist/perl-lsp.js' }),
  build({ ...node, entryPoints: ['src/go-lsp/main.ts'], outfile: 'dist/go-lsp.js' }),
  build({ ...node, entryPoints: ['src/go-lint/main.ts'], outfile: 'dist/go-lint.js' }),
  build({ ...node, entryPoints: ['src/agent/main.ts'], outfile: 'dist/agent.js' }),
  build({ ...node, entryPoints: ['src/agent/askpass.ts'], outfile: 'dist/askpass.js' }),
  build({ ...web, entryPoints: { app: 'src/renderer/app.ts' }, format: 'esm', outdir: 'dist/renderer', plugins: [seti, vim], define: { TRISKELL_LICENSE: JSON.stringify(license) } }),
  build({ ...web, entryPoints: { 'editor.worker': 'node_modules/monaco-editor/esm/vs/editor/editor.worker.js', 'json.worker': 'node_modules/monaco-editor/esm/vs/language/json/json.worker.js' }, format: 'iife', outdir: 'dist/renderer' }),
  cp('src/renderer/index.html', 'dist/renderer/index.html'),
  cp('build/icons/256x256.png', 'dist/icon.png'),
  cp('build/icon.svg', 'dist/renderer/logo.svg'),
  cp(setiLicense, 'dist/renderer/seti-ui.LICENSE.md'),
  cp('node_modules/monaco-vim/LICENSE', 'dist/renderer/monaco-vim.LICENSE.txt'),
  cp('node_modules/monaco-vim/LICENSE.codemirror.txt', 'dist/renderer/monaco-vim.LICENSE.codemirror.txt'),
  cp('node_modules/marked/LICENSE.md', 'dist/renderer/marked.LICENSE.md'),
  cp('node_modules/dompurify/LICENSE', 'dist/renderer/dompurify.LICENSE.txt'),
  cp('resources', 'dist/resources', { recursive: true, filter: (path) => !path.includes('__pycache__') }),
]);

await remoteBundle();
