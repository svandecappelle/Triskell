/** Thèmes intégrés et thèmes décrits dans les réglages. */
import { tr } from './i18n';

export const COLOR_KEYS = ['bg', 'side', 'panel', 'line', 'text', 'muted', 'accent', 'accentText', 'hover', 'selection', 'error', 'warning', 'ok'] as const;
export const SYNTAX_KEYS = ['comment', 'keyword', 'string', 'number', 'type', 'variable', 'operator'] as const;
export type Colors = Record<(typeof COLOR_KEYS)[number], string>;
export type Syntax = Record<(typeof SYNTAX_KEYS)[number], string>;

export interface Theme {
  label: string;
  base: 'dark' | 'light';
  colors: Colors;
  syntax: Syntax;
}
/** Thème des réglages : part d'un autre et n'en change que les couleurs citées. */
export interface CustomTheme {
  label?: string;
  extends?: string;
  colors?: Partial<Colors>;
  syntax?: Partial<Syntax>;
}

const theme = (label: string, base: Theme['base'], colors: string, syntax: string): Theme => {
  const read = <K extends string>(keys: readonly K[], text: string) => {
    const values = text.trim().split(/\s+/);
    return Object.fromEntries(keys.map((k, i) => [k, `#${values[i]}`])) as Record<K, string>;
  };
  return { label, base, colors: read(COLOR_KEYS, colors), syntax: read(SYNTAX_KEYS, syntax) };
};

// Ordre des couleurs : celui de COLOR_KEYS puis de SYNTAX_KEYS.
export const BUILTIN: Record<string, Theme> = {
  dark: theme(tr`Triskell sombre`, 'dark', '1b1d23 20232a 181a1f 31353f d6d9e0 98a0af 4fb3a5 0d1f1c 2a2e37 2f4a4b f0787a e2b35a 7cc77f', '6a9955 569cd6 ce9178 b5cea8 4ec9b0 9cdcfe d4d4d4'),
  light: theme(tr`Triskell clair`, 'light', 'fdfdfc f2f3f1 f8f8f6 d5d8d4 23272e 5d6572 14756a ffffff e5e8e4 c9e3df b3292e 8a6100 2c7a34', '008000 0000ff a31515 098658 1f7189 001080 23272e'),
  seti: theme('Seti', 'dark', '151718 1b1e20 0e1112 2c3336 d4d7d6 8a9ba1 55b5db 0b1a21 262b2e 28414e e0666b e6cd69 9fca56', '6d8a93 e6cd69 55b5db e0666b 9fca56 55b5db 9fca56'),
  'one-dark': theme('One Dark', 'dark', '282c34 21252b 1e2227 3a3f4b d0d5de 9aa2b1 61afef 101c28 2f343e 3e4d66 e87d86 e5c07b 98c379', '8590a5 c678dd 98c379 d19a66 e5c07b e06c75 56b6c2'),
  dracula: theme('Dracula', 'dark', '282a36 21222c 1d1e27 44475a f8f8f2 a9b1d0 bd93f9 1e1a29 343746 4d5070 ff7b7b f1fa8c 50fa7b', '8b98c8 ff79c6 f1fa8c bd93f9 8be9fd f8f8f2 ff79c6'),
  nord: theme('Nord', 'dark', '2e3440 2b303b 272c36 434c5e e5e9f0 a7b1c4 88c0d0 1f2a33 3b4252 465a70 e58c95 ebcb8b a3be8c', '8f9bb3 81a1c1 a3be8c b48ead 8fbcbb d8dee9 81a1c1'),
  monokai: theme('Monokai', 'dark', '272822 1f201b 1b1c18 45463c f8f8f2 b0ae9c a6e22e 1a2305 36372e 4c4d40 ff6d95 e6db74 a6e22e', '9a957d ff5c93 e6db74 ae81ff 66d9ef f8f8f2 ff5c93'),
  gruvbox: theme('Gruvbox', 'dark', '282828 222222 1d2021 45403c ebdbb2 b5a797 fabd2f 2a2104 353230 504536 fb6a57 fabd2f b8bb26', '9f9283 fb4934 b8bb26 d3869b fabd2f 83a598 fe8019'),
  'black-blue': theme('Black & Blue', 'dark', '111434 181b40 0b0d28 363a68 e6eaf8 a0a9d0 57dcfb 040720 23274f 24407c ff85b3 f0c49c 7fe3bd', '8792c4 5cb8ff efc4b5 ef93cf 57edfb cfd8ff a4cdf0'),
  'solarized-dark': theme(tr`Solarized sombre`, 'dark', '002b36 05313d 00252f 17505e c3cfcf 8ea3a6 2aa198 00171c 0b3d4a 11505c f0716e d3a21a a3b81b', '7f9599 a3b81b 2aa198 e07bb0 d3a21a 4aa3df 93a1a1'),
  'solarized-light': theme(tr`Solarized clair`, 'light', 'fdf6e3 f3ecd9 f7f0dd dcd3b8 3f5259 5d6c70 1a6f9e ffffff e9e1cb d3dfd9 c22b28 8b6700 5d6e00', '6d7a7a 5d6e00 1f7a73 b0307a 8b6700 1a6f9e 4c5f66'),
  'github-light': theme(tr`GitHub clair`, 'light', 'ffffff f6f8fa f6f8fa d1d9e0 1f2328 59636e 0969da ffffff e9edf1 cfe4ff c21c27 8a5b00 1a7f37', '59636e cf222e 0a3069 0550ae 953800 1f2328 0550ae'),
  matrix: theme('Matrix', 'dark', '050a06 08110a 030704 1a3a22 b8f5c4 74b483 00ff66 001a08 0f2716 14532a ff6b6b e6d84a 5dff8f', '62a070 00ff66 d2ff8a 7dffd0 8df5ff c8ffd4 7fcf90'),
  contraste: theme(tr`Contraste élevé`, 'dark', '000000 000000 000000 8a8a8a ffffff dddddd ffd400 000000 2b2b2b 004a8f ff8a8a ffd400 6dff6d', 'a8d8a8 7cc7ff ffb38a c8ffb0 5fffd7 d0ecff ffffff'),
};
/** Absent des listes tant qu'on ne l'a pas trouvé. */
export const SECRET_THEME = 'matrix';

export const HEX = /^#(?:[\da-f]{3}|[\da-f]{6}|[\da-f]{8})$/i;
/** Monaco n'accepte pas la forme courte #rgb. */
export const normalize = (c: string) => (c.length === 4 ? `#${[...c.slice(1)].map((x) => x + x).join('')}` : c);

/** Thème prêt à l'emploi ; les valeurs inutilisables sont signalées et ignorées. */
export function resolveTheme(id: string, custom: Record<string, CustomTheme> = {}, trail: string[] = []): { theme: Theme; problems: string[] } {
  const own = Object.hasOwn(custom, id) ? custom[id] : undefined;
  if (!own || trail.includes(id)) {
    if (!own && Object.hasOwn(BUILTIN, id)) return { theme: BUILTIN[id], problems: [] };
    return { theme: BUILTIN.dark, problems: [own ? tr`Le thème « ${id} » s’étend lui-même` : tr`Thème inconnu : « ${id} »`] };
  }
  // Un thème peut reprendre le nom d'un thème intégré pour le retoucher.
  const parent = own.extends === undefined || own.extends === id ? { theme: BUILTIN[id] ?? BUILTIN.dark, problems: [] } : resolveTheme(own.extends, custom, [...trail, id]);
  const problems = [...parent.problems];
  const apply = <T extends Record<string, string>>(from: T, over: unknown, section: string): T => {
    const out: Record<string, string> = { ...from };
    for (const [k, v] of Object.entries((over ?? {}) as Record<string, unknown>)) {
      if (!Object.hasOwn(from, k)) problems.push(tr`Thème « ${id} » : ${section}.${k} n’existe pas`);
      else if (typeof v !== 'string' || !HEX.test(v)) problems.push(tr`Thème « ${id} » : ${section}.${k} doit être une couleur comme #4fb3a5`);
      else out[k] = normalize(v);
    }
    return out as T;
  };
  const colors = apply(parent.theme.colors, own.colors, 'colors');
  return {
    theme: themeOf(own.label || id, colors, apply(parent.theme.syntax, own.syntax, 'syntax')),
    problems,
  };
}

/** Clair ou sombre : le fond en décide. */
export const themeOf = (label: string, colors: Colors, syntax: Syntax): Theme => ({ label, base: luminance(colors.bg) > 0.35 ? 'light' : 'dark', colors, syntax });

/** Thème à écrire dans les réglages. Celui qui en prolonge un autre n'écrit que ses différences, pour continuer de le suivre. */
export function customFrom(id: string, label: string, colors: Colors, syntax: Syntax, custom: Record<string, CustomTheme> = {}): CustomTheme {
  const own = Object.hasOwn(custom, id) ? custom[id] : undefined;
  if (!own || (own.extends === undefined && !Object.hasOwn(BUILTIN, id))) return { label, colors, syntax };
  const parent = resolveTheme(id, { ...custom, [id]: { extends: own.extends } }).theme;
  const changed = <T extends Record<string, string>>(now: T, from: T, written: object = {}) =>
    Object.fromEntries(Object.entries(now).filter(([k, v]) => v !== from[k] || Object.hasOwn(written, k))) as Partial<T>;
  return { ...own, label, colors: changed(colors, parent.colors, own.colors), syntax: changed(syntax, parent.syntax, own.syntax) };
}

export function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

/** Textes trop proches de leur fond pour se lire sans effort. */
export function hardToRead({ colors: c, syntax }: Theme): { key: string; on: keyof Colors; ratio: number; min: number }[] {
  const low: ReturnType<typeof hardToRead> = [];
  const check = (key: string, color: string, on: keyof Colors, min: number) => {
    const ratio = contrast(color, c[on]);
    if (!(ratio >= min)) low.push({ key, on, ratio, min });
  };
  for (const on of ['bg', 'side', 'panel', 'selection', 'hover'] as const) check('text', c.text, on, 4.5);
  for (const on of ['bg', 'side', 'panel'] as const) {
    check('muted', c.muted, on, 4.5);
    for (const k of ['accent', 'error', 'warning', 'ok'] as const) check(k, c[k], on, 4);
  }
  check('accentText', c.accentText, 'accent', 4.5);
  for (const [k, v] of Object.entries(syntax)) check(k, v, 'bg', 4);
  return low;
}

export function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(normalize(hex).slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
