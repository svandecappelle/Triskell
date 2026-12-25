/** Un message JSON par ligne : échanges avec l'agent d'un serveur. */
export const encodeLine = (msg: unknown) => `${JSON.stringify(msg)}\n`;

/** Reçoit un flux de texte ; ne relit pas le début d'un long message à chaque morceau. */
export function jsonLines(onMessage: (msg: any) => void): (chunk: string) => void {
  let parts: string[] = [];
  return (chunk) => {
    let from = 0;
    for (let end = chunk.indexOf('\n'); end >= 0; end = chunk.indexOf('\n', from)) {
      const line = parts.join('') + chunk.slice(from, end);
      parts = [];
      from = end + 1;
      if (line) onMessage(JSON.parse(line));
    }
    if (from < chunk.length) parts.push(chunk.slice(from));
  };
}
