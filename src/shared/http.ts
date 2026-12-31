/** Requêtes écrites dans un fichier .http : le format commun à l'extension REST Client de VS Code et aux IDE JetBrains. */
import { tr } from './i18n';


export interface HttpRequest {
  /** Ligne de la méthode et de l'adresse, à partir de 1. */
  line: number;
  /** Lignes que couvre la requête, séparateur et commentaires compris. */
  from: number;
  to: number;
  name: string;
  method: string;
  url: string;
  headers: [name: string, value: string][];
  body: string;
  /** `# @no-redirect` : la redirection est montrée au lieu d'être suivie. */
  redirect: boolean;
  /** Ce qui empêche de l'envoyer. */
  error?: string;
}
export interface HttpFile {
  requests: HttpRequest[];
  /** « @nom = valeur », pour tout le fichier. */
  variables: Record<string, string>;
}
/** Requête telle qu'elle est partie, et sa réponse. */
export interface HttpAnswer {
  method: string;
  /** Adresse finale, après les redirections. */
  url: string;
  sent: [name: string, value: string][];
  redirects: { status: number; url: string }[];
  status: number;
  reason: string;
  headers: [name: string, value: string][];
  /** Absent si le contenu est binaire. */
  text?: string;
  /** Octets du contenu, une fois décompressé. */
  size: number;
  ms: number;
  /** Pourquoi le contenu n'est pas entier. */
  incomplete?: string;
}

const COMMENT = /^\s*(?:#|\/\/)/;
const SEPARATOR = /^###/;
const VARIABLE = /^\s*@([\w.-]+)\s*=\s*(.*?)\s*$/;
const HEADER = /^\s*([!#$%&'*+.^_`|~\w-]+)\s*:\s*(.*?)\s*$/;
const SCRIPT = /^\s*[<>]\s*\{%/;

export function parseHttp(text: string): HttpFile {
  const lines = text.split(/\r\n|\r|\n/);
  const variables: Record<string, string> = Object.create(null);
  const requests: HttpRequest[] = [];
  for (let start = 0; start < lines.length; ) {
    let end = start + 1;
    while (end < lines.length && !SEPARATOR.test(lines[end])) end++;
    const found = parseOne(lines, start, end, variables);
    if (found) requests.push(found);
    start = end;
  }
  return { requests, variables };
}

function parseOne(lines: string[], start: number, end: number, variables: Record<string, string>): HttpRequest | undefined {
  let name = SEPARATOR.test(lines[start]) ? lines[start].replace(/^#+/, '').trim() : '';
  let redirect = true;
  let i = start;
  /** Commentaire, qui peut porter une option. */
  const comment = (line: string) => {
    if (!COMMENT.test(line)) return false;
    const [, option, value] = /^\s*(?:#+|\/\/)\s*@([\w-]+)(?:[\s=]+(.*?))?\s*$/.exec(line) ?? [];
    if (option === 'name' && value) name = value;
    if (option === 'no-redirect') redirect = false;
    return true;
  };
  for (; i < end; i++) {
    const variable = VARIABLE.exec(lines[i]);
    if (variable) variables[variable[1]] = variable[2];
    else if (lines[i].trim() && !comment(lines[i])) break;
  }
  if (i === end) return undefined;

  const line = i + 1;
  let error: string | undefined;
  const wrong = (at: number, reason: string) => (error ??= tr`Ligne ${at + 1} : ${reason}`);
  const unsupported = tr`les scripts « {% … %} » ne sont pas pris en charge`;
  if (SCRIPT.test(lines[i])) wrong(i, unsupported);
  const first = lines[i].trim().replace(/\s+HTTP\/[\d.]+$/i, '');
  const [, method = 'GET', address = first] = /^([a-z]+)\s+(\S.*)$/i.exec(first) ?? [];
  let url = address;
  // Une longue adresse peut continuer sur les lignes suivantes : « /détail », « ?page=2 », « &tri=nom ».
  for (i++; i < end && /^(?:\s*[?&]|\s+\/(?!\/))/.test(lines[i]); i++) url += lines[i].trim().replace(/\s+HTTP\/[\d.]+$/i, '');

  const headers: [string, string][] = [];
  for (; i < end && lines[i].trim(); i++) {
    if (comment(lines[i])) continue;
    const header = HEADER.exec(lines[i]);
    if (header) headers.push([header[1], header[2]]);
    else wrong(i, tr`en-tête attendu, sous la forme « Nom: valeur », ou une ligne vide avant le contenu`);
  }
  const content = lines.slice(i + 1, end);
  const script = content.findIndex((l) => SCRIPT.test(l));
  if (script >= 0) wrong(i + 1 + script, unsupported);
  return { line, from: start + 1, to: end, name, method: method.toUpperCase(), url, headers, body: content.join('\n').trimEnd(), redirect, error };
}

/** Requête à la ligne du curseur ; entre deux requêtes, celle dont le bloc contient la ligne. */
export const requestAt = (file: HttpFile, line: number): HttpRequest | undefined => file.requests.find((r) => line >= r.from && line <= r.to);

/** Remplace les « {{nom}} ». `special` donne la valeur des noms en « $ », ou undefined s'il ne les connaît pas. */
export function fill(text: string, variables: Record<string, string>, special: (name: string) => string | undefined, within: string[] = []): string {
  return text.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (_all, name: string) => {
    if (within.includes(name)) throw new Error(tr`La variable « ${name} » se contient elle-même`);
    if (name.startsWith('$')) {
      const value = special(name);
      if (value === undefined) throw new Error(tr`« {{${name}}} » n’est pas pris en charge`);
      return value;
    }
    if (variables[name] === undefined) throw new Error(tr`Variable inconnue : « ${name} ». Définissez-la dans le fichier : @${name} = valeur`);
    return fill(variables[name], variables, special, [...within, name]);
  });
}

/** JSON mis en forme sans être converti : un grand nombre ou une clé répétée reste tel que reçu. Rien si le texte n'en est pas. */
export function prettyJson(text: string): string | undefined {
  try {
    JSON.parse(text);
  } catch {
    return undefined;
  }
  const out: string[] = [];
  let depth = 0;
  const newline = () => `\n${'  '.repeat(depth)}`;
  let previous = '';
  for (const [token] of text.matchAll(/"[^"\\]*(?:\\.[^"\\]*)*"|[{}[\],:]|[^\s{}[\],:"]+/g)) {
    const closing = token === '}' || token === ']';
    if (closing) depth--;
    if (closing ? previous !== '{' && previous !== '[' : previous === '{' || previous === '[' || previous === ',') out.push(newline());
    out.push(token === ':' ? ': ' : token);
    if (token === '{' || token === '[') depth++;
    previous = token;
  }
  return out.join('');
}

/** Langage de Monaco qui colore un contenu, d'après son type. */
export function languageOfType(type: string): string {
  const [name] = type.toLowerCase().split(';');
  if (/[/+]json\s*$/.test(name)) return 'json';
  if (/\bhtml\b/.test(name)) return 'html';
  if (/[/+]xml\s*$/.test(name)) return 'xml';
  if (/javascript/.test(name)) return 'javascript';
  if (/\bcss\b/.test(name)) return 'css';
  if (/yaml/.test(name)) return 'yaml';
  return 'plaintext';
}

export const headerOf = (headers: [string, string][], name: string): string | undefined => headers.find(([n]) => n.toLowerCase() === name)?.[1];
