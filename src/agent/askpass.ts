/** Lancé par ssh quand il pose une question : la transmet à l'IDE par une prise locale privée. */
import { connect } from 'node:net';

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
socket.end(JSON.stringify({ question: process.argv[2] ?? '', notice: process.env.SSH_ASKPASS_PROMPT === 'none' }));
