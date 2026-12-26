import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Language, Settings } from '../shared/types';

export const DEFAULTS: Settings = {
  fontSize: 14,
  tabSize: 4,
  theme: 'auto',
  themes: {},
  formatOnSave: false,
  keymap: 'default',
  tools: {},
  lsp: {
    basedpyright: { analysis: { typeCheckingMode: 'standard', autoImportCompletions: true, diagnosticMode: 'openFilesOnly' } },
    gopls: { staticcheck: true, usePlaceholders: true, completeUnimported: true },
  },
  perlInclude: ['lib', 'local/lib/perl5'],
  launch: [],
  tasks: [],
  testCommands: {},
  testTemplates: {},
};

export const userSettingsPath = () =>
  join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'triskell', 'settings.json');
export const workspaceSettingsPath = (root: string) => join(root, '.triskell', 'settings.json');

function read(path: string): Partial<Settings> {
  if (!existsSync(path)) return {};
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    throw new Error(`Réglages illisibles (${path}) : ${(e as Error).message}`);
  }
}

const isObject = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);

export function merge<T>(base: T, over: any): T {
  if (!isObject(base) || !isObject(over)) return over === undefined ? base : over;
  const out: Record<string, any> = { ...base };
  for (const [k, v] of Object.entries(over)) out[k] = k in out ? merge(out[k], v) : v;
  return out as T;
}

/** Réglages écrits par l'utilisateur, sans les défauts. */
export const userSettings = () => read(userSettingsPath());

/** Défauts < réglages utilisateur < réglages du projet (dossier approuvé uniquement). */
export function loadSettings(root: string | null, trusted: boolean, own = userSettings()): Settings {
  const user = merge(DEFAULTS, own);
  return root && trusted ? { ...merge(user, read(workspaceSettingsPath(root))), keymap: user.keymap } : user;
}

/** Change une valeur des réglages utilisateur en gardant les autres. */
export const saveUserSetting = (key: 'theme' | 'themes' | 'keymap', value: unknown) => saveSetting(userSettingsPath(), key, value);

function saveSetting(path: string, key: keyof Settings, value: unknown): void {
  ensureSettingsFile(path);
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify({ ...read(path), [key]: value }, null, 2)}\n`);
  renameSync(temp, realpathSync(path));
}

/** Commandes de test d'un langage, dans les réglages du projet ; `value` absent : lanceur intégré. `own` : réglages utilisateur. */
export function saveTestCommands(root: string, language: Language, value: unknown, own: Partial<Settings>): void {
  const path = workspaceSettingsPath(root);
  const { [language]: _old, ...others } = read(path).testCommands ?? {};
  const next = hide(value, own.testCommands?.[language]);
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
  const { fontSize, tabSize, theme, formatOnSave, keymap } = DEFAULTS;
  const content = path === userSettingsPath() ? { fontSize, tabSize, theme, formatOnSave, keymap } : { tools: {}, launch: [], tasks: [] };
  writeFileSync(path, `${JSON.stringify(content, null, 2)}\n`);
}
