/** Dossiers distants : adresses, configuration de ssh, échanges avec l'agent, corbeille. */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, WINDOWS } from '../src/main/paths';
import { afterEach, expect, test, vi } from 'vitest';
import { trash } from '../src/agent/trash';
import { AGENT_READY } from '../src/shared/agent';
import { encodeLine, jsonLines } from '../src/shared/json-lines';
import { parsePorts } from '../src/agent/ports';
import { configHosts, forwardTarget, parseRemote, remoteUri, sshTarget } from '../src/shared/remote';
import { project, tempDir, until } from './fixture';

afterEach(() => vi.unstubAllEnvs());

test('adresses : hôte, port, IPv6 ; aucune option de ssh ne peut s’y glisser', () => {
  expect(parseRemote(remoteUri('moi@srv:22', '/a b/c'))).toEqual({ host: 'moi@srv:22', path: '/a b/c' });
  expect(parseRemote('/home/x')).toBeNull();
  expect(sshTarget('srv')).toEqual(['srv']);
  expect(sshTarget('moi@srv.lan:2222')).toEqual(['-p', '2222', 'moi@srv.lan']);
  expect(sshTarget('moi@bastion@srv')).toEqual(['moi@bastion@srv']);
  expect(sshTarget('[fe80::1%eth0]:22')).toEqual(['-p', '22', 'fe80::1%eth0']);
  for (const bad of ['-oProxyCommand=x', 'a b', '', 'x;y', '$(id)', 'moi@-srv', '-l@srv', 'a\nb']) expect(() => sshTarget(bad), bad).toThrow('invalide');
});

test('ports à rediriger : saisie, puis liste du serveur avec le nom du programme ou du conteneur', () => {
  expect(forwardTarget(' 8080 ')).toEqual({ target: '8080', host: 'localhost', port: 8080 });
  expect(forwardTarget('localhost:80').target).toBe('80');
  expect(forwardTarget('172.18.0.2:5432')).toEqual({ target: '172.18.0.2:5432', host: '172.18.0.2', port: 5432 });
  for (const bad of ['', '0', '70000', '-oX:80', 'a b:80', '1:2:3', 'api']) expect(() => forwardTarget(bad), bad).toThrow('invalide');
  const sockets = [
    'LISTEN 0      4096         0.0.0.0:40001      0.0.0.0:*',
    'LISTEN 0      128             [::]:22            [::]:*',
    'LISTEN 0      4096       127.0.0.1:9000       0.0.0.0:* users:(("blog-api",pid=12,fd=3))',
    'LISTEN 0      4096      192.0.2.10:9100       0.0.0.0:*',
    'LISTEN 0      4096               *:8001             *:*',
    'LISTEN 0      4096            [::]:40001         [::]:*',
  ].join('\n');
  expect(parsePorts(sockets, 'site-1 0.0.0.0:40001->8000/tcp\nbase 5432/tcp\npile 0.0.0.0:8000-8002->8000-8002/tcp\n')).toEqual([
    { port: 8001, name: 'pile' }, { port: 9000, name: 'blog-api' }, { port: 40001, name: 'site-1' },
  ]);
  expect(parsePorts('', '')).toEqual([]);
});

test('hôtes de ~/.ssh/config : sans les motifs, avec les inclusions', () => {
  expect(configHosts('Host a b # note\n  HostName x\nhost *.lan !c d?\nHOST="e f"\nHost=g\nInclude conf.d/* ~/autre\n#Host z\n')).toEqual({ hosts: ['a', 'b', 'e f', 'g'], includes: ['conf.d/*', '~/autre'] });
});

test('messages : coupés n’importe où, longs sans ralentir', () => {
  const seen: any[] = [];
  const push = jsonLines((m) => seen.push(m));
  for (const c of encodeLine({ a: 'é\nb' }) + encodeLine([1])) push(c);
  expect(seen).toEqual([{ a: 'é\nb' }, [1]]);
  const long = encodeLine('x'.repeat(20 << 20));
  const start = Date.now();
  for (let i = 0; i < long.length; i += 65536) push(long.slice(i, i + 65536));
  expect(seen[2]).toHaveLength(20 << 20);
  expect(Date.now() - start).toBeLessThan(1500);
});

// Celle des serveurs, toujours sous Linux ; sur le poste, Electron s'en charge.
test.skipIf(WINDOWS)('corbeille : rien n’est écrasé, l’origine est notée', async () => {
  const dir = tempDir('triskell-corbeille-');
  vi.stubEnv('XDG_DATA_HOME', join(dir, 'data'));
  const at = (...p: string[]) => join(dir, 'data', 'Trash', ...p);
  mkdirSync(at('files'), { recursive: true });
  writeFileSync(at('files', 'é 1'), 'ancien');
  for (const text of ['un', 'deux']) {
    writeFileSync(join(dir, 'é 1'), text);
    await trash(join(dir, 'é 1'));
  }
  expect(existsSync(join(dir, 'é 1'))).toBe(false);
  expect(['é 1', 'é 1.2', 'é 1.3'].map((n) => readFileSync(at('files', n), 'utf8'))).toEqual(['ancien', 'un', 'deux']);
  expect(readFileSync(at('info', 'é 1.2.trashinfo'), 'utf8')).toMatch(/^\[Trash Info\]\nPath=\/.*%C3%A9%201\nDeletionDate=\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\n$/);
  await expect(trash(join(dir, 'absent'))).rejects.toThrow('ENOENT');
  expect(existsSync(at('info', 'absent.trashinfo'))).toBe(false);
});

test('agent : confiance exigée, écriture limitée au dossier, arrêt avec la connexion', async () => {
  const root = project();
  const tmp = tempDir('triskell-agent-');
  const agent = spawn(process.execPath, [join(__dirname, '..', 'dist', 'agent.js')], { env: { ...process.env, TMPDIR: tmp, XDG_CONFIG_HOME: tmp, TRISKELL_NO_SHELL_ENV: '1' }, stdio: ['pipe', 'pipe', 'inherit'] });
  const exited = new Promise((r) => agent.on('exit', r));
  const answers = new Map<number, any>();
  const events: any[] = [];
  let ready = '';
  const receive = jsonLines((m) => (m.event ? events.push(m) : answers.set(m.id, m)));
  agent.stdout.setEncoding('utf8').on('data', (d: string) => (ready ? receive(d) : (ready = d)));
  await until(() => ready.includes(AGENT_READY), 'agent');
  let next = 0;
  const call = async (method: string, ...args: unknown[]) => {
    const id = ++next;
    agent.stdin.write(encodeLine({ id, method, args }));
    const m = await until(() => answers.get(id), method);
    if (m.error) throw new Error(m.error);
    return m.result;
  };
  expect((await call('subfolders', root)).names).toEqual(['lib', 't']);
  await expect(call('folder', join(root, 'app.py'))).rejects.toThrow('pas un dossier');
  await call('open', root, false);
  await expect(call('gitStatus', root)).rejects.toThrow('non approuvé');
  await expect(call('termPrepare', 1)).rejects.toThrow('non approuvé');
  await expect(call('writeFile', join(tmp, 'x'), 'x')).rejects.toThrow('Écriture refusée');
  await expect(call('constructor')).rejects.toThrow('Méthode inconnue');
  // « undefined » devient null en JSON : ce n'est pas une date attendue.
  await call('writeFile', join(root, 'app.py'), 'x = 1\n', undefined);
  await until(() => events.some((e) => e.event === 'fs-changed'), 'changement signalé');
  await call('userSettings', { fontSize: 20, tools: { go: '/du/poste' } });
  expect(await call('settings')).toMatchObject({ fontSize: 20, tools: {} });
  await call('open', root, true);
  const { script } = await call('termPrepare', 1, { name: 't', command: 'echo "$V"', cwd: root, env: { V: "l'été" } });
  expect(readFileSync(script, 'utf8')).toContain("export V='l'\\''été'");
  const start = Date.now();
  const proc = await call('lspStart', 'triskell-perl');
  expect(proc).toBeGreaterThan(0);
  agent.stdin.end();
  await exited;
  expect(Date.now() - start).toBeLessThan(8000);
  expect(existsSync(script)).toBe(false);
});
