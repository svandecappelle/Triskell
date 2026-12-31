import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readlinkSync } from 'node:fs';
import { dirname, join, WINDOWS } from '../src/main/paths';
import { beforeAll, expect, test as base, type TestContext } from 'vitest';
import { debugPlan, type DebugRequest, preflight } from '../src/main/debug';
import { Processes } from '../src/main/processes';
import { type Breakpoints, chosenExceptions, type ChosenExceptions, DapClient, type DebugState, describeRule, HIT_CONDITION } from '../src/shared/dap';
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

async function session(ctx: TestContext, root: string, req: Omit<DebugRequest, 'name'>, breakpoints: Breakpoints, exceptions?: ChosenExceptions) {
  const plan = debugPlan(root, { ...settings(), tools: { python: DEBUG_PYTHON ?? '' } }, { name: 'test', ...req });
  // Hors Electron, les adaptateurs internes tournent sous Node, et viennent de dist/.
  if (req.language === 'perl') plan.spec.args = [join(__dirname, '..', 'dist', 'perl-dap.js')];
  const early: any[] = [];
  let client: DapClient | undefined;
  const log = { output: '', states: [] as DebugState[], stops: 0, reason: '', text: '' as string | undefined, top: { line: 0, name: '', id: 0, file: '' }, frames: [] as any[] };
  const processes = new Processes((event, p) => {
    if (process.env.TRACE && event !== 'proc-exit') console.log('<', JSON.stringify(p).slice(0, 400));
    if (event === 'proc-message') client ? void client.receive(p.msg) : early.push(p.msg);
    if (event === 'proc-exit') client?.close();
  });
  track(ctx, processes);
  const id = await processes.start(plan.spec);
  client = new DapClient((m) => (process.env.TRACE && console.log('>', JSON.stringify(m).slice(0, 400)), processes.send(id, m)), breakpoints, {
    state: (s) => log.states.push(s),
    stopped: (frames, reason, text) => {
      log.frames = frames;
      log.top = { line: frames[0].line, name: frames[0].name, id: frames[0].id, file: frames[0].source?.path ?? '' };
      log.reason = reason;
      log.text = text;
      log.stops++;
    },
    output: (t) => (log.output += t),
    breakpoints: () => {},
  }, undefined, exceptions);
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
  /** Continue jusqu'à la fin ; rend ce que `note` dit de chaque arrêt, par défaut sa ligne. */
  const play = async (note: () => unknown = () => log.top.line) => {
    const seen: unknown[] = [];
    while (true) {
      await until(() => {
        if (failure) throw failure;
        return c.state === 'ended' || log.stops > seen.length;
      }, `arrêt ou fin, après ${JSON.stringify(seen)}`);
      if (log.stops === seen.length) return seen;
      seen.push(await note());
      await c.resume('continue');
    }
  };
  return { c, log, stop, vars, started, play, ended: () => until(() => c.state === 'ended', 'fin de session') };
}

test('points d’arrêt : passages acceptés, résumé, exceptions par défaut', () => {
  for (const ok of ['3', '==3', '>=3', '> 3', '<=3', '<3', '%3']) expect(HIT_CONDITION.test(ok), ok).toBe(true);
  for (const no of ['', '0', 'trois', '-1', '!=3', '3 fois', '=3', '%0']) expect(HIT_CONDITION.test(no), no).toBe(false);
  expect(describeRule({})).toBe('');
  expect(describeRule({ condition: 'n > 1', hitCondition: '%3', logMessage: 'n={n}' })).toBe('si n > 1 · passage %3 · écrit « n={n} »');
  expect(chosenExceptions(new Map(), 'perl')).toEqual(['uncaught']);
  // Aucune cochée n'est pas « pas encore choisi ».
  expect(chosenExceptions(new Map([['perl', []]]), 'perl')).toEqual([]);
  expect(chosenExceptions(new Map(), 'inconnu')).toEqual([]);
});

test('client DAP : règles transmises, exceptions que l’adaptateur propose, refus expliqué une fois', async () => {
  const sent: any[] = [];
  let output = '';
  const exceptions: ChosenExceptions = new Map([['python', ['raised', 'uncaught']]]);
  const breakpoints: Breakpoints = new Map([['/a/x.py', [{ line: 2, condition: 'n', hitCondition: '3', logMessage: 'm' }, { line: 5 }]]]);
  const client: DapClient = new DapClient((m: any) => {
    sent.push(m);
    const body = m.command === 'initialize' ? { exceptionBreakpointFilters: [{ filter: 'uncaught', label: '' }, { filter: 'autre', label: '', default: true }] }
      : m.command === 'setBreakpoints' ? { breakpoints: [{ verified: false, message: 'message illisible' }, { verified: true, line: 6 }] } : {};
    queueMicrotask(() => void client.receive({ type: 'response', request_seq: m.seq, success: true, body }));
  }, breakpoints, { state: () => {}, stopped: () => {}, output: (t) => (output += t), breakpoints: () => {} }, undefined, exceptions);
  const filters = () => sent.filter((m) => m.command === 'setExceptionBreakpoints').map((m) => m.arguments.filters);
  // Avant que l'adaptateur soit prêt, rien ne part.
  await client.syncExceptions();
  expect(sent).toEqual([]);
  await client.start('python', { request: 'launch' });
  await client.receive({ type: 'event', event: 'initialized' });
  expect(sent.find((m) => m.command === 'setBreakpoints').arguments.breakpoints).toEqual([{ line: 2, condition: 'n', hitCondition: '3', logMessage: 'm' }, { line: 5 }]);
  expect(filters()).toEqual([['uncaught']]);
  exceptions.set('python', []);
  await client.syncExceptions();
  expect(filters()).toEqual([['uncaught'], []]);
  await client.syncBreakpoints('/a/x.py');
  expect(output.match(/x\.py:2 : message illisible/g)).toHaveLength(1);
  expect(breakpoints.get('/a/x.py')!.map((b) => [b.line, b.verified])).toEqual([[2, false], [6, true]]);
  client.close();
});

testIf(PERL)('Perl : passages comptés, messages sans arrêt, première ligne comprise', async (ctx) => {
  const { writeFileSync } = await import('node:fs');
  const root = project();
  const file = join(root, 'tours.pl');
  writeFileSync(file, 'use strict;\nuse warnings;\nmy @liste = (4, 5);\nfor my $i (1 .. 8) {\n    my $r = $i * 2;\n    print "tour $i\\n";\n}\nprint "fin\\n";\n');
  const run = (list: Breakpoints extends Map<string, infer L> ? L : never) => session(ctx, root, { language: 'perl', program: 'tours.pl' }, new Map([[file, list]]));
  const a = await run([{ line: 5, hitCondition: '3' }, { line: 6, hitCondition: '%4' }, { line: 8, hitCondition: '2' }]);
  expect(await a.play(async () => `${a.log.top.line} i=${(await a.vars()).$i.value}`)).toEqual(['5 i=3', '6 i=4', '6 i=8']);
  // Seuls comptent les passages où la condition est vraie, même si les points d'arrêt sont renvoyés en route.
  const b = await run([{ line: 6, condition: '$i > 2', hitCondition: '>=5' }, { line: 5, condition: '$i == 4' }]);
  expect(await b.play(async () => {
    await b.c.syncBreakpoints(file);
    return `${b.log.top.line} i=${(await b.vars()).$i.value}`;
  })).toEqual(['5 i=4', '6 i=7', '6 i=8']);
  // La première ligne, où perl s'arrête de lui-même, suit les mêmes règles.
  const c = await run([
    { line: 3, logMessage: 'première {1 + 1}' },
    { line: 5, condition: '$i == 2', logMessage: "l'appel {$i} : {@liste} {\\@liste} {undef} {{a => 1}->{a}} \\ accolade }" },
    { line: 6, hitCondition: '8', logMessage: 'faute {die "aïe"} puis {$r}' },
  ]);
  expect(await c.play()).toEqual([]);
  expect(c.log.output).toContain('première 2\n');
  expect(c.log.output).toContain("l'appel 2 : 4 5 (2 éléments) undef 1 \\ accolade }\n");
  expect(c.log.output.match(/l'appel/g)).toHaveLength(1);
  expect(c.log.output).toContain('faute <aïe> puis 16\n');
  const d = await run([{ line: 3, hitCondition: '2' }]);
  expect(await d.play()).toEqual([]);
});

testIf(PERL)('Perl : arrêt sur les exceptions, toutes, fatales ou aucune, changé en route', async (ctx) => {
  const { writeFileSync } = await import('node:fs');
  const root = project();
  const file = join(root, 'erreurs.pl');
  writeFileSync(file, 'use strict;\nuse warnings;\nuse Carp;\nsub g {\n    my $ici = "la";\n    die "attrapee\\n";\n}\nsub h { croak "croquee" }\neval { g() };\neval { h() };\nprint "suite\\n";\nmy $z = 0;\nmy $k = 1 / $z;\n');
  const run = (chosen?: string[], list: { line: number }[] = []) =>
    session(ctx, root, { language: 'perl', program: 'erreurs.pl' }, new Map([[file, list]]), new Map(chosen ? [['perl', chosen]] : []));
  const all = await run(['die']);
  await all.stop(1);
  expect(all.log).toMatchObject({ reason: 'exception', text: 'attrapee', top: { name: 'main::g', line: 6, file } });
  expect((await all.vars()).$ici.value).toBe("'la'");
  expect((await all.c.evaluate('"$ici !"', 1)).result).toBe("'la !'");
  // Une erreur dans une expression n'arrête rien de plus.
  await expect(all.c.evaluate('die "console"', 1)).rejects.toThrow('console');
  await all.c.resume('continue');
  await all.stop(2);
  expect(all.log.text).toMatch(/^croquee at /);
  // « croak » vient de Carp : la ligne montrée est celle qui l'appelle.
  expect(all.log.frames.find((f) => f.presentationHint !== 'subtle')).toMatchObject({ name: 'main::h', line: 8 });
  await all.c.resume('continue');
  await all.stop(3);
  expect(all.log).toMatchObject({ text: expect.stringMatching(/^Illegal division by zero/), top: { line: 13 } });
  await all.c.resume('continue');
  await all.ended();
  // Par défaut : seulement celle qui arrête le programme.
  const fatal = await run();
  expect(await fatal.play(() => `${fatal.log.reason} ${fatal.log.top.line}`)).toEqual(['exception 13']);
  const none = await run([]);
  expect(await none.play()).toEqual([]);
  expect(none.log.output).toContain('Illegal division by zero');
  const exceptions: ChosenExceptions = new Map([['perl', ['die', 'uncaught']]]);
  const changed = await session(ctx, root, { language: 'perl', program: 'erreurs.pl' }, new Map([[file, [{ line: 11 }]]]), exceptions);
  expect(await changed.play(async () => {
    if (changed.log.top.line === 11) {
      exceptions.set('perl', []);
      await changed.c.syncExceptions();
    }
    return changed.log.reason;
  })).toEqual(['exception', 'exception', 'breakpoint']);
});

testIf(has('debugpy') && DEBUG_PYTHON)('Python : passages comptés, messages, exceptions au choix', async (ctx) => {
  const { writeFileSync } = await import('node:fs');
  const root = project();
  const file = join(root, 'tours.py');
  writeFileSync(file, 'for i in range(1, 9):\n    r = i * 2\n    print("tour", i)\ntry:\n    raise ValueError("attrapee")\nexcept ValueError:\n    pass\nraise KeyError("fin")\n');
  const run = (chosen: string[] | undefined, list: Breakpoints extends Map<string, infer L> ? L : never) =>
    session(ctx, root, { language: 'python', program: file }, new Map([[file, list]]), new Map(chosen ? [['python', chosen]] : []));
  const [a, b] = await Promise.all([
    run([], [{ line: 2, hitCondition: '3' }, { line: 3, hitCondition: '%4' }, { line: 7, logMessage: 'i vaut {i}, r vaut {r}' }]),
    run(['raised'], []),
  ]);
  const [stops, raised] = await Promise.all([
    a.play(async () => `${a.log.top.line} i=${(await a.vars()).i.value}`),
    b.play(() => `${b.log.reason} ${b.log.top.line} ${b.log.text}`),
  ]);
  expect(stops).toEqual(['2 i=3', '3 i=4', '3 i=8']);
  expect(a.log.output).toContain('i vaut 8, r vaut 16');
  expect(raised[0]).toMatch(/^exception 5 .*ValueError/);
  expect(raised.at(-1)).toMatch(/^exception 8 .*KeyError/);
  const fatal = await run(undefined, []);
  expect((await fatal.play()).every((line) => line === 8)).toBe(true);
  expect(fatal.log.stops).toBeGreaterThan(0);
});

testIf(has('dlv'))('Go : passages comptés, message, panic au choix (Delve)', async (ctx) => {
  const { writeFileSync } = await import('node:fs');
  const root = project();
  const file = join(root, 'main.go');
  writeFileSync(file, 'package main\n\nimport "fmt"\n\nfunc main() {\n\tfor i := 1; i < 9; i++ {\n\t\tr := i * 2\n\t\tfmt.Println("tour", i, r)\n\t}\n\tvar m map[string]int\n\tm["a"] = 1\n}\n');
  const run = (chosen: string[] | undefined, list: Breakpoints extends Map<string, infer L> ? L : never) =>
    session(ctx, root, { language: 'go', program: file }, new Map([[file, list]]), new Map(chosen ? [['go', chosen]] : []));
  const a = await run([], [{ line: 7, hitCondition: '3' }, { line: 8, condition: 'i > 6', logMessage: 'i vaut {i}' }]);
  expect(await a.play(async () => `${a.log.top.line} i=${(await a.vars()).i.value}`)).toEqual(['7 i=3']);
  expect(a.log.output.match(/i vaut \d/g)).toEqual(['i vaut 7', 'i vaut 8']);
  const b = await run(undefined, []);
  expect(await b.play(() => b.log.reason)).toEqual(['exception']);
});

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
