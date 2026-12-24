import { encodeMessage, MessageDecoder } from '../shared/framing';
import { PerlAdapter } from './adapter';

const adapter = new PerlAdapter((msg) => process.stdout.write(encodeMessage(msg)));
const decoder = new MessageDecoder((msg) => void adapter.receive(msg));
process.stdin.on('data', (d: Buffer) => decoder.push(d));
process.stdin.on('end', () => {
  adapter.dispose();
  process.exit(0);
});
process.on('SIGTERM', () => {
  adapter.dispose();
  process.exit(0);
});
