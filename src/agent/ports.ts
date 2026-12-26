/** Ports qui écoutent sur le serveur, à proposer pour une redirection. */
import { execFile } from 'node:child_process';
import type { ServerPort } from '../shared/types';

const run = (command: string, ...args: string[]) =>
  new Promise<string>((resolve) => execFile(command, args, { timeout: 3000 }, (error, out) => resolve(error ? '' : out)));

/** Le système ne nomme que les programmes du compte ; Docker donne le nom des conteneurs. */
export async function serverPorts(): Promise<ServerPort[]> {
  return parsePorts(...(await Promise.all([run('ss', '-Hltnp'), run('docker', 'ps', '--format', '{{.Names}} {{.Ports}}')])));
}

export function parsePorts(sockets: string, containers: string): ServerPort[] {
  const names = new Map<number, string>();
  for (const line of containers.split('\n')) {
    const name = line.split(' ', 1)[0];
    for (const [, first, last] of line.matchAll(/:(\d+)(?:-(\d+))?->/g)) {
      for (let p = Number(first); p <= Number(last ?? first); p++) names.set(p, name);
    }
  }
  const found = new Map<number, string>();
  for (const line of sockets.split('\n')) {
    const [, address, digits] = /^\S+\s+\d+\s+\d+\s+(\S+):(\d+)\s/.exec(`${line} `) ?? [];
    const port = Number(digits);
    // Les autres adresses ne répondent pas à « localhost » ; le port 22 est celui de SSH.
    if (!address || port === 22 || !/^(\*|0\.0\.0\.0|127\.0\.0\.1|\[::1?\]|\[::ffff:127\.0\.0\.1\])$/.test(address)) continue;
    found.set(port, names.get(port) ?? /users:\(\("([^"]+)"/.exec(line)?.[1] ?? found.get(port) ?? '');
  }
  return [...found].map(([port, name]) => ({ port, name })).sort((a, b) => a.port - b.port);
}
