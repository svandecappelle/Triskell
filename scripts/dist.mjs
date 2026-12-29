/**
 * Paquets pour un ou plusieurs systèmes : npm run dist -- [linux] [win] [--arm64] [--dir]
 * Sans système : celui du poste. Linux construit les deux ; Windows, le sien seulement.
 * Triskell cherchera ses mises à jour dans les versions du dépôt GitHub RELEASES. Rien n'est publié ici.
 * TRISKELL_UPDATE_URL : à la place, un dossier web où seront déposés les paquets et leur « latest*.yml ».
 */
import { listPackage } from '@electron/asar';
import { spawnSync } from 'node:child_process';
import { accessSync, constants, existsSync, readdirSync } from 'node:fs';
import { delimiter, join } from 'node:path';

const NAMES = { linux: 'Linux', win: 'Windows' };
const WINDOWS = process.platform === 'win32';
const OPTIONS = ['--arm64', '--x64', '--dir'];
/** Dépôt dont la page Releases porte les paquets. Privé, il se lit avec la connexion de « gh » ; public, sans compte. */
const RELEASES = { owner: 'svandecappelle', repo: 'Triskell' };
const output = process.env.TRISKELL_RELEASE || 'release';

function stop(message) {
  console.error(message);
  process.exit(1);
}
function run(script, params) {
  const { status, error } = spawnSync(process.execPath, [script, ...params], { stdio: 'inherit' });
  if (error) stop(error.message);
  return status === 0;
}
const inPath = (name) => (process.env.PATH ?? '').split(delimiter).some((d) => {
  try {
    return d && (accessSync(join(d, name), constants.X_OK), true);
  } catch {
    return false;
  }
});

const args = process.argv.slice(2);
const wrong = args.filter((a) => !Object.hasOwn(NAMES, a) && !OPTIONS.includes(a));
if (wrong.length) stop(`Argument inconnu : ${wrong.join(', ')}. Possibles : ${[...Object.keys(NAMES), ...OPTIONS].join(', ')}`);
if (!['linux', 'win32'].includes(process.platform)) stop('Les paquets se construisent sous Linux ou sous Windows.');

const asked = [...new Set(args.filter((a) => !a.startsWith('--')))];
const targets = asked.length ? asked : [WINDOWS ? 'win' : 'linux'];
const arch = args.includes('--arm64') ? 'arm64' : args.includes('--x64') ? 'x64' : process.arch;
if (targets.includes('linux')) {
  if (WINDOWS) stop('Le paquet Linux se construit sous Linux : node-pty doit y être compilé.');
  // node-pty n'est pas fourni compilé pour Linux : « npm install » le compile, pour cette machine.
  if (arch !== process.arch) stop(`Le paquet Linux ${arch} se construit sur une machine ${arch}.`);
  if (!existsSync('node_modules/node-pty/build/Release/pty.node')) stop('node-pty n’est pas compilé : installez build-essential et python3, puis lancez « npm rebuild node-pty ».');
}

// L'installateur et l'icône de l'exécutable demandent des programmes Windows : ailleurs, il faut Wine.
const wine = WINDOWS || inPath('wine');
const formats = { linux: ['deb', 'AppImage'], win: wine ? ['nsis', 'zip'] : ['zip'] };
const extra = { linux: [], win: wine ? [] : ['-c.win.signAndEditExecutable=false'] };

const updates = process.env.TRISKELL_UPDATE_URL;
// Les paquets ne sont pas signés : sans https, n'importe qui sur le réseau pourrait en glisser un autre.
if (updates && !/^(https:\/\/|http:\/\/(localhost|127\.0\.0\.1)[:/])/.test(updates)) stop('TRISKELL_UPDATE_URL doit commencer par https://');
const publish = updates ? ['-c.publish.provider=generic', `-c.publish.url=${updates}`] : ['-c.publish.provider=github', `-c.publish.owner=${RELEASES.owner}`, `-c.publish.repo=${RELEASES.repo}`];

if (!run('scripts/build.mjs', [])) stop('La compilation a échoué.');
for (const target of targets) {
  console.log(`\n── ${NAMES[target]} ${arch} ──`);
  const params = [`--${target}`, ...(args.includes('--dir') ? ['dir'] : formats[target]), `--${arch}`, '--publish', 'never', `-c.directories.output=${output}`, ...publish, ...extra[target]];
  if (!run('node_modules/electron-builder/cli.js', params)) stop(`Échec du paquet ${NAMES[target]}.`);
  // Un motif « files » mal écrit dans package.json embarquerait tout le dossier du projet.
  const folder = `${target}${arch === 'x64' ? '' : `-${arch}`}-unpacked`;
  const strangers = new Set(listPackage(join(output, folder, 'resources', 'app.asar')).map((f) => f.split(/[\\/]/)[1]).filter((f) => !['dist', 'node_modules', 'package.json', 'LICENSE'].includes(f)));
  if (strangers.size) stop(`Paquet à ne pas diffuser, il contient aussi : ${[...strangers].join(', ')}`);
}
console.log(`\nDans ${output}/ : ${readdirSync(output).filter((f) => /\.(deb|AppImage|exe|zip)$/.test(f)).join(', ') || 'dossiers seulement'}`);
