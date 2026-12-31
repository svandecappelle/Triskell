/** Assistant des commandes de test : ce que les réglages lancent, propositions, et réglages à écrire. */
import { testCommand } from './test-command';
import type { Language, Settings, TestCommand, TestPurpose } from './types';
import { tr } from './i18n';

export interface TestCommands {
  command: string;
  all: string;
  debug: string;
  coverage: string;
  coverageAll: string;
}
type Config = Settings['testCommands'][Language];

export const EMPTY: TestCommands = { command: '', all: '', debug: '', coverage: '', coverageAll: '' };

/** Commandes habituelles de chaque langage : à enregistrer telles quelles, ou à adapter (conteneur, script d'équipe…). */
const USUAL: Record<Language, TestCommands> = {
  go: {
    command: "go test -v -run='^{TestName}$' ./{Dir}",
    all: 'go test -v ./...',
    debug: "dlv test ./{Dir} --headless --listen=127.0.0.1:{Port} --api-version=2 -- -test.v -test.run='^{TestName}$'",
    coverage: "go test -v -coverprofile={Profile} -run='^{TestName}$' ./{Dir}",
    coverageAll: 'go test -v -coverprofile={Profile} ./...',
  },
  python: { ...EMPTY, command: 'python3 -m pytest -v {File}::{TestName}', all: 'python3 -m pytest -v' },
  perl: { ...EMPTY, command: 'prove -lv {File}', all: 'prove -lvr t' },
};

/** Modèles de commandes : ceux des réglages (`testTemplates`) d'abord, puis les commandes habituelles. */
export function templates(settings: Settings, language: Language, windows = false): { name: string; commands: TestCommands }[] {
  const own = Object.entries(settings.testTemplates ?? {}).filter(([, t]) => t?.[language])
    .map(([name, t]) => ({ name, commands: currentCommands({ ...settings, testCommands: { [language]: t[language] } }, language, false) }));
  // Sous Windows, Python s'appelle « python », et sh ne trouve « prove » qu'avec son extension.
  const usual = !windows ? USUAL[language] : (Object.fromEntries(Object.entries(USUAL[language]).map(([k, v]) => [k, v.replace(/^python3 /, 'python ').replace(/^prove /, 'prove.bat ')])) as unknown as TestCommands);
  return [...own, { name: tr`Commandes habituelles`, commands: usual }];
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

/** Paramètres qui désignent un test ou un fichier précis. */
const PRECISE = /\{(File|Dir|TestName|FunctionName)\}/;

/** Raison de refuser ces commandes, par champ. */
export function checkCommands(c: TestCommands): Partial<Record<keyof TestCommands, string>> {
  const errors: Partial<Record<keyof TestCommands, string>> = {};
  const need = (key: keyof TestCommands, ...words: string[]) => {
    const missing = words.filter((w) => c[key] && !c[key].includes(w));
    if (missing.length) errors[key] = tr`Il manque ${missing.join(tr` et `)}.`;
  };
  if (!c.command && Object.values(c).some(Boolean)) errors.command = tr`Nécessaire dès qu’une autre commande est donnée.`;
  if (c.command && !PRECISE.test(c.command)) errors.command = tr`Il manque {File}, {Dir}, {TestName} ou {FunctionName} : tous les tests seraient lancés à chaque fois.`;
  need('debug', '{Port}');
  need('coverage', '{Profile}');
  need('coverageAll', '{Profile}');
  if (c.coverageAll && !c.coverage) errors.coverage = tr`Nécessaire avec la couverture de tous les tests.`;
  for (const key of ['all', 'coverageAll'] as const) if (PRECISE.test(c[key])) errors[key] = tr`Lance tout : {File}, {Dir}, {TestName} et {FunctionName} n’ont pas de sens ici.`;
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
    if (separate(config, true) && (config as { remote: unknown }).remote) throw new Error(tr`Le serveur a ses propres commandes (« remote ») : modifiez les réglages à la main`);
    return undefined;
  }
  return fill(config) as Config;
}

export const BUILT_IN = tr`lanceur intégré`;
/** Ce qui sera lancé : le programme de la commande, sans ses variables, ou le lanceur intégré. */
export function runnerName(settings: Settings, language: Language, remote: boolean, purpose: TestPurpose = 'run'): string {
  const command = testCommand(settings, language, remote, purpose)?.command;
  if (!command) return BUILT_IN;
  const word = /^\s*(?:[A-Za-z_]\w*=(?:'[^']*'|"(?:[^"\\]|\\.)*"|\\.|[^\s'"\\])*\s+)*(?:exec\s+)?(\S+)/.exec(command)?.[1] ?? command;
  return word.slice(word.lastIndexOf('/') + 1);
}
