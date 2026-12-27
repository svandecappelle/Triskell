/** Lancé par ssh quand il pose une question : la transmet à l'IDE par une prise locale privée. */
import { connect } from 'node:net';
import { sep } from 'node:path';

/** Chargé par NODE_OPTIONS, à la place d'un script : Node.js a pris la question pour le chemin du programme, et la croit introuvable. */
const loaded = !!process.env.TRISKELL_ASKPASS_LOADED;
if (loaded) process.on('uncaughtException', () => {});
const question = (): string => {
  if (!loaded) return process.argv[2] ?? '';
  const here = `${process.cwd()}${process.cwd().endsWith(sep) ? '' : sep}`;
  const text = process.argv[1] ?? '';
  return (text.startsWith(here) ? text.slice(here.length) : text).replaceAll(sep, '/');
};

const socket = connect(process.env.TRISKELL_ASKPASS_SOCKET!);
let answer = '';
socket.setEncoding('utf8').on('data', (d) => (answer += d));
socket.on('error', () => process.exit(1));
socket.on('end', () => {
  const value = JSON.parse(answer || 'null') as string | null;
  if (value === null) process.exit(1);
  process.stdout.write(`${value}\n`, () => process.exit(0));
});
// « none » : simple avis (toucher la clé de sécurité) ; ssh arrête ce programme ensuite.
// La fin de ligne termine la question : fermer un seul sens est impossible avec un tube nommé de Windows.
socket.write(`${JSON.stringify({ question: question(), notice: process.env.SSH_ASKPASS_PROMPT === 'none', turn: process.env.TRISKELL_ASKPASS_TURN ?? '' })}\n`);
