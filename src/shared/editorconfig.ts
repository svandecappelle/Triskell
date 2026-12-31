/** Fichiers « .editorconfig » : https://spec.editorconfig.org. Seules l'indentation et les fins de ligne sont suivies. */

/** Ce que le projet demande pour un fichier ; absent : rien de demandé. */
export interface FileStyle {
  tabs?: boolean;
  indentSize?: number;
  tabSize?: number;
  eol?: 'lf' | 'crlf';
}
type Properties = Record<string, string>;
export interface EditorConfig {
  /** Ne pas chercher plus haut. */
  root: boolean;
  sections: { matches: (path: string) => boolean; properties: Properties }[];
}

export function parseEditorConfig(text: string): EditorConfig {
  const out: EditorConfig = { root: false, sections: [] };
  let properties: Properties | undefined;
  for (const raw of text.replace(/^\ufeff/, '').split(/\r\n|\r|\n/)) {
    const line = raw.trim();
    if (!line || line[0] === '#' || line[0] === ';') continue;
    const header = /^\[(.+)\]$/.exec(line);
    if (header) {
      out.sections.push({ matches: globMatcher(header[1]), properties: (properties = {}) });
      continue;
    }
    const at = line.indexOf('=');
    if (at < 0) continue;
    const key = line.slice(0, at).trim().toLowerCase();
    // La norme n'admet plus de commentaire après une valeur, mais bien des fichiers en ont.
    const value = line.slice(at + 1).trim().split(/\s+[#;]/)[0].toLowerCase();
    if (properties) properties[key] = value;
    else if (key === 'root') out.root = value === 'true';
  }
  return out;
}

/** `configs` : du plus éloigné au plus proche du fichier, avec le chemin du fichier depuis chacun. */
export function styleFrom(configs: { config: EditorConfig; path: string }[]): FileStyle {
  const all: Properties = {};
  for (const { config, path } of configs) for (const s of config.sections) if (s.matches(path)) Object.assign(all, s.properties);
  const size = (value?: string) => (value && /^[1-9]\d?$/.test(value) ? Number(value) : undefined);
  const tabs = { tab: true, space: false }[all.indent_style];
  const width = size(all.tab_width);
  const indentSize = all.indent_size === 'tab' || (tabs && !size(all.indent_size)) ? width : size(all.indent_size);
  const eol = all.end_of_line === 'lf' || all.end_of_line === 'crlf' ? all.end_of_line : undefined;
  return Object.fromEntries(Object.entries({ tabs, indentSize, tabSize: width ?? indentSize, eol }).filter(([, v]) => v !== undefined));
}

const literal = (text: string) => text.replace(/[\\^$.*+?()[\]{}|/-]/g, '\\$&');

/** Un motif sans « / » vaut dans tous les dossiers ; les autres partent du dossier du fichier « .editorconfig ». */
export function globMatcher(glob: string): (path: string) => boolean {
  const ranges: [number, number][] = [];

  /** Fin de l'accolade ouverte en `from`, et ses virgules ; null si elle n'est pas refermée. */
  const braces = (text: string, from: number): { end: number; parts: string[] } | null => {
    const parts: string[] = [];
    let start = from + 1;
    for (let i = start, depth = 0; i < text.length; i++) {
      if (text[i] === '\\') i++;
      else if (text[i] === '{') depth++;
      else if (text[i] === ',' && !depth) parts.push(text.slice(start, i)), (start = i + 1);
      else if (text[i] === '}' && !depth--) return { end: i, parts: [...parts, text.slice(start, i)] };
    }
    return null;
  };

  const source = (text: string): string => {
    let out = '';
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (c === '\\' && i + 1 < text.length) out += literal(text[++i]);
      else if (text.startsWith('/**/', i)) (out += '\\/(?:.*\\/)?'), (i += 3);
      else if (text.startsWith('**', i)) (out += '.*'), i++;
      else if (c === '*') out += '[^\\/]*';
      else if (c === '?') out += '[^\\/]';
      else if (c === '[') {
        const set = /^\[(!?)((?:\\.|[^\]\\/])+)\]/.exec(text.slice(i));
        if (!set) out += '\\[';
        else {
          out += `[${set[1] && '^\\/'}${set[2].replace(/\\?([\\^[\]])/g, '\\$1')}]`;
          i += set[0].length - 1;
        }
      } else if (c === '{') {
        const group = braces(text, i);
        const range = group?.parts.length === 1 && /^([+-]?\d+)\.\.([+-]?\d+)$/.exec(group.parts[0]);
        if (range) {
          ranges.push([Number(range[1]), Number(range[2])].sort((a, b) => a - b) as [number, number]);
          out += '([+-]?(?:0|[1-9]\\d*))';
        } else if (!group) out += '\\{';
        // Une accolade sans virgule se lit telle quelle.
        else out += group.parts.length > 1 ? `(?:${group.parts.map(source).join('|')})` : `\\{${source(group.parts[0])}\\}`;
        if (group) i = group.end;
      } else out += literal(c);
    }
    return out;
  };

  const anchored = glob.includes('/');
  const body = source(glob.replace(/^\//, ''));
  let re: RegExp;
  try {
    re = new RegExp(`^${anchored ? '' : '(?:.*\\/)?'}(?:${body})$`);
  } catch {
    return () => false; // motif mal écrit, par exemple « [z-a] »
  }
  return (path) => {
    const m = re.exec(path);
    return !!m && ranges.every(([low, high], i) => m[i + 1] === undefined || (Number(m[i + 1]) >= low && Number(m[i + 1]) <= high));
  };
}
