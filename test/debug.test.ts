import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readlinkSync } from 'node:fs';
import { dirname, join, WINDOWS } from '../src/main/paths';
import { beforeAll, expect, test as base, type TestContext } from 'vitest';
import { debugPlan, type DebugRequest, preflight } from '../src/main/debug';
import { Processes } from '../src/main/processes';
import { type Breakpoints, DapClient, type DebugState } from '../src/shared/dap';
import { DEBUG_PYTHON, has, PERL, project, PYTEST_PATH, script, settings, sh, sleep, until } from './fixture';

// Sessions indépendantes : lancées ensemble, chacune arrête ses propres processus.
const test = base.concurrent;
const testIf = (ok: unknown) => (ok ? base.concurrent : base.skip);
const track = (ctx: TestContext, p: Processes) => ctx.onTestFinished(() => p.stopAll());

// Delve compile sans optimisation, bibliothèque standard comprise : plus de 30 s sur une machine neuve. Fait une fois, hors des délais des tests.
beforeAll(() => {
  if (!has('dlv')) return;
  const root = project();
  const out = join(root, 'essai');
  sh(root, 'go', 'build', '-gcflags=all=-N -l', '-o', out, '.');
  sh(root, 'go', 'test', '-c', '-gcflags=all=-N -l', '-o', out, '.');
}, 180_000);

async function session(ctx: TestContext, root: string, req: Omit<DebugRequest, 'name'>, breakpoints: Breakpoints) {
  const plan = debugPlan(root, { ...settings(), tools: { python: DEBUG_PYTHON ?? '' } }, { name: 'test', ...req });
  // Hors Electron, les adaptateurs internes tournent sous Node, et viennent de dist/.
  if (req.language === 'perl') plan.spec.args = [join(__dirname, '..', 'dist', 'perl-dap.js')];
  const early: any[] = [];
  let client: DapClient | undefined;
  const log = { output: '', states: [] as DebugState[], stops: 0, reason: '', top: { line: 0, name: '', id: 0, file: '' }, frames: [] as any[] };
  const processes = new Processes((event, p) => {
    if (process.env.TRACE && event !== 'proc-exit') console.log('<', JSON.stringify(p).slice(0, 400));
    if (event === 'proc-message') client ? void client.receive(p.msg) : early.push(p.msg);
    if (event === 'proc-exit') client?.close();
  });
  track(ctx, processes);
  const id = await processes.start(plan.spec);
  client = new DapClient((m) => (process.env.TRACE && console.log('>', JSON.stringify(m).slice(0, 400)), processes.send(id, m)), breakpoints, {
    state: (s) => log.states.push(s),
    stopped: (frames, reason) => {
      log.frames = frames;
      log.top = { line: frames[0].line, name: frames[0].name, id: frames[0].id, file: frames[0].source?.path ?? '' };
      log.reason = reason;
      log.stops++;
    },
    output: (t) => (log.output += t),
    breakpoints: () => {},
  });
  early.forEach((m) => void client!.receive(m));
  const c = client;
  const started = c.start(plan.adapter, plan.launch);
  let failure: Error | undefined;
  started.catch((e) => (failure = e));
  const stop = (n: number) =>
    until(() => {
      if (failure) throw failure;
      return log.stops >= n;
    }, `arrêt n° ${n}`);
  const vars = async (frame = log.top.id, scope = 0) => {
    const list = await c.variables((await c.scopes(frame))[scope].variablesReference);
    return Object.fromEntries(list.map((v) => [v.name, v]));
  };
  return { c, log, stop, vars, started, ended: () => until(() => c.state === 'ended', 'fin de session') };
}

testIf(PERL)('Perl : module chargé tard, condition, variables, pile, pas à pas, évaluation', async (ctx) => {
  const root = project();
  const calc = join(root, 'lib', 'Calc.pm');
  const late = join(root, 'lib', 'Late.pm');
  const main = join(root, 'main.pl');
  const bps: Breakpoints = new Map([
    [calc, [{ line: 9, condition: '$x == 3' }]],
    [late, [{ line: 7 }]],
    [main, [{ line: 15 }, { line: 400 }]],
  ]);
  const { c, log, stop, vars, ended } = await session(ctx, root, { language: 'perl', program: 'main.pl' }, bps);
  await stop(1);
  expect(log.top).toMatchObject({ line: 9, name: 'Calc::add', file: calc });
  expect(log.frames[1]).toMatchObject({ line: 9, name: 'main', source: { path: main } });
  const v = await vars();
  expect(v.$x.value).toBe('3');
  expect(v.$sum.value).toBe('13');
  const info = Object.fromEntries((await c.variables(v['%info'].variablesReference)).map((x) => [x.name, x]));
  expect(info.name.value).toBe("'calc'");
  const list = await c.variables(info.list.variablesReference);
  expect((await c.variables(list[2].variablesReference))[0]).toMatchObject({ name: 'deep', value: "'é'" });
  const outer = await vars(2);
  expect(outer.$i.value).toBe('3');
  expect(outer.$label.value).toBe("'perl'");
  expect(outer.$f).toBeUndefined();
  expect((await c.evaluate('$sum * 2 + scalar(@{$info{list}})', 1)).result).toBe('29');
  await expect(c.evaluate('$sum +', 1)).rejects.toThrow('syntax error');
  await expect(c.evaluate('die "boum"', 1)).rejects.toThrow('boum');
  await c.resume('stepOut');
  await stop(2);
  expect(log.top.name).toBe('main');
  await c.resume('next');
  await stop(3);
  // Retiré et ajouté pendant un arrêt.
  bps.set(calc, []);
  await c.syncBreakpoints(calc);
  await c.resume('continue');
  await stop(4);
  expect(log.top).toMatchObject({ line: 7, name: 'Late::hello', file: late });
  await c.resume('continue');
  await stop(5);
  expect(log.top.line).toBe(15);
  expect((await vars()).$inner.value).toBe('21');
  expect(bps.get(main)!.map((b) => b.verified)).toEqual([true, false]);
  await c.resume('continue');
  await ended();
  expect(log.output).toContain('perl 13');
  expect(log.output).toContain('fin');
  expect(log.output).toContain('code 0');
});

testIf(PERL)('Perl : arrêt sur la première ligne, erreur de syntaxe, pause d’une boucle infinie', async (ctx) => {
  const { writeFileSync } = await import('node:fs');
  const root = project();
  writeFileSync(join(root, 'boucle.pl'), 'my $n = 0;\nwhile (1) {\n    $n++;\n}\n');
  writeFileSync(join(root, 'faux.pl'), 'my $x = ;\n');
  const a = await session(ctx, root, { language: 'perl', program: 'boucle.pl' }, new Map([[join(root, 'boucle.pl'), [{ line: 1 }]]]));
  await a.stop(1);
  expect(a.log.top.line).toBe(1);
  await a.c.resume('continue');
  await sleep(200);
  if (WINDOWS) await expect(a.c.pause()).rejects.toThrow('Pause impossible en Perl sous Windows');
  else {
    await a.c.pause();
    await a.stop(2);
    expect(a.log.reason).toBe('pause');
    expect(Number((await a.vars()).$n.value)).toBeGreaterThan(0);
  }
  await a.c.stop();
  const b = await session(ctx, root, { language: 'perl', program: 'faux.pl' }, new Map());
  await expect(b.started).rejects.toThrow('syntax error');
});

testIf(has('debugpy') && DEBUG_PYTHON)('Python : arrêt conditionnel, variables, évaluation, fin', async (ctx) => {
  const root = project();
  const file = join(root, 'app.py');
  const s = await session(ctx, root, { language: 'python', program: file }, new Map([[file, [{ line: 6, condition: 'total == 5' }]]]));
  await s.stop(1);
  expect(s.log.top).toMatchObject({ line: 6, name: 'add' });
  expect((await s.vars()).total.value).toBe('5');
  expect((await s.c.evaluate('a * 10', s.log.top.id)).result).toBe('20');
  await s.c.resume('continue');
  await s.ended();
  expect(s.log.output).toContain('py 5');
});

testIf(has('debugpy') && DEBUG_PYTHON && PYTEST_PATH)('Python : débogage d’un test pytest', async (ctx) => {
  const root = project();
  const file = join(root, 'test_app.py');
  const s = await session(ctx, root, { language: 'python', program: file, test: 'test_app.py::test_ok', env: { PYTHONPATH: PYTEST_PATH } }, new Map([[file, [{ line: 6 }]]]));
  await s.stop(1);
  expect(s.log.top.name).toBe('test_ok');
  await s.c.stop();
});

testIf(has('dlv'))('Go : arrêt, variables, fin (Delve)', async (ctx) => {
  const root = project();
  const file = join(root, 'main.go');
  const s = await session(ctx, root, { language: 'go', program: file }, new Map([[file, [{ line: 7 }]]]));
  await s.stop(1);
  expect((await s.vars()).sum.value).toBe('5');
  await s.c.resume('continue');
  await s.ended();
});

for (const when of ['pendant la compilation', 'pendant le test', 'Delve tué'] as const) {
  testIf(has('dlv'))(`Go : aucun exécutable laissé dans le projet, arrêt ${when}`, async (ctx) => {
    const root = project();
    const before = readdirSync(root).sort();
    const plan = debugPlan(root, settings(), { name: 'test', language: 'go', program: join(root, 'main_test.go'), test: '.' });
    const messages: any[] = [];
    let over = false;
    const processes = new Processes((event, p) => {
      if (event === 'proc-message') messages.push(p.msg);
      if (event === 'proc-exit') over = true;
    });
    track(ctx, processes);
    const id = await processes.start(plan.spec);
    processes.send(id, { seq: 1, type: 'request', command: 'initialize', arguments: { adapterID: 'go' } });
    processes.send(id, { seq: 2, type: 'request', command: 'launch', arguments: plan.launch });
    // « initialized » : le programme est compilé et prêt.
    if (when === 'pendant la compilation') await sleep(100);
    else await until(() => messages.some((m) => m.event === 'initialized') && existsSync(plan.launch.output as string), 'programme prêt', 30_000);
    if (when === 'Delve tué') {
      const children = execFileSync('ps', ['-o', 'pid=', '--ppid', String(process.pid)], { encoding: 'utf8' }).split('\n').map(Number).filter(Boolean);
      process.kill(children.find((pid) => existsSync(`/proc/${pid}/cwd`) && readlinkSync(`/proc/${pid}/cwd`) === root)!, 'SIGKILL');
    } else processes.stop(id);
    await until(() => over && !existsSync(dirname(plan.launch.output as string)), 'dossier effacé');
    // Une compilation orpheline peut encore finir.
    await sleep(1500);
    expect(readdirSync(root).sort()).toEqual(before);
    expect(existsSync(dirname(plan.launch.output as string))).toBe(false);
  });
}

test('Python sans ctypes : refus expliqué au lieu d’un blocage', async () => {
  const fake = script(join(project(), 'python'), 'echo "ModuleNotFoundError: No module named \'_ctypes\'" >&2\nexit 1');
  const plan = { adapter: 'python', spec: { command: '', args: [], cwd: '/' }, launch: { python: [fake] } };
  await expect(preflight(plan)).rejects.toThrow('libffi-dev');
});

test('transport TCP, comme Delve l’annonce', async (ctx) => {
  const messages: any[] = [];
  const p = new Processes((e, m) => e === 'proc-message' && messages.push(m.msg));
  track(ctx, p);
  const echo = `const s=require('net').createServer(c=>c.pipe(c)).listen(0,'127.0.0.1',()=>console.log('DAP server listening at: 127.0.0.1:'+s.address().port))`;
  const tcp = /listening at: ([\d.]+):(\d+)/;
  const id = await p.start({ command: process.execPath, args: ['-e', echo], cwd: '/', tcp });
  p.send(id, { seq: 1 });
  await until(() => messages.length, 'écho');
  expect(messages).toEqual([{ seq: 1 }]);
  await expect(p.start({ command: process.execPath, args: ['-e', 'console.log("panne");process.exit(1)'], cwd: '/', tcp })).rejects.toThrow('panne');
  await expect(p.start({ command: '/inexistant', args: [], cwd: '/' })).rejects.toThrow('ENOENT');
});
