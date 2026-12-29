/** Faux Docker : conteneurs décrits dans un fichier, que ses commandes modifient. Évalue lui-même les champs demandés par Triskell. */
import { createHash } from 'node:crypto';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from './fixture';

export interface Fake {
  name: string;
  status: string;
  id?: string;
  code?: number;
  health?: string;
  /** Nomme la santé comme Podman 3. */
  podman3?: boolean;
  image?: string;
  dir?: string;
  started?: string;
  ip?: string;
  ports?: Record<string, { HostIp: string; HostPort: string }[] | null>;
  /** Listé, mais déjà effacé quand on demande son détail. */
  vanishing?: boolean;
}

const SCRIPT = `
const fs = require('node:fs'), [,, file, ...args] = process.argv;
const { fail, list } = JSON.parse(fs.readFileSync(file, 'utf8'));
const read = () => JSON.parse(fs.readFileSync(file, 'utf8')).list;
const save = (list) => { fs.writeFileSync(file + '.' + process.pid, JSON.stringify({ list })); fs.renameSync(file + '.' + process.pid, file); };
const die = (text) => { console.error(text); process.exit(1); };
if (fail) die(fail);
const last = args.at(-1);
if (args[0] === 'ps') console.log(list.filter((c) => args[1] === '-aq' || c.status === 'running').map((c) => c.id).join('\\n'));
else if (args[1] === 'inspect') {
  for (const c of list) if (args.includes(c.id) && !c.vanishing) console.log(JSON.stringify({ id: c.id, name: '/' + c.name, image: c.image ?? 'registre/' + c.name + ':1', state: { Status: c.status, ExitCode: c.code ?? 0, StartedAt: c.started, ...(c.health && { [c.podman3 ? 'Healthcheck' : 'Health']: { Status: c.health } }) }, dir: c.dir ?? '', ports: c.ports ?? null, networks: c.ip ? { vide: null, pont: { IPAddress: c.ip } } : null }));
  if (list.some((c) => c.vanishing)) die('Error response from daemon: No such container');
} else if (['start', 'stop', 'restart'].includes(args[0])) {
  const c = list.find((c) => c.id === last) ?? die('No such container');
  setTimeout(() => {
    if (args[0] !== 'start') Object.assign(c, { status: 'exited', code: 143 });
    if (args[0] !== 'stop') Object.assign(c, { status: 'running', started: new Date().toISOString() });
    save(list);
  }, 300);
} else if (args[0] === 'logs') {
  const c = list.find((c) => c.id === last) ?? die('No such container'), since = args.includes('--since');
  console.log((since ? 'suite' : 'tout') + ' de ' + c.name + (args.includes('-t') ? ' avec heures' : '') + ' main.go:1');
  setInterval(() => { const now = read().find((x) => x.id === c.id); if (now?.status !== 'running' || now.started !== c.started) process.exit(0); }, 50);
} else if (args[0] === 'exec') {
  console.log('shell de ' + list.find((c) => c.id === args[2]).name);
  process.stdin.on('end', () => fs.writeFileSync(file + '.quitte', '')).resume();
  process.on('SIGINT', () => {});
}
`;

export function fakeDocker(list: Fake[], program = 'docker') {
  const bin = tempDir('triskell-docker-');
  const file = join(bin, 'etat.json');
  const put = (value: object) => {
    writeFileSync(`${file}.neuf`, JSON.stringify(value));
    renameSync(`${file}.neuf`, file);
  };
  let made = 0;
  const write = (l: Fake[]) => put({ list: l.map((c) => ({ id: createHash('sha256').update(`${c.name}${made++}`).digest('hex'), started: '2026-12-26T10:00:00.123456789Z', ...c })) });
  write(list);
  writeFileSync(join(bin, 'docker.cjs'), SCRIPT);
  writeFileSync(join(bin, program), `#!/bin/sh\nexec '${process.execPath}' '${bin}/docker.cjs' '${file}' "$@"\n`, { mode: 0o755 });
  return {
    bin,
    /** Créé quand le shell d'un conteneur a été quitté proprement. */
    left: `${file}.quitte`,
    write,
    read: (): Fake[] => JSON.parse(readFileSync(file, 'utf8')).list,
    fail: (text: string) => put({ fail: text, list: [] }),
  };
}
