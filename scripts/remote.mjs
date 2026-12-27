/** Ce que Triskell envoie à un serveur à la première connexion SSH : l'agent avec ses serveurs de langage, et Node.js. */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';

const OUT = 'dist/remote';

/** Paquets lancés sur le serveur et leurs dépendances, cherchées comme le fait Node.js : du dossier du paquet vers la racine. */
function packages(...names) {
  const found = new Set();
  const add = (name, from) => {
    let base = from;
    while (base && !existsSync(join(base, 'node_modules', name))) base = base === '.' ? '' : base.includes('/node_modules/') ? base.slice(0, base.lastIndexOf('/node_modules/')) : '.';
    if (!base) throw new Error(`Dépendance introuvable : ${name} (${from})`);
    const dir = join(base, 'node_modules', name).replaceAll('\\', '/');
    if (found.has(dir)) return;
    found.add(dir);
    for (const dep of Object.keys(JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).dependencies ?? {})) add(dep, dir);
  };
  for (const n of names) add(n, '.');
  // Un paquet rangé dans un autre est déjà copié avec lui.
  return [...found].filter((d) => ![...found].some((o) => d.startsWith(`${o}/`))).sort();
}

/** Fichiers d'un dossier, ou ce fichier ; chemins avec « / » sur tous les systèmes. */
const filesOf = (path) => (statSync(path).isDirectory() ? readdirSync(path).flatMap((n) => filesOf(`${path}/${n}`)) : [path]);

/** Archive reproductible : le même contenu garde la même empreinte, et n'est pas renvoyé. Écrite ici, car le tar de Windows ne sait pas la faire. */
export function tarOf(files) {
  const entry = (name, size, type) => {
    const head = Buffer.alloc(512);
    head.write(name.subarray(0, 100).toString('latin1'), 0, 'latin1');
    for (const [text, at] of [['0000644\0', 100], ['0000000\0', 108], ['0000000\0', 116], [`${size.toString(8).padStart(11, '0')}\0`, 124], ['00000000000\0', 136], ['        ', 148], [type, 156], ['ustar  \0', 257]]) head.write(text, at, 'latin1');
    head.write(`${head.reduce((n, b) => n + b, 0).toString(8).padStart(6, '0')}\0 `, 148, 'latin1');
    return head;
  };
  const padded = (data) => [data, Buffer.alloc((512 - (data.length % 512)) % 512)];
  const parts = [];
  for (const [path, data] of files) {
    const name = Buffer.from(path);
    // Nom de plus de 100 octets : annoncé par une entrée à part, à la façon de GNU.
    if (name.length > 100) parts.push(entry(Buffer.from('././@LongLink'), name.length + 1, 'L'), ...padded(Buffer.concat([name, Buffer.alloc(1)])));
    parts.push(entry(name, data.length, '0'), ...padded(data));
  }
  return Buffer.concat([...parts, Buffer.alloc(1024)]);
}

/** Contenu d'un fichier d'une archive, cherché par la fin de son nom. */
function extract(tar, end) {
  for (let at = 0; at + 512 <= tar.length && tar[at]; ) {
    const text = (from, size) => tar.toString('latin1', at + from, at + from + size).replace(/\0.*$/s, '');
    const size = parseInt(text(124, 12), 8);
    if (text(0, 100).endsWith(end)) return tar.subarray(at + 512, at + 512 + size);
    at += 512 + Math.ceil(size / 512) * 512;
  }
  throw new Error(`${end} est absent de l’archive de Node.js`);
}

/** Node.js pour Linux, depuis nodejs.org : celui qui construit Triskell sous Windows ne servirait à rien sur un serveur. */
async function download() {
  const base = `https://nodejs.org/dist/${process.version}`;
  const name = `node-${process.version}-linux-x64.tar.gz`;
  const get = async (file) => {
    const r = await fetch(`${base}/${file}`);
    if (!r.ok) throw new Error(`${base}/${file} : ${r.status}`);
    return Buffer.from(await r.arrayBuffer());
  };
  const [archive, sums] = await Promise.all([get(name), get('SHASUMS256.txt')]);
  const sum = createHash('sha256').update(archive).digest('hex');
  if (!sums.toString().split('\n').includes(`${sum}  ${name}`)) throw new Error(`${name} : somme de contrôle incorrecte`);
  const tar = gunzipSync(archive);
  return { node: extract(tar, '/bin/node'), license: extract(tar, '/LICENSE') };
}

/** Compression longue, ou téléchargement : gardés d'une fois sur l'autre. */
async function linuxNode() {
  const windows = process.platform === 'win32';
  const cache = `node_modules/.cache/triskell/node-${process.version}-linux-${windows ? 'x64' : process.arch}`;
  if (!existsSync(`${cache}.gz`)) {
    mkdirSync(dirname(cache), { recursive: true });
    const own = join(dirname(process.execPath), '..', 'LICENSE');
    const { node, license } = windows ? await download() : { node: readFileSync(process.execPath), license: existsSync(own) ? readFileSync(own) : undefined };
    if (license) writeFileSync(`${cache}.LICENSE`, license);
    writeFileSync(`${cache}.new`, gzipSync(node));
    renameSync(`${cache}.new`, `${cache}.gz`);
  }
  return cache;
}

export async function remoteBundle() {
  mkdirSync(OUT, { recursive: true });
  const names = [
    'dist/agent.js', 'dist/go-lsp.js', 'dist/go-lint.js', 'dist/perl-lsp.js', 'dist/perl-dap.js', 'dist/resources',
    // PerlNavigator utilise ce protocole sans le déclarer.
    ...packages('basedpyright', 'perlnavigator-server', 'vscode-languageserver-protocol'),
  ].flatMap(filesOf).filter((f) => !f.endsWith('.map') && !f.includes('__pycache__')).sort();
  const tar = tarOf(names.map((f) => [f, readFileSync(f)]));
  const agent = createHash('sha256').update(tar).digest('hex').slice(0, 16);
  writeFileSync(join(OUT, 'agent.tgz'), gzipSync(tar, { level: 6 }));

  let node = process.version;
  try {
    const cache = await linuxNode();
    cpSync(`${cache}.gz`, join(OUT, 'node.gz'));
    if (existsSync(`${cache}.LICENSE`)) cpSync(`${cache}.LICENSE`, join(OUT, 'node.LICENSE'));
  } catch (e) {
    if (process.platform !== 'win32') throw e;
    // Sans réseau, l'application marche ; seuls les serveurs SSH dépourvus de Node.js sont refusés, avec un message.
    console.warn(`Node.js pour les serveurs SSH n’a pas pu être téléchargé : ${e.message}`);
    node = '';
  }
  const platform = process.platform === 'win32' ? 'Linux x86_64' : execFileSync('uname', ['-sm'], { encoding: 'utf8' }).trim();
  writeFileSync(join(OUT, 'manifest.json'), JSON.stringify({ agent, node, platform }));
}
