/** Aperçu Markdown : où mènent les liens et les images, et les ancres des titres. */

/** Images qu'un fichier Markdown peut montrer, par extension. */
export const IMAGE_TYPES: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', bmp: 'image/bmp', ico: 'image/x-icon', svg: 'image/svg+xml',
};
export const imageType = (path: string): string | undefined => {
  const extension = /\.([^./]+)$/.exec(path)?.[1].toLowerCase() ?? '';
  return Object.hasOwn(IMAGE_TYPES, extension) ? IMAGE_TYPES[extension] : undefined;
};

export type LinkTarget =
  | { kind: 'web'; url: string }
  | { kind: 'anchor'; id: string }
  /** `path` peut sortir du projet : à vérifier avant de le lire. */
  | { kind: 'file'; path: string; anchor?: string };

const decoded = (text: string) => {
  try {
    return decodeURIComponent(text);
  } catch {
    return text; // « 100%.png »
  }
};

/** `from` : fichier qui contient le lien, `root` : son projet, d'où partent les liens en « / ». Rien pour une adresse d'un autre genre (javascript:, file:, C:…). */
export function linkTarget(link: string, from?: string, root?: string): LinkTarget | null {
  // Un navigateur ignore ces caractères : « java\nscript: » ne doit pas passer pour un nom de fichier.
  const text = link.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (text.startsWith('#')) return { kind: 'anchor', id: decoded(text.slice(1)) };
  if (/^(?:https?:)?[\\/]{2}/i.test(text)) {
    const url = /^h/i.test(text) ? text : `https:${text}`;
    return URL.canParse(url) ? { kind: 'web', url: new URL(url).href } : null;
  }
  if (!text || /^[a-z][a-z\d+.-]*:/i.test(text)) return null;
  const [, file, anchor] = /^([^?#]*)(?:\?[^#]*)?(?:#(.*))?$/.exec(text) ?? [];
  if (!file || !from) return null;
  // « \ » sépare aussi les dossiers sous Windows : « ..\ » ne doit pas échapper au calcul.
  const name = decoded(file).replaceAll('\\', '/').replace(/[\u0000-\u001f]/g, '');
  const base = name.startsWith('/') ? root : from.slice(0, from.lastIndexOf('/'));
  if (base === undefined) return null;
  const parts: string[] = [];
  // Les premiers vides de « //serveur/partage » restent ; ceux du lien, non.
  const start = /^\/*/.exec(base)![0];
  for (const part of `${base.slice(start.length)}/${name}`.split('/')) {
    if (part === '..') parts.pop();
    else if (part && part !== '.') parts.push(part);
  }
  return { kind: 'file', path: start + parts.join('/'), anchor: anchor ? decoded(anchor) : undefined };
}

/** Ancre d'un titre, comme sur GitHub ; `seen` numérote celles qui se répètent. */
export function headingId(title: string, seen: Map<string, number>): string {
  const id = title.trim().toLowerCase().replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, '').replaceAll(' ', '-');
  const n = seen.get(id) ?? 0;
  seen.set(id, n + 1);
  return n ? `${id}-${n}` : id;
}
