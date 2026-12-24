export interface IconMap {
  names: Record<string, string>;
  suffixes: Record<string, string>;
  prefixes: Record<string, string>;
}

/** Icône et couleur d'un fichier : nom exact, puis début de nom (Dockerfile.dev), puis extension la plus longue. */
export function fileIcon(map: IconMap, name: string): { image: string; color: string } {
  const found = lookup(map, name) ?? 'default white';
  const [image, color] = found.split(' ');
  return { image, color };
}

function lookup({ names, suffixes, prefixes }: IconMap, name: string): string | undefined {
  if (Object.hasOwn(names, name)) return names[name];
  for (let end = name.length; end > 0; end--) {
    if ((end === name.length || /[^\p{L}\p{N}]/u.test(name[end])) && Object.hasOwn(prefixes, name.slice(0, end))) return prefixes[name.slice(0, end)];
  }
  const lower = name.toLowerCase();
  if (/^test_.*\.py$/.test(lower) || lower === 'conftest.py') return 'python orange';
  for (let i = 0; i < lower.length; i++) {
    if ((lower[i] === '.' || lower[i] === '_') && Object.hasOwn(suffixes, lower.slice(i))) return suffixes[lower.slice(i)];
  }
  return undefined;
}
