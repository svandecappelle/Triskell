/** Découpage des messages « Content-Length » communs à LSP et DAP. */
export function encodeMessage(msg: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(msg), 'utf8');
  return Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, 'ascii'), body]);
}

export class MessageDecoder {
  private chunks: Buffer[] = [];
  private size = 0;
  private need = 0;

  constructor(private readonly onMessage: (msg: any) => void) {}

  push(chunk: Buffer): void {
    this.chunks.push(chunk);
    this.size += chunk.length;
    // Évite de reconcaténer un gros message à chaque fragment reçu.
    if (this.size < this.need) return;
    let buf = Buffer.concat(this.chunks);
    this.need = 0;
    for (;;) {
      const end = buf.indexOf('\r\n\r\n');
      if (end < 0) break;
      const match = /content-length:\s*(\d+)/i.exec(buf.toString('ascii', 0, end));
      if (!match) {
        buf = buf.subarray(end + 4);
        continue;
      }
      const total = end + 4 + Number(match[1]);
      if (buf.length < total) {
        this.need = total;
        break;
      }
      const body = buf.toString('utf8', end + 4, total);
      buf = buf.subarray(total);
      this.onMessage(JSON.parse(body));
    }
    this.chunks = [buf];
    this.size = buf.length;
  }
}
