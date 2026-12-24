import { build } from 'esbuild';
import { cp, mkdir, rm } from 'node:fs/promises';

await rm('dist', { recursive: true, force: true });
await mkdir('dist/renderer', { recursive: true });

const node = { bundle: true, platform: 'node', format: 'cjs', target: 'node24', sourcemap: true, logLevel: 'warning' };
const web = { bundle: true, platform: 'browser', target: 'chrome140', sourcemap: true, logLevel: 'warning', minify: true, loader: { '.ttf': 'file' } };

await Promise.all([
  build({ ...node, entryPoints: ['src/main/main.ts'], outfile: 'dist/main.js', external: ['electron', 'node-pty'] }),
  build({ ...node, entryPoints: ['src/preload/preload.ts'], outfile: 'dist/preload.js', external: ['electron'] }),
  build({ ...node, entryPoints: ['src/perl-dap/main.ts'], outfile: 'dist/perl-dap.js', loader: { '.pl': 'text' } }),
  build({ ...node, entryPoints: ['src/go-lsp/main.ts'], outfile: 'dist/go-lsp.js' }),
  build({ ...web, entryPoints: { app: 'src/renderer/app.ts' }, format: 'esm', outdir: 'dist/renderer' }),
  build({ ...web, entryPoints: { 'editor.worker': 'node_modules/monaco-editor/esm/vs/editor/editor.worker.js' }, format: 'iife', outdir: 'dist/renderer' }),
  cp('src/renderer/index.html', 'dist/renderer/index.html'),
  cp('resources', 'dist/resources', { recursive: true }),
]);
