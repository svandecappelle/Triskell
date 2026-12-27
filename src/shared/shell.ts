/** Écriture d'une commande pour le shell qui la lira : sh, ou PowerShell sous Windows. */
import { quote as sh } from './text';

export type ShellStyle = 'sh' | 'powershell';

/** Contenu d'un texte entre apostrophes pour PowerShell, qui prend aussi « ’ » pour une apostrophe. */
export const doubled = (s: string) => s.replace(/['\u2018-\u201b]/g, '$&$&');

/** Protège un mot, si nécessaire. PowerShell coupe « -test.v » en deux, et fait une liste de « a,b ». */
export const quoteFor = (style: ShellStyle, s: string) => (style === 'sh' ? sh(s) : /^(?:-[\w-]+|[\w./:=+][\w./:=+-]*)$/.test(s) ? s : `'${doubled(s)}'`);

/** Programme et arguments. PowerShell n'appelle un programme entre guillemets que précédé de « & ». */
export function commandLine(style: ShellStyle, argv: string[]): string {
  const line = argv.map((a) => quoteFor(style, a)).join(' ');
  return style === 'powershell' && line.startsWith("'") ? `& ${line}` : line;
}

/** L'une après l'autre, tant que tout réussit. « && » n'existe pas dans le PowerShell de Windows. */
export const chain = (style: ShellStyle, [first, ...rest]: string[]): string =>
  !rest.length ? first : style === 'sh' ? `${first} && ${chain(style, rest)}` : `${first}; if ($?) { ${chain(style, rest)} }`;

export const enter = (style: ShellStyle, dir: string) => (style === 'sh' ? `cd ${sh(dir)}` : `Set-Location -LiteralPath ${quoteFor(style, dir)}`);

export function withEnv(style: ShellStyle, env: Record<string, string>, line: string): string {
  const pairs = Object.entries(env);
  return (style === 'sh' ? pairs.map(([k, v]) => `${k}=${sh(v)} `) : pairs.map(([k, v]) => `$env:${k} = '${doubled(v)}'; `)).join('') + line;
}
