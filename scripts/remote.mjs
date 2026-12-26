/** Ce que Triskell envoie à un serveur à la première connexion SSH : l'agent avec ses serveurs de langage, et Node.js. */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { gzipSync } from 'node:zlib';

const OUT = 'dist/remote';

/** Paquets lancés sur le serveur et leurs dépendances, cherchées comme le fait Node.js : du dossier du paquet vers la racine. */
function packages(...names) {
  const found = new Set();
  const add = (name, from) => {
    let base = from;
    while (base && !existsSync(join(base, 'node_modules', name))) base = base === '.' ? '' : base.includes('/node_modules/') ? base.slice(0, base.lastIndexOf('/node_modules/')) : '.';
    if (!base) throw new Error(`Dépendance introuvable : ${name} (${from})`);
    const dir = join(base, 'node_modules', name);
    if (found.has(dir)) return;
    found.add(dir);
    for (const dep of Object.keys(JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).dependencies ?? {})) add(dep, dir);
  };
  for (const n of names) add(n, '.');
  // Un paquet rangé dans un autre est déjà copié avec lui.
  return [...found].filter((d) => ![...found].some((o) => d.startsWith(`${o}/`))).sort();
}

export async function remoteBundle() {
  mkdirSync(OUT, { recursive: true });
  // Archive reproductible : le même contenu garde la même empreinte, et n'est pas renvoyé.
  const tar = execFileSync('tar', [
    '-c', '--sort=name', '--mtime=@0', '--owner=0', '--group=0', '--numeric-owner', '--exclude=*.map', '--exclude=__pycache__',
    'dist/agent.js', 'dist/go-lsp.js', 'dist/go-lint.js', 'dist/perl-lsp.js', 'dist/perl-dap.js', 'dist/resources',
    // PerlNavigator utilise ce protocole sans le déclarer.
    ...packages('basedpyright', 'perlnavigator-server', 'vscode-languageserver-protocol'),
  ], { maxBuffer: 1 << 30 });
  const agent = createHash('sha256').update(tar).digest('hex').slice(0, 16);
  writeFileSync(join(OUT, 'agent.tgz'), gzipSync(tar, { level: 6 }));

  // Celui qui construit Triskell : la compression prend quelques secondes, gardée d'une fois sur l'autre.
  const cache = `node_modules/.cache/triskell/node-${process.version}-${process.platform}-${process.arch}.gz`;
  if (!existsSync(cache)) {
    mkdirSync(dirname(cache), { recursive: true });
    writeFileSync(`${cache}.new`, gzipSync(readFileSync(process.execPath)));
    renameSync(`${cache}.new`, cache);
  }
  cpSync(cache, join(OUT, 'node.gz'));
  const license = join(dirname(process.execPath), '..', 'LICENSE');
  if (existsSync(license)) cpSync(license, join(OUT, 'node.LICENSE'));
  const platform = execFileSync('uname', ['-sm'], { encoding: 'utf8' }).trim();
  writeFileSync(join(OUT, 'manifest.json'), JSON.stringify({ agent, node: process.version, platform }));
}
