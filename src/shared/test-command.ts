/** Commande de test choisie par l'utilisateur : remplissage de ses paramètres, et lecture de ce qu'elle affiche. */
import { doubled, quoteFor, type ShellStyle } from './shell';
import type { Language, Settings, TestCommand, TestEvent, TestItem, TestPurpose, TestState } from './types';
import { tr } from './i18n';

/** Commande à employer ici ; rien : le lanceur intégré. */
export function testCommand(settings: Settings, language: Language, remote: boolean, purpose: TestPurpose = 'run'): { command: string; all?: string } | undefined {
  const config = settings.testCommands?.[language];
  const other = remote && typeof config === 'object' ? config?.remote : undefined;
  // « remote: true » : la même commande sur le serveur, comme sans « remote ».
  const chosen = other === undefined || other === null || other === true ? config : other;
  const own: TestCommand | undefined = typeof chosen === 'string' ? (chosen ? { command: chosen } : undefined) : chosen || undefined;
  if (purpose === 'run' || !own) return own;
  // Delve et les profils de couverture sont propres à Go.
  const special = language === 'go' ? own[purpose] : undefined;
  return typeof special === 'string' ? (special ? { command: special } : undefined) : special || undefined;
}

export interface TestValues {
  File: string;
  Dir: string;
  TestName: string;
  /** Fonction seule, sans ses classes ni les paramètres du cas. */
  FunctionName: string;
  /** Port libre où Delve doit écouter. */
  Port: string;
  /** Fichier où écrire le profil de couverture. */
  Profile: string;
}

/** Dernier élément d'un nom pytest : « test_a » pour « TestCas::test_a[1] », « TestCas » pour une classe. */
export const functionName = (name: string): string => name.replace(/\[[^]*$/, '').split('::').at(-1)!;

/** Commande pytest pour un fichier entier : sans ce qui y choisit un test. */
export const wholeFile = (command: string): string =>
  command.replace(/::\{(?:TestName|FunctionName)\}/g, '').replace(/\s+-k(?:\s+|=)?(["']?)\{FunctionName\}\1(?=\s|$)/g, '');

/** Remplace les paramètres, comme {File}, protégés selon les guillemets qui les entourent. */
export function fillCommand(command: string, values: Partial<TestValues>, style: ShellStyle = 'sh'): string {
  // Caractère qui annule le suivant, et caractères qu'il faut annuler entre guillemets doubles.
  const [cancel, special] = style === 'sh' ? ['\\', /[\\$"`]/g] : ['`', /[$"`\u201c-\u201e]/g];
  let quoted = '';
  let out = '';
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    const name = /^\{(File|Dir|TestName|FunctionName|Port|Profile)\}/.exec(command.slice(i))?.[1] as keyof TestValues | undefined;
    if (name) {
      const value = values[name];
      if (value === undefined) throw new Error(tr`Réglages : {${name}} n’a pas de sens dans cette commande de test : ${command}`);
      out += quoted === "'" ? (style === 'sh' ? value.replace(/'/g, `'\\''`) : doubled(value)) : quoted ? value.replace(special, (c) => cancel + c) : value && quoteFor(style, value);
      i += name.length + 1;
      continue;
    }
    if (c === cancel && quoted !== "'") {
      out += c + (command[++i] ?? '');
      continue;
    }
    if (c === quoted) quoted = '';
    else if (!quoted && (c === '"' || c === "'")) quoted = c;
    out += c;
  }
  return out;
}

interface Found {
  /** Paquet ou fichier, tel qu'il est affiché. */
  target?: string;
  name: string;
  state: TestState;
  ms?: number;
  output: string;
}
export interface TestOutput {
  tests: Found[];
  targets: Map<string, TestState>;
  /** La sortie contient bien des résultats de tests. */
  recognized: boolean;
  /** Les tests réussis sont nommés eux aussi : un absent n'a pas été lancé. */
  verbose: boolean;
}

/** Sans couleurs, titres de fenêtre ni retours chariot. La console de Windows remplace les tabulations par des déplacements du curseur. */
export const plain = (text: string) => text.replace(/\x1b\[\d*C/g, '\t').replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b[()][A-Z0-9]|\r/g, '');

export function readTestOutput(language: Language, text: string): TestOutput {
  return { go, python, perl }[language](plain(text).split('\n'));
}

/** Sortie texte de `go test`, avec ou sans `-v`, au milieu de celle d'autres outils. */
function go(lines: string[]): TestOutput {
  const out: TestOutput = { tests: [], targets: new Map(), recognized: false, verbose: false };
  const outputs = new Map<string, string>();
  /** Tests vus depuis la dernière ligne de paquet : elle dit à quel paquet ils appartiennent. */
  let pending: Found[] = [];
  let current = '';
  for (const line of lines) {
    const run = /^=== (?:RUN|CONT|NAME)\s+(\S+)/.exec(line);
    const end = /^--- (PASS|FAIL|SKIP): (\S+) \(([\d.]+)s\)/.exec(line);
    // Quand le texte défile, la console de Windows écrit des espaces à la place de la tabulation.
    const pack = /^(ok  |FAIL|\?   )(?:\t| {4})(\S+)(?:\s|$)/.exec(line);
    if (run) current = run[1].split('/')[0];
    if (end) {
      current = end[2];
      const state = ({ PASS: 'passed', FAIL: 'failed', SKIP: 'skipped' } as const)[end[1] as 'PASS'];
      out.verbose ||= state === 'passed';
      pending.push({ name: current, state, ms: Math.round(Number(end[3]) * 1000), output: '' });
    }
    if (pack) {
      const [, word, target] = pack;
      out.targets.set(target, word === 'FAIL' ? 'failed' : word === 'ok  ' && !/\[no tests to run\]/.test(line) ? 'passed' : 'skipped');
      for (const t of pending) out.tests.push({ ...t, target, output: outputs.get(t.name) ?? '' });
      pending = [];
      outputs.clear();
      current = '';
    } else if (/^(PASS|FAIL)$/.test(line)) current = '';
    else if (current) outputs.set(current, `${outputs.get(current) ?? ''}${line}\n`);
  }
  // Interrompu avant la ligne du paquet.
  out.tests.push(...pending.map((t) => ({ ...t, output: outputs.get(t.name) ?? '' })));
  out.recognized = out.tests.length + out.targets.size > 0;
  return out;
}

/** pytest : `-v` nomme chaque test ; sinon seul le bilan final compte. */
function python(lines: string[]): TestOutput {
  const out: TestOutput = { tests: [], targets: new Map(), recognized: false, verbose: false };
  const states: Record<string, TestState> = { PASSED: 'passed', FAILED: 'failed', ERROR: 'failed', SKIPPED: 'skipped', XFAIL: 'skipped', XPASS: 'passed' };
  const found = new Map<string, Found>();
  for (const line of lines) {
    const verbose = /^(\S.*?\.py)::(.+?) (PASSED|FAILED|ERROR|SKIPPED|XFAIL|XPASS)\b/.exec(line);
    const summary = /^(FAILED|ERROR) (\S.*?\.py)::(.+?)(?: - .*)?$/.exec(line);
    const [target, name, word] = verbose ? verbose.slice(1) : summary ? [summary[2], summary[3], summary[1]] : [];
    if (word) found.set(`${target}::${name}`, { target, name, state: states[word], output: '' });
    out.verbose ||= !!verbose;
    out.recognized ||= !!word || /\b\d+ (passed|failed|skipped|errors?)\b.* in [\d.]+s/.test(line);
  }
  const all = lines.join('\n');
  out.tests = [...found.values()].map((t) => (t.state === 'failed' ? { ...t, output: all } : t));
  return out;
}

/** prove : les fichiers en échec sont cités dans le bilan. */
function perl(lines: string[]): TestOutput {
  const out: TestOutput = { tests: [], targets: new Map(), recognized: false, verbose: false };
  for (const line of lines) {
    const failed = /^(\S+\.t)\s+\(Wstat: /.exec(line);
    const short = /^(\S+\.t) \.{2,} (ok|skipped)\b/.exec(line);
    if (short && !out.targets.has(short[1])) out.targets.set(short[1], short[2] === 'ok' ? 'passed' : 'skipped');
    if (failed) out.targets.set(failed[1], 'failed');
    out.recognized ||= /^(All tests successful|Result: )/.test(line);
  }
  return out;
}

/**
 * Résultats à afficher pour les tests demandés. `resolve` retrouve la cible (dossier ou fichier) nommée dans la sortie.
 * Rien n'est dit réussi sans que la sortie le montre : certains scripts finissent sans erreur après avoir refusé leurs arguments.
 */
export function commandResults(asked: TestItem[], output: TestOutput, raw: string, code: number, resolve: (target: string) => string | undefined): TestEvent[] {
  const { language } = asked[0];
  const only = new Set(asked.map((i) => i.target)).size === 1 ? asked[0].target : undefined;
  const place = (target?: string) => (target && resolve(target)) || only;
  const events = new Map<string, TestEvent>();
  const targets = new Map([...output.targets].map(([t, state]) => [place(t), state]));
  const listed = new Set<string>();
  for (const { target, name, state, ms, output: text } of output.tests) {
    const at = place(target);
    if (!at) continue;
    listed.add(at);
    const id = `${language}\0${at}\0${name}`;
    events.set(id, { id, state, ms, output: text });
    if (state === 'failed' && !targets.has(at)) targets.set(at, 'failed');
  }
  const text = plain(raw);
  for (const { id, target, name } of asked) {
    // Une classe ou un test paramétré : ses cas portent le résultat.
    if (events.has(id) || (name && [...events.keys()].some((e) => e.startsWith(`${id}[`) || e.startsWith(`${id}::`)))) continue;
    const whole = targets.get(target);
    let state: TestState;
    if (!output.recognized) state = code ? 'failed' : 'unknown';
    else if (!name) state = whole ?? (code ? 'failed' : 'passed');
    else if (whole === 'failed') state = listed.has(target) ? 'unknown' : 'failed';
    else if (whole === 'skipped' || (output.verbose && (whole || !code))) state = 'skipped';
    else state = whole ?? (code ? 'failed' : 'passed');
    events.set(id, { id, state, output: text });
  }
  return [...events.values()];
}
