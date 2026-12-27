import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { expect, test } from 'vitest';
import { LoadMeter } from '../src/main/load';
import { cpuTop, curve, type LoadSample, memoryTop, percent, remember, size } from '../src/shared/load';

test.skipIf(process.platform !== 'linux')('charge : processeur et mémoire par programme, descendants compris', async (ctx) => {
  // Le shell lance le programme gourmand : sa charge revient au shell, seul connu de Triskell.
  const busy = 'const b = Buffer.alloc(120 << 20, 1); console.log("prêt"); for (;;) b[0]++;';
  const shell = spawn('/bin/sh', ['-c', '"$0" -e "$1" & echo; wait', process.execPath, busy], { stdio: ['ignore', 'pipe', 'inherit'], detached: true });
  const quiet = spawn('sleep', ['60']);
  ctx.onTestFinished(() => {
    quiet.kill();
    try {
      process.kill(-shell.pid!, 'SIGKILL');
    } catch {}
  });
  await new Promise<void>((resolve) => shell.stdout.on('data', (d) => String(d).includes('prêt') && resolve()));
  const meter = new LoadMeter('Moi');
  const programs = [{ pid: shell.pid!, label: 'gopls' }];
  const first = (await meter.read(programs))!;
  expect(first.cpu).toBeNull();
  await delay(700);
  const load = (await meter.read(programs))!;
  const part = (label: string) => load.parts.find((p) => p.label === label)!;
  expect(part('gopls').count).toBe(2);
  expect(part('gopls').cpu).toBeGreaterThan(30);
  expect(part('gopls').cpu).toBeLessThan(250);
  expect(part('gopls').memory).toBeGreaterThan(120 * 2 ** 20);
  expect(part('gopls').memory).toBeLessThan(400 * 2 ** 20);
  expect(part('Moi').count).toBe(1);
  // « sleep », sans nom, est rangé à part.
  expect(part('Git, tests et autres programmes').count).toBeGreaterThanOrEqual(1);
  expect(load.memory).toBe(load.parts.reduce((n, p) => n + p.memory, 0));
  expect(load.free).toBeLessThan(load.total);

  process.kill(-shell.pid!, 'SIGKILL');
  await once(shell, 'exit');
  expect((await meter.read(programs))!.parts.map((p) => p.label)).not.toContain('gopls');
});

test('charge : échelles rondes, textes et historique de quinze minutes', () => {
  const mega = 2 ** 20;
  expect([0, 9, 12, 41, 101, 230, 700].map(cpuTop)).toEqual([10, 10, 20, 50, 200, 400, 1000]);
  expect([3, 180, 450, 600, 1100, 5000].map((m) => size(memoryTop(m * mega)))).toEqual(['100 Mo', '200 Mo', '500 Mo', '1 Go', '2 Go', '5 Go']);
  expect([size(640.4 * mega), size(1536 * mega), percent(3.6), percent(null)]).toEqual(['640 Mo', '1,5 Go', '4 %', '–']);

  const at = (minutes: number): LoadSample => ({ at: minutes * 60_000, host: null, desk: { cpu: minutes, memory: 0, parts: [], cores: 1, free: 0, total: 0 }, server: null });
  let history: LoadSample[] = [];
  for (let i = 0; i <= 20; i++) history = remember(history, at(i));
  expect(history.map((s) => s.desk!.cpu)).toEqual([6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20]);
  // L'horloge a reculé : rien ne doit revenir en arrière.
  expect(remember(history, at(12)).map((s) => s.desk!.cpu)).toEqual([6, 7, 8, 9, 10, 11, 12]);

  // Mesure absente, puis interruption trop longue : la courbe est coupée.
  const points = ([[0, 1], [2, 2], [4, null], [6, 3], [8, 4], [60, 5]] as const).map(([s, cpu]): LoadSample => ({ ...at(0), at: s * 1000, desk: { ...at(0).desk!, cpu } }));
  expect(curve(points, (s) => s.desk?.cpu, (t) => t / 1000, (v) => v)).toBe('M0.0 1.0L2.0 2.0M6.0 3.0L8.0 4.0M60.0 5.0');
  expect(curve(points, (s) => s.server?.cpu, Number, Number)).toBe('');
});
