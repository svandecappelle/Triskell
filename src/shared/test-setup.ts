/** Assistant des commandes de test : ce que les réglages lancent, propositions, et réglages à écrire. */
import { testCommand } from './test-command';
import type { Language, Settings, TestCommand, TestPurpose } from './types';

export interface TestCommands {
  command: string;
  all: string;
  debug: string;
  coverage: string;
  coverageAll: string;
}
export type TestScripts = Partial<Record<Language, string>>;
type Config = Settings['testCommands'][Language];

export const EMPTY: TestCommands = { command: '', all: '', debug: '', coverage: '', coverageAll: '' };

/** Commandes éprouvées pour les scripts make_local_*_tests.sh. */
export function propose(language: Language, script: string): TestCommands {
  if (language === 'python') {
    // Le script propre à Python attend « -- » avant les arguments de pytest ; make_local_tests.sh les lui transmet.
    return { ...EMPTY, command: `${script} -- -v {File}::{TestName}`, all: `${script} -- -v` };
  }
  if (language === 'perl') return { ...EMPTY, command: `${script} {File}`, all: script };
  // Sinon une remarque de golangci-lint arrête le script avant les tests, qui passent tous pour des échecs.
  const quick = 'GOLANGCI_LINT_DISABLE=yes';
  return {
    command: `${quick} ${script} --test-verbose --run='^{TestName}$' {Dir}`,
    all: `${quick} ${script} --test-verbose`,
    debug: `${quick} GO_TEST_PACKAGES='--headless --listen=:{Port} --api-version=2' ${script} --debug --test-verbose --docker-opt=--publish=127.0.0.1:{Port}:{Port} --run='^{TestName}$' {Dir}`,
    coverage: `${quick} ${script} --cover --test-verbose --run='^{TestName}$' {Dir} && cp .go-build-cache/coverage.out {Profile}`,
    coverageAll: `${quick} ${script} --cover --test-verbose && cp .go-build-cache/coverage.out {Profile}`,
  };
}

const isObject = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object';
/** Le serveur a son propre choix : d'autres commandes, ou le lanceur intégré (`false`). */
const separate = (config: Config, remote: boolean): boolean => remote && isObject(config) && (isObject(config.remote) || config.remote === false || (typeof config.remote === 'string' && !!config.remote));

/** Commandes employées ici : sur le poste, ou sur le serveur. */
export function currentCommands(settings: Settings, language: Language, remote: boolean): TestCommands {
  const run = testCommand(settings, language, remote);
  const debug = testCommand(settings, language, remote, 'debug');
  const coverage = testCommand(settings, language, remote, 'coverage');
  return { command: run?.command ?? '', all: run?.all ?? '', debug: debug?.command ?? '', coverage: coverage?.command ?? '', coverageAll: coverage?.all ?? '' };
}

/** Raison de refuser ces commandes, par champ. */
export function checkCommands(c: TestCommands): Partial<Record<keyof TestCommands, string>> {
  const errors: Partial<Record<keyof TestCommands, string>> = {};
  const need = (key: keyof TestCommands, ...words: string[]) => {
    const missing = words.filter((w) => c[key] && !c[key].includes(w));
    if (missing.length) errors[key] = `Il manque ${missing.join(' et ')}.`;
  };
  if (!c.command && Object.values(c).some(Boolean)) errors.command = 'Nécessaire dès qu’une autre commande est donnée.';
  if (c.command && !/\{(File|Dir|TestName)\}/.test(c.command)) errors.command = 'Il manque {File}, {Dir} ou {TestName} : tous les tests seraient lancés à chaque fois.';
  need('debug', '{Port}');
  need('coverage', '{Profile}');
  need('coverageAll', '{Profile}');
  if (c.coverageAll && !c.coverage) errors.coverage = 'Nécessaire avec la couverture de tous les tests.';
  for (const key of ['all', 'coverageAll'] as const) if (/\{(File|Dir|TestName)\}/.test(c[key])) errors[key] = 'Lance tout : {File}, {Dir} et {TestName} n’ont pas de sens ici.';
  return errors;
}

/** Nouveau réglage du langage, sans perdre ce que l'assistant ne connaît pas ; `undefined` : lanceur intégré. */
export function writeCommands(config: Config, remote: boolean, c: TestCommands): Config {
  const fill = (old: unknown): TestCommand => {
    const { command: _c, all: _a, debug: _d, coverage: _v, ...rest } = isObject(old) ? old : {};
    return { command: c.command, ...(c.all && { all: c.all }), ...(c.debug && { debug: c.debug }), ...(c.coverage && { coverage: c.coverageAll ? { command: c.coverage, all: c.coverageAll } : c.coverage }), ...rest };
  };
  if (separate(config, remote)) return { ...(config as object), remote: c.command ? fill((config as { remote: unknown }).remote) : false } as Config;
  if (!c.command) {
    // Des commandes propres au serveur : les effacer depuis le poste les perdrait sans le dire.
    if (separate(config, true) && (config as { remote: unknown }).remote) throw new Error('Le serveur a ses propres commandes (« remote ») : modifiez les réglages du projet à la main');
    return undefined;
  }
  return fill(config) as Config;
}

export const BUILT_IN = 'lanceur intégré';
/** Ce qui sera lancé : le programme de la commande, sans ses variables, ou le lanceur intégré. */
export function runnerName(settings: Settings, language: Language, remote: boolean, purpose: TestPurpose = 'run'): string {
  const command = testCommand(settings, language, remote, purpose)?.command;
  if (!command) return BUILT_IN;
  const word = /^\s*(?:[A-Za-z_]\w*=(?:'[^']*'|"(?:[^"\\]|\\.)*"|\\.|[^\s'"\\])*\s+)*(?:exec\s+)?(\S+)/.exec(command)?.[1] ?? command;
  return word.slice(word.lastIndexOf('/') + 1);
}
