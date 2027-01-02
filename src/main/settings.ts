import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import type { Language, Settings } from '../shared/types';
import { configDir, dirname, join } from './paths';
import { tr } from '../shared/i18n';

export const DEFAULTS: Settings = {
  fontSize: 14,
  tabSize: 4,
  theme: 'auto',
  themes: {},
  formatOnSave: false,
  updates: true,
  matrixRain: false,
  keymap: 'default',
  language: 'auto',
  shell: '',
  tools: {},
  lsp: {
    basedpyright: { analysis: { typeCheckingMode: 'standard', autoImportCompletions: true, diagnosticMode: 'openFilesOnly' } },
    gopls: { staticcheck: true, usePlaceholders: true, completeUnimported: true, hints: { parameterNames: true, assignVariableTypes: true, rangeVariableTypes: true, constantValues: true } },
  },
  containers: '',
  databases: {},
  httpVariables: {},
  perlInclude: ['lib', 'local/lib/perl5'],
  launch: [],
  tasks: [],
  testCommands: {},
  testTemplates: {},
};

export const userSettingsPath = () => join(configDir(), 'settings.json');
export const workspaceSettingsPath = (root: string) => join(root, '.triskell', 'settings.json');

function read(path: string): Partial<Settings> {
  if (!existsSync(path)) return {};
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    throw new Error(tr`Réglages illisibles (${path}) : ${(e as Error).message}`);
  }
}

const isObject = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);

export function merge<T>(base: T, over: any): T {
  if (!isObject(base) || !isObject(over)) return over === undefined ? base : over;
  const out: Record<string, any> = { ...base };
  for (const [k, v] of Object.entries(over)) out[k] = k in out ? merge(out[k], v) : v;
  return out as T;
}

/** Réglages globaux écrits par l'utilisateur, sans les défauts. */
export const userSettings = () => read(userSettingsPath());

/** Réglages écrits dans le projet. Une liste vide n'y redéfinit rien : Triskell en écrivait à la création du fichier. */
function projectSettings(root: string): Partial<Settings> {
  const own = read(workspaceSettingsPath(root));
  for (const key of ['launch', 'tasks'] as const) if (Array.isArray(own[key]) && !own[key].length) delete own[key];
  return own;
}

/** Défauts < réglages globaux < réglages du projet (dossier approuvé uniquement). */
export function loadSettings(root: string | null, trusted: boolean, own = userSettings()): Settings {
  const user = merge(DEFAULTS, own);
  return root && trusted ? merge(user, projectSettings(root)) : user;
}

/** Change une valeur des réglages globaux en gardant les autres. */
export const saveUserSetting = (key: 'theme' | 'themes' | 'keymap' | 'testCommands' | 'matrixRain' | 'language', value: unknown) => saveSetting(userSettingsPath(), key, value);

function saveSetting(path: string, key: keyof Settings, value: unknown): void {
  ensureSettingsFile(path);
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify({ ...read(path), [key]: value }, null, 2)}\n`);
  renameSync(temp, realpathSync(path));
}

/** Commandes de test écrites dans les réglages globaux (`own`) et dans ceux du projet. */
export const testCommandScopes = (root: string, own: Partial<Settings>) => ({ global: own.testCommands ?? {}, project: read(workspaceSettingsPath(root)).testCommands ?? {} });

/** Commandes de test d'un langage pour tous les projets ; `value` absent : lanceur intégré. */
export function saveGlobalTestCommands(language: Language, value: unknown): void {
  const { [language]: _old, ...others } = userSettings().testCommands ?? {};
  saveUserSetting('testCommands', value ? { ...others, [language]: value } : others);
}

/** Commandes de test d'un langage, dans les réglages du projet ; `value` absent : lanceur intégré. `own` : réglages globaux. */
export function saveTestCommands(root: string, language: Language, value: unknown, own: Partial<Settings>): void {
  const path = workspaceSettingsPath(root);
  const { [language]: _old, ...others } = read(path).testCommands ?? {};
  const global = own.testCommands?.[language];
  // Les mêmes que les globales : le projet continue de les suivre.
  const next = isDeepStrictEqual(value ?? undefined, global ?? undefined) ? undefined : hide(value, global);
  saveSetting(path, 'testCommands', next === undefined ? others : { ...others, [language]: next });
}
/** Les réglages du projet s'ajoutent à ceux de l'utilisateur : ce qui a été retiré doit y être annulé par `null`. */
function hide(value: unknown, own: unknown): unknown {
  if (value === undefined || value === null) return own === undefined ? undefined : null;
  if (!isObject(value) || !isObject(own)) return value;
  return { ...value, ...Object.fromEntries(Object.keys(own).map((k) => [k, hide(value[k], own[k])])) };
}

export function ensureSettingsFile(path: string): void {
  if (existsSync(path)) return;
  mkdirSync(dirname(path), { recursive: true });
  const { fontSize, tabSize, theme, formatOnSave, keymap, language } = DEFAULTS;
  const content = path === userSettingsPath() ? { fontSize, tabSize, theme, formatOnSave, keymap, language } : {};
  writeFileSync(path, `${JSON.stringify(content, null, 2)}\n`);
}
