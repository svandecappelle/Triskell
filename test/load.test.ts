import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { expect, test } from 'vitest';
import { LoadMeter } from '../src/main/load';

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
  const first = meter.read(programs)!;
  expect(first.cpu).toBeNull();
  await delay(700);
  const load = meter.read(programs)!;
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
  expect(meter.read(programs)!.parts.map((p) => p.label)).not.toContain('gopls');
});
