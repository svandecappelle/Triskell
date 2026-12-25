/** Classes et fonctions d'un texte Python, repérées par leur retrait. */
export interface PythonBlock {
  /** Indice de la ligne, à partir de 0. */
  line: number;
  indent: number;
  kind: 'class' | 'def';
  name: string;
  /** Fin de la ligne, après le nom. */
  rest: string;
  /** Classes autour ; `undefined` s'il est dans une fonction. */
  classes?: string[];
}

const BLOCK = /^(\s*)(class|(?:async\s+)?def)\s+([\p{L}_][\p{L}\p{N}_]*)(.*)/u;

/** `other` reçoit les lignes de code qui n'ouvrent ni classe ni fonction. */
export function pythonBlocks(lines: string[], other: (text: string, line: number) => void = () => {}): PythonBlock[] {
  const out: PythonBlock[] = [];
  const open: PythonBlock[] = [];
  let quote = '';
  lines.forEach((text, line) => {
    const inside = quote;
    // Un exemple de code dans une chaîne ne compte pas.
    quote = openQuote(text, quote);
    // Une ligne vide, un commentaire ou la fin d'une liste sur plusieurs lignes ne ferme pas de bloc.
    if (inside || /^\s*(?:$|[#)\]}])/.test(text)) return;
    const indent = text.search(/\S/);
    while (open.length && open.at(-1)!.indent >= indent) open.pop();
    const m = BLOCK.exec(text);
    if (!m) return other(text, line);
    const kind = m[2] === 'class' ? 'class' : 'def';
    const block: PythonBlock = { line, indent, kind, name: m[3], rest: m[4], classes: open.some((b) => b.kind === 'def') ? undefined : open.map((b) => b.name) };
    out.push(block);
    open.push(block);
  });
  return out;
}

/** Guillemets triples encore ouverts à la fin de la ligne. */
function openQuote(text: string, quote: string): string {
  if (!quote && !text.includes('"""') && !text.includes("'''")) return '';
  const next = new RegExp(TOKENS, 'g');
  for (;;) {
    if (quote) {
      const end = text.indexOf(quote, next.lastIndex);
      if (end < 0) return quote;
      next.lastIndex = end + 3;
      quote = '';
    }
    const token = next.exec(text)?.[0];
    if (!token) return '';
    if (token === '"""' || token === "'''") quote = token;
  }
}
/** Guillemets triples, ou ce qui peut en contenir sans en ouvrir : chaîne ordinaire, commentaire. */
const TOKENS = /"""|'''|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|#.*/;
