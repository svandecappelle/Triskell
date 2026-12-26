/** Découpe une ligne d'arguments en respectant les guillemets. */
export function splitArgs(text: string): string[] {
  return [...text.matchAll(/(?:[^\s"']+|"(?:\\.|[^"\\])*"|'[^']*')+/g)].map((m) =>
    m[0].replace(/"((?:\\.|[^"\\])*)"|'([^']*)'/g, (_, d, s) => (d !== undefined ? d.replace(/\\(.)/g, '$1') : s)));
}

/** Protège un mot pour le shell, si nécessaire. */
export const quote = (s: string) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);

export function fuzzyScore(query: string, text: string): number {
  const t = text.toLowerCase();
  const at = t.indexOf(query);
  if (at >= 0) return 1000 - at - (t.length - query.length) * 0.5 > 0 ? 1000 - at - (t.length - query.length) * 0.5 : 1;
  let score = 0;
  let from = 0;
  for (const c of query) {
    const i = t.indexOf(c, from);
    if (i < 0) return 0;
    score += i === from ? 5 : /[/_.:\-\s]/.test(t[i - 1] ?? '/') || text[i] !== t[i] ? 4 : 1;
    from = i + 1;
  }
  return score;
}

/** Seuls les retours à la ligne changent : relire le JSON arrondirait les grands nombres. */
export function pretty(json: string): string {
  try {
    JSON.parse(json);
  } catch {
    return json;
  }
  let depth = 0;
  const line = () => `\n${'  '.repeat(depth)}`;
  return json.replace(/"(?:[^"\\]|\\.)*"|[[{]\s*[\]}]|[[\]{},:]|\s+|[^\s"[\]{},:]+/g, (token) => {
    if (/^\s+$/.test(token)) return '';
    if (/^[[{]\s*[\]}]$/.test(token)) return token[0] + token.at(-1);
    if (token === '{' || token === '[') return (depth++, token + line());
    if (token === '}' || token === ']') return (depth--, line() + token);
    if (token === ',') return token + line();
    return token === ':' ? ': ' : token;
  });
}
