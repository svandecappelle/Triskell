/** Conteneurs : ce que Triskell comprend de Docker, et ce qu'il lui demande. */
import { execFileSync } from 'node:child_process';
import { afterEach, expect, test, vi } from 'vitest';
import { containerDo as act, containerLogs as logs, containers as list, containerShell as shellOf, engine, namedAfter } from '../src/main/docker';
import { WINDOWS } from '../src/main/paths';
import { fakeDocker, sealedPath } from './fake-docker';

afterEach(() => vi.unstubAllEnvs());
/** Moteur trouvé par Triskell, sans réglage. */
const found = () => engine('');
const containers = (...roots: string[]) => list(found(), ...roots);
const containerDo = (...a: Tail<typeof act>) => act(found(), ...a);
const containerLogs = (...a: Tail<typeof logs>) => logs(found(), ...a);
const containerShell = (...a: Tail<typeof shellOf>) => shellOf(found(), ...a);
type Tail<F extends (...a: any) => any> = Parameters<F> extends [any, ...infer T] ? T : never;
const use = (list: Parameters<typeof fakeDocker>[0]) => {
  const fake = fakeDocker(list);
  vi.stubEnv('PATH', sealedPath(fake.bin));
  return fake;
};

test('conteneurs : ceux du dossier d’abord, puis ceux qui tournent', async () => {
  use([
    { name: 'voisin', status: 'exited', code: 2 }, { name: 'autre', status: 'running' }, { name: 'blog-db-1', status: 'exited', code: 0 },
    { name: 'front', status: 'running', dir: '/x/blog/front', health: 'healthy' }, { name: 'copie-blog', status: 'running', dir: '/y/blog' },
  ]);
  const list = await containers('/x/blog');
  expect(list.map((c) => [c.name, c.own])).toEqual([['front', true], ['blog-db-1', true], ['autre', false], ['copie-blog', false], ['voisin', false]]);
  expect(list[0]).toMatchObject({ status: 'running', health: 'healthy' });
  expect(list[4]).toMatchObject({ status: 'exited', code: 2, health: '' });
  expect(namedAfter('/x/blog')('blogueurs')).toBe(false);
  use([]);
  expect(await containers('/x')).toEqual([]);
});

test('ports : publié, réservé à une adresse, IPv6, non publié, UDP', async () => {
  use([{ name: 'a', status: 'running', ip: '172.17.0.2', ports: {
    '80/tcp': [{ HostIp: '0.0.0.0', HostPort: '8080' }, { HostIp: '::', HostPort: '8080' }],
    '81/tcp': [{ HostIp: '10.0.0.5', HostPort: '8081' }], '82/tcp': [{ HostIp: 'fd00::1', HostPort: '8082' }], '5432/tcp': null, '53/udp': null,
  } }, { name: 'b', status: 'running', ports: { '9/tcp': null } }]);
  const [a, b] = await containers('/x');
  expect(a.ports.map((p) => [p.port, p.published, p.target])).toEqual([[80, true, '8080'], [81, true, '10.0.0.5:8081'], [82, true, '[fd00::1]:8082'], [5432, false, '172.17.0.2:5432']]);
  // Sans adresse, rien à joindre.
  expect(b.ports).toEqual([]);
});

test('un conteneur effacé entre-temps ne cache pas les autres ; les pannes sont expliquées', async () => {
  const fake = use([{ name: 'a', status: 'running' }, { name: 'b', status: 'running', vanishing: true }]);
  expect((await containers('/x')).map((c) => c.name)).toEqual(['a']);
  fake.fail('permission denied while trying to connect to the docker API');
  await expect(containers('/x')).rejects.toThrow('groupe « docker »');
  fake.fail('Cannot connect to the Docker daemon');
  await expect(containers('/x')).rejects.toThrow('Cannot connect');
  vi.stubEnv('PATH', '/absent');
  await expect(containers('/x')).rejects.toThrow('Ni Docker ni Podman');
});

test('actions, journaux et terminal : seuls des identifiants passent', async () => {
  const fake = use([{ name: 'a', status: 'running' }]);
  const [{ id }] = await containers('/x');
  fake.mine(id);
  await containerDo(id, 'stop');
  expect(fake.read()[0].status).toBe('exited');
  await expect(containerDo('--help', 'stop')).rejects.toThrow('invalide');
  await expect(containerDo(id, 'rm' as never)).rejects.toThrow('Action inconnue');
  expect(() => containerLogs('/x', 'a; ls', false)).toThrow('invalide');
  expect(() => containerLogs('/x', id, false, '$(ls)')).toThrow('Date invalide');
  expect(containerLogs('/x', id, false).command).toBe(`exec docker logs -f --tail 1000 ${id}`);
  expect(containerLogs('/x', id, true, '2026-12-26T15:45:51.88Z').command).toBe(`exec docker logs -f -t --since 2026-12-26T15:45:51.88Z ${id}`);
  const shell = containerShell('/x', id, 'a');
  expect(shell.container).toBe(true);
  // Windows n'a pas de /bin/sh : le terminal y reçoit les mots, sans shell.
  if (WINDOWS) expect(shell.argv).toEqual(['docker', 'exec', '-it', id, 'sh', '-c', 'command -v bash >/dev/null && exec bash; exec sh']);
  else expect(execFileSync('/bin/sh', ['-c', shell.command.replace('docker exec -it', '/bin/echo')], { encoding: 'utf8' })).toBe(`${id} sh -c command -v bash >/dev/null && exec bash; exec sh\n`);
});

test('Podman : pris s’il est seul, ou choisi par le réglage, avec ses options', async () => {
  const fake = fakeDocker([{ name: 'blog-db', status: 'running', health: 'healthy', podman3: true }], 'podman');
  vi.stubEnv('PATH', sealedPath(fake.bin));
  expect(found()).toEqual({ argv: ['podman'], name: 'Podman', auto: true });
  const [c] = await containers('/x/blog');
  expect(c).toMatchObject({ name: 'blog-db', status: 'running', health: 'healthy', own: true });
  expect(containerLogs('/x', c.id, false).command).toBe(`exec podman logs -f --tail 1000 ${c.id}`);
  fake.fail('permission denied');
  await expect(containers('/x')).rejects.toThrow(/^permission denied$/);

  use([{ name: 'a', status: 'running' }]);
  expect(found().argv).toEqual(['docker']);
  expect(engine('sudo -n podman')).toEqual({ argv: ['sudo', '-n', 'podman'], name: 'Podman', auto: false });
  expect(engine(['/opt/mes outils/docker', '--context', 'x']).argv[0]).toBe('/opt/mes outils/docker');
  expect(shellOf(engine('sudo -n podman'), '/x', c.id, 'a').command).toMatch(/^exec sudo -n podman exec -it /);
  await expect(list(engine('absent-1'), '/x')).rejects.toThrow('« absent-1 », demandé par le réglage « containers »');
  expect(() => engine({ a: 1 })).toThrow('« containers » doit être une commande');
});
