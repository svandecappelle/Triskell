import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { type AddressInfo, createServer } from 'node:net';
import type { CoverageReport, Settings, Task, TestEvent, TestItem, TestPurpose, TestState } from '../shared/types';
import { fillCommand, functionName, plain, testCommand, wholeFile } from '../shared/test-command';
import { isTestFile, testLines } from '../shared/test-lines';
import { Coverage } from './coverage';
import { perlIncludes } from './debug';
import { exec, lines } from './exec';
import { allFiles, pytestPatterns } from './files';
import { basename, delimiter, dirname, join, relative, slash, tmpdir, WINDOWS } from './paths';
import { taskStyle } from './shells';
import { spawn, stopTree } from './spawn';
import { resolveTool } from './tools';
import { tr } from '../shared/i18n';

export const testId = (language: string, target: string, name = '') => `${language}\0${target}\0${name}`;
type Emit = (event: TestEvent) => void;

export class TestRunner {
  private abort?: AbortController;
  private last: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly root: string,
    private readonly settings: () => Settings,
    private readonly resources: string,
    private readonly send: Emit,
    /** Ce programme tourne sur le serveur d'un dossier ouvert en SSH. */
    private readonly remote = false,
  ) {}

  private readonly running = new Set<string>();
  private signal?: AbortSignal;
  private emit(event: TestEvent): void {
    // Arrêté, un programme peut encore annoncer des échecs, qui n'en sont pas.
    if (this.signal?.aborted && event.state !== 'unknown') return;
    if (event.state === 'running') this.running.add(event.id);
    else this.running.delete(event.id);
    this.send(event);
  }

  private tool(id: string): string {
    const path = resolveTool(id, this.settings(), this.root);
    if (!path) throw new Error(tr`${id} est introuvable`);
    return path;
  }

  async discover(): Promise<{ items: TestItem[]; errors: string[] }> {
    const files = await allFiles(this.root);
    const errors: string[] = [];
    const guard = (p: Promise<TestItem[]>) =>
      p.catch((e) => {
        errors.push((e as Error).message);
        return [] as TestItem[];
      });
    const found = await Promise.all([guard(this.discoverGo(files)), guard(this.discoverPython(files, errors)), guard(this.discoverPerl(files))]);
    return { items: found.flat(), errors };
  }

  /** Lecture du source : immédiate, et fonctionne même si le paquet ne compile pas. */
  private async discoverGo(files: string[]): Promise<TestItem[]> {
    const packages = new Map<string, TestItem[]>();
    const first = new Map<string, string>();
    for (const file of files.filter((f) => f.endsWith('_test.go'))) {
      const dir = dirname(file);
      if (!packages.has(dir)) packages.set(dir, []);
      if (!first.has(dir)) first.set(dir, file);
      for (const { name } of testLines('go', await readFile(file, 'utf8'))) {
        if (name) packages.get(dir)!.push({ id: testId('go', dir, name), language: 'go', target: dir, name, file });
      }
    }
    return [...packages].flatMap(([dir, tests]) => [{ id: testId('go', dir), language: 'go' as const, target: dir, name: '', file: first.get(dir) }, ...tests]);
  }

  /** Par pytest, qui connaît chaque cas ; par le source si une commande le remplace, ou pour ce qu'il n'a pas pu charger. */
  private async discoverPython(files: string[], errors: string[]): Promise<TestItem[]> {
    const patterns = await pytestPatterns(this.root);
    const own = files.filter((f) => isTestFile('python', f, patterns));
    if (!own.length) return [];
    // La commande a son propre environnement : celui d'ici n'a peut-être ni pytest ni les modules du projet.
    if (testCommand(this.settings(), 'python', this.remote)) return pythonSource(own);
    const items = new Map<string, TestItem[]>();
    const problems: { node: string; reason: string }[] = [];
    let python = '';
    let failure = '';
    try {
      python = this.tool('python');
      const run = await this.pytest(['--collect-only', '-q'], (e) => {
        if (e.state) return void problems.push({ node: e.node, reason: reasonOf(e.output) });
        const path = slash(e.path);
        if (!items.has(path)) items.set(path, [{ id: testId('python', path), language: 'python', target: path, name: '' }]);
        const name = e.node.slice(e.node.indexOf('::') + 2);
        items.get(path)!.push({ id: testId('python', path, name), language: 'python', target: path, name });
      });
      if (!items.size && !problems.length && run.code !== 5) failure = lastLines(run.stderr.trim() ? run.stderr : run.stdout) || tr`pytest a échoué`;
    } catch (e) {
      failure = (e as Error).message;
    }
    if (!failure && !problems.length) return [...items.values()].flat();
    // Un même module manquant touche souvent beaucoup de fichiers : une seule ligne pour tous.
    const reasons = [...Map.groupBy(problems, (p) => p.reason)].map(([reason, all]) => {
      const names = all.slice(0, 3).map((p) => p.node || '.').join(', ');
      return `${all.length > 3 ? tr`${names} et ${all.length - 3} autre(s)` : names} : ${reason}`;
    });
    errors.push([python ? tr`pytest n’a pas pu charger tous les tests, avec ${python} :` : '', failure, ...reasons].filter(Boolean).join('\n'));
    const failed = problems.map((p) => join(this.root, p.node.split('::')[0]));
    const missing = own.filter((f) => !items.has(f) && (failure || failed.some((p) => f === p || f.startsWith(`${p.replace(/\/$/, '')}/`))));
    return [...[...items.values()].flat(), ...(await pythonSource(missing))];
  }

  private async discoverPerl(files: string[]): Promise<TestItem[]> {
    return files.filter((f) => f.endsWith('.t')).sort().map((f) => ({ id: testId('perl', f), language: 'perl', target: f, name: '' }));
  }

  private async pytest(args: string[], onEvent: (e: any) => void, signal?: AbortSignal, cover?: Coverage) {
    const feed = lines((l) => {
      if (!l) return;
      const event = JSON.parse(l);
      if ('coverage' in event) cover?.python(event.coverage);
      else onEvent(event);
    });
    // Les événements ont leur propre canal, à l'abri de ce que les tests affichent : un descripteur, ou sous Windows, où le lanceur de Python peut ne pas le transmettre, un tube nommé.
    const pipe = WINDOWS ? await eventPipe(feed) : undefined;
    try {
      return await new Promise<{ code: number; stdout: string; stderr: string }>((resolve, reject) => {
        const child = spawn(this.tool('python'), ['-m', 'pytest', '-p', 'triskell_pytest', '--rootdir', this.root, ...args], {
          cwd: this.root,
          env: {
            ...process.env, ...(pipe ? { TRISKELL_PIPE: pipe.path, PYTHONIOENCODING: 'utf-8' } : { TRISKELL_FD: '3' }), TRISKELL_COVER: cover ? this.root : '',
            PYTHONPATH: [this.resources, process.env.PYTHONPATH].filter(Boolean).join(delimiter),
          },
          stdio: ['ignore', 'pipe', 'pipe', ...(pipe ? [] : ['pipe' as const])],
        });
        const stop = () => stopTree(child);
        signal?.addEventListener('abort', stop, { once: true });
        if (signal?.aborted) stop();
        let stdout = '';
        let stderr = '';
        child.stdout!.setEncoding('utf8').on('data', (d) => (stdout += d));
        child.stderr!.setEncoding('utf8').on('data', (d) => (stderr += d));
        if (!pipe) (child.stdio[3] as NodeJS.ReadableStream).setEncoding('utf8').on('data', feed);
        child.on('error', reject);
        child.on('close', async (code) => {
          signal?.removeEventListener('abort', stop);
          await pipe?.done();
          resolve({ code: signal?.aborted ? -1 : (code ?? -1), stdout, stderr });
        });
      });
    } finally {
      pipe?.close();
    }
  }

  /** `coverage` : mesurer les lignes atteintes ; « all » quand `items` contient tous les tests du projet. */
  run(items: TestItem[], coverage?: 'some' | 'all'): Promise<CoverageReport | undefined> {
    this.stop();
    const { signal } = (this.abort = new AbortController());
    // Le lancement arrêté finit d'abord : ses derniers résultats ne doivent pas recouvrir les nouveaux.
    const run = this.last.then(() => this.execute(items, coverage, signal));
    this.last = run.catch(() => {});
    return run;
  }

  private async execute(items: TestItem[], coverage: 'some' | 'all' | undefined, signal: AbortSignal): Promise<CoverageReport | undefined> {
    this.signal = signal;
    const cover = coverage && new Coverage(this.root);
    const groups = Map.groupBy(items, (i) => testId(i.language, i.target));
    for (const group of groups.values()) {
      if (signal.aborted) break;
      const { language, target } = group[0];
      const names = group.some((i) => !i.name) ? [] : group.map((i) => i.name);
      const whole = testId(language, target);
      for (const i of group) this.emit({ id: i.id, state: 'running' });
      try {
        const state = await this[language](target, names, signal, cover);
        if (!names.length) {
          this.emit({ id: whole, ...state });
          // Sans nouvelles d'un test : le paquet ou le fichier n'a pas pu être chargé, ou le test a été écarté.
          for (const i of group) if (this.running.has(i.id)) this.emit({ id: i.id, state: state.state === 'failed' ? 'failed' : 'skipped', output: state.output });
        }
      } catch (e) {
        for (const i of group) this.emit({ id: i.id, state: 'failed', output: (e as Error).message });
      }
      // Un test déjà fini garde son résultat, même si le programme qui l'a lancé tournait encore.
      if (signal.aborted) for (const id of [...this.running]) this.emit({ id, state: 'unknown' });
    }
    // Interrompue, la mesure serait trompeuse.
    if (cover && !signal.aborted) return cover.report(items, coverage === 'all' ? await allFiles(this.root) : undefined);
  }

  stop(): void {
    this.abort?.abort();
  }

  private async go(dir: string, names: string[], signal: AbortSignal, cover?: Coverage): Promise<Omit<TestEvent, 'id'>> {
    return withTemp(cover, async (temp) => {
      const profile = temp && join(temp, 'profil');
      const result = await this.goTest(dir, names, signal, profile ? [`-coverprofile=${profile}`] : []);
      if (profile) await cover!.go(dir, profile);
      return result;
    });
  }

  private async goTest(dir: string, names: string[], signal: AbortSignal, more: string[]): Promise<Omit<TestEvent, 'id'>> {
    const output = new Map<string, string>();
    let all = '';
    const seen = new Set<string>();
    const args = ['test', '-json', ...more, ...(names.length ? ['-run', `^(${names.join('|')})$`] : []), '.'];
    const r = await exec(this.tool('go'), args, {
      cwd: dir,
      signal,
      onStdout: lines((line) => {
        let e: any;
        try {
          e = JSON.parse(line);
        } catch {
          all += `${line}\n`;
          return;
        }
        if (e.Output) {
          all += e.Output;
          // La sortie d'un sous-test est rattachée au test parent.
          const top = e.Test?.split('/')[0];
          if (top) output.set(top, (output.get(top) ?? '') + e.Output);
        }
        const state = ({ run: 'running', pass: 'passed', fail: 'failed', skip: 'skipped' } as Record<string, TestState>)[e.Action];
        if (!state || !e.Test || e.Test.includes('/')) return;
        if (state !== 'running') seen.add(e.Test);
        this.emit({ id: testId('go', dir, e.Test), state, ms: Math.round((e.Elapsed ?? 0) * 1000), output: output.get(e.Test) });
      }),
    });
    // Pas lancé : le paquet ne compile pas, ou Go a écarté ce test (exemple sans « // Output: », autre plateforme).
    for (const n of names) if (!seen.has(n)) this.emit({ id: testId('go', dir, n), state: r.code !== 0 ? 'failed' : 'skipped', output: all + r.stderr });
    return { state: r.code === 0 ? 'passed' : 'failed', output: all + r.stderr };
  }

  private async python(file: string, names: string[], signal: AbortSignal, cover?: Coverage): Promise<Omit<TestEvent, 'id'>> {
    const rel = relative(this.root, file);
    let reported = 0;
    const r = await this.pytest(
      names.length ? names.map((n) => `${rel}::${n}`) : [rel],
      (e) => {
        const at = e.node.indexOf('::');
        if (at < 0) return;
        reported++;
        this.emit({ id: testId('python', file, e.node.slice(at + 2)), state: e.state, ms: e.ms, output: e.output });
      },
      signal,
      cover,
    );
    if (!reported && r.code !== 0) for (const n of names) this.emit({ id: testId('python', file, n), state: 'failed', output: r.stdout + r.stderr });
    return { state: r.code === 0 ? 'passed' : r.code === 5 ? 'skipped' : 'failed', output: r.stdout + r.stderr };
  }

  private async perl(file: string, _names: string[], signal: AbortSignal, cover?: Coverage): Promise<Omit<TestEvent, 'id'>> {
    const started = Date.now();
    const includes = perlIncludes(this.root, this.settings()).flatMap((p) => ['-I', p]);
    const blib = existsSync(join(this.root, 'blib')) ? ['-b'] : [];
    const r = await withTemp(cover, async (temp) => {
      const env = temp && {
        TRISKELL_COVER: temp,
        PERL5LIB: [join(this.resources, 'perl'), process.env.PERL5LIB].filter(Boolean).join(delimiter),
        HARNESS_PERL_SWITCHES: [process.env.HARNESS_PERL_SWITCHES, '-d:TriskellCover'].filter(Boolean).join(' '),
      };
      const result = await exec(this.tool('prove'), ['-v', '--nocolor', ...blib, ...includes, relative(this.root, file)], { cwd: this.root, signal, env: env || {} });
      if (temp) await cover!.perl(temp);
      return result;
    });
    const skipped = /\.\. skipped/.test(r.stdout);
    return { state: r.code !== 0 ? 'failed' : skipped ? 'skipped' : 'passed', ms: Date.now() - started, output: r.stdout + r.stderr };
  }
}

/** Tube nommé de Windows : le programme lancé l'ouvre comme un fichier. */
async function eventPipe(onText: (text: string) => void): Promise<{ path: string; done(): Promise<void>; close(): void }> {
  const path = `\\\\.\\pipe\\triskell-${randomUUID()}`;
  const open = new Set<Promise<void>>();
  const server = createServer((socket) => {
    open.add(new Promise((resolve) => socket.on('close', () => resolve())));
    socket.on('error', () => {});
    socket.setEncoding('utf8').on('data', onText);
  });
  await new Promise<void>((resolve, reject) => server.once('error', reject).listen(path, resolve));
  // Tout ce qui a été écrit doit être lu avant de rendre les résultats.
  return { path, done: async () => void (await Promise.all(open)), close: () => void server.close() };
}

/** Dossier d'où partent les commandes Go : le dossier ouvert s'il est un module, sinon le module qui contient `dir`. */
function goBase(root: string, dir: string): string {
  if (['go.mod', 'go.work'].some((f) => existsSync(join(root, f)))) return root;
  for (let d = dir; d.startsWith(`${root}/`); d = dirname(d)) if (existsSync(join(d, 'go.mod'))) return d;
  return root;
}
const moduleName = async (dir: string) => /^module\s+"?([^\s"]+)/m.exec(await readFile(join(dir, 'go.mod'), 'utf8').catch(() => ''))?.[1];
/** Chemin d'import d'un dossier, tel que `go test` l'affiche. */
async function importPath(dir: string): Promise<string | undefined> {
  for (let d = dir; ; d = dirname(d)) {
    const module = await moduleName(d);
    if (module) return [module, relative(d, dir)].filter(Boolean).join('/');
    if (dirname(d) === d) return;
  }
}
const goModules = async (root: string) =>
  (await Promise.all((await allFiles(root)).filter((f) => basename(f) === 'go.mod').map(async (f) => ({ dir: dirname(f), path: (await moduleName(dirname(f))) ?? '' })))).filter((m) => m.path);

/** Profils demandés à une commande, avec l'heure de son lancement. */
const profiles = new Map<string, number>();
const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = createServer().once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => resolve(port));
    });
  });

export interface CommandTask {
  task: Task;
  /** Relie les noms affichés par la commande aux cibles. */
  targets: Record<string, string>;
  port?: number;
  profile?: string;
}

/** Tâche qui lance la commande de l'utilisateur pour des tests d'une même cible, ou pour tous (`all`). */
export async function testTask(root: string, settings: Settings, items: TestItem[], all: boolean, remote = false, purpose: TestPurpose = 'run'): Promise<CommandTask> {
  const { language, target, file = target } = items[0];
  // Plusieurs tests Go d'un paquet, sans le paquet lui-même : une seule commande pour tous.
  const several = language === 'go' && !!items[0].name && items.length > 1;
  const name = several ? `(${items.map((i) => i.name).join('|')})` : items[0].name;
  const config = testCommand(settings, language, remote, purpose);
  const command = all ? config?.all : config?.command;
  const key = `testCommands.${language}${purpose === 'run' ? '' : `.${purpose}`}`;
  if (typeof command !== 'string' || !command.trim()) throw new Error(tr`Réglages : « ${key} » doit être une commande${purpose === 'debug' ? '' : tr`, ou un objet avec « command »`}`);
  const needed = { run: '', debug: '{Port}', coverage: '{Profile}' }[purpose];
  if (!command.includes(needed)) throw new Error(tr`Réglages : « ${key} » doit contenir ${needed}`);
  const cwd = language === 'go' && !all ? goBase(root, target) : root;
  const port = purpose === 'debug' ? await freePort() : undefined;
  const profile = purpose === 'coverage' ? join(await mkdtemp(join(tmpdir(), 'triskell-cover-')), 'profil') : undefined;
  if (profile) profiles.set(profile, Date.now());
  // Un paquet Go entier : une expression qui accepte tous les noms, quelle que soit la façon dont la commande l'écrit.
  const testName = name || (language === 'go' ? '.*' : '');
  const filled = fillCommand(name || language !== 'python' ? command : wholeFile(command), {
    ...(all ? {} : { File: relative(cwd, file), Dir: relative(cwd, dirname(file)) || '.', TestName: testName, FunctionName: language === 'python' ? functionName(name) : testName }),
    ...(port && { Port: String(port) }),
    ...(profile && { Profile: profile }),
  }, taskStyle());
  const targets: Record<string, string> = {};
  for (const t of new Set(items.map((i) => i.target))) targets[(language === 'go' && (await importPath(t))) || relative(cwd, t)] = t;
  const label = all ? tr`Tous les tests` : several ? tr`${items.length} tests de ${relative(root, target) || '.'}` : name || tr`Tests de ${relative(root, target) || '.'}`;
  return { task: { name: purpose === 'debug' ? tr`Débogage : ${label}` : label, source: 'test', command: filled, cwd }, targets, port, profile };
}

/** Lit puis efface les profils écrits par la commande. */
export async function commandCoverage(root: string, paths: string[], items: TestItem[], all: boolean): Promise<CoverageReport> {
  const asked = paths.filter((p) => profiles.has(p));
  const cover = new Coverage(root, Math.min(Date.now(), ...asked.map((p) => profiles.get(p)!)));
  const texts = await Promise.all(asked.map((p) => readFile(p, 'utf8').catch(() => '')));
  for (const p of asked) {
    profiles.delete(p);
    await rm(dirname(p), { recursive: true, force: true });
  }
  if (texts.some((t) => !t)) cover.errors.add(tr`Go : la commande n’a pas écrit le fichier {Profile}, la mesure manque. Certains outils ne l’écrivent que si tous les tests réussissent.`);
  await cover.goProfiles(texts, await goModules(root), all ? undefined : new Set(items.map((i) => i.target)));
  return cover.report(items, all ? await allFiles(root) : undefined);
}

/** Dossier temporaire, seulement pour une mesure de couverture. */
async function withTemp<T>(cover: Coverage | undefined, run: (dir?: string) => Promise<T>): Promise<T> {
  if (!cover) return run();
  const dir = await mkdtemp(join(tmpdir(), 'triskell-cover-'));
  try {
    return await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Tests lus dans le source : sans les cas des tests paramétrés, que seul pytest connaît. */
async function pythonSource(files: string[]): Promise<TestItem[]> {
  const found = await Promise.all(files.map(async (file) => {
    const names = new Set(testLines('python', await readFile(file, 'utf8').catch(() => '')).filter((t) => !t.group).map((t) => t.name));
    // Une classe sans test, par exemple.
    if (names.size < 2) return [];
    return [...names].map((name): TestItem => ({ id: testId('python', file, name), language: 'python', target: file, name }));
  }));
  return found.flat();
}

const lastLines = (text: string) => plain(text).trim().split('\n').slice(-20).join('\n');
/** La cause, dans la trace d'un fichier que pytest n'a pas pu charger. */
const reasonOf = (trace: string) => {
  const lines = plain(trace).trim().split('\n');
  return (lines.findLast((l) => /^E\s+\S/.test(l)) ?? lines.at(-1)!).replace(/^E\s+/, '');
};
