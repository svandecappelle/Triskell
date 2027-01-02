/** Plan d'un fichier : ses déclarations en arbre, et lesquelles entourent une ligne. */
import type { CodeSymbol } from './symbols';

export interface OutlineItem {
  name: string;
  /** Nom d'icône, sans « symbol- ». */
  icon: string;
  line: number;
  column: number;
  /** Dernière ligne. */
  end: number;
  children: OutlineItem[];
}

/** Sans serveur de langage : chaque déclaration va jusqu'à la suivante, et se range sous son conteneur. */
export function outlineOf(symbols: CodeSymbol[], lines: number): OutlineItem[] {
  const top: OutlineItem[] = [];
  const named = new Map<string, OutlineItem>();
  const items = symbols.map((s) => ({ s, item: { name: s.name, icon: s.kind === 'struct' ? 'structure' : s.kind, line: s.line, column: s.column, end: lines, children: [] } as OutlineItem }));
  for (const { s, item } of items) if (!['function', 'method', 'variable', 'constant', 'property'].includes(s.kind)) named.set(s.container ? `${s.container}.${s.name}` : s.name, item);
  items.forEach(({ s, item }, i) => {
    item.end = Math.max(item.line, (items[i + 1]?.item.line ?? lines + 1) - 1);
    const parent = s.container === undefined ? undefined : named.get(s.container);
    if (parent && parent !== item) parent.children.push(item);
    else top.push(item);
  });
  // Une classe Python contient ses méthodes ; une méthode Go est écrite hors de son type.
  const grow = (item: OutlineItem): number => {
    for (const c of item.children) {
      const end = grow(c);
      if (c.line === item.end + 1) item.end = end;
    }
    return item.end;
  };
  top.forEach(grow);
  return top;
}

/** Titres d'un texte Markdown, hors des blocs de code. */
export function headings(text: string): OutlineItem[] {
  const top: OutlineItem[] = [];
  const open: { level: number; item: OutlineItem }[] = [];
  const lines = text.split(/\r?\n/);
  let fence = '';
  const close = (level: number, end: number) => {
    while (open.length && open[open.length - 1].level >= level) open.pop()!.item.end = end;
  };
  lines.forEach((l, i) => {
    const mark = /^ {0,3}(`{3,}|~{3,})/.exec(l)?.[1];
    if (fence) return void (mark && mark[0] === fence[0] && mark.length >= fence.length && !l.trim().slice(mark.length) && (fence = ''));
    if (mark) return void (fence = mark);
    const m = /^ {0,3}(#{1,6})\s+(.+?)(?:\s+#+)?\s*$/.exec(l);
    if (!m) return;
    const level = m[1].length;
    close(level, i);
    const item: OutlineItem = { name: m[2], icon: 'string', line: i + 1, column: 1, end: lines.length, children: [] };
    (open[open.length - 1]?.item.children ?? top).push(item);
    open.push({ level, item });
  });
  return top;
}

/** Déclarations qui entourent cette ligne, de la plus large à la plus proche. */
export function enclosing(items: OutlineItem[], line: number): OutlineItem[] {
  for (const item of items) {
    const inside = enclosing(item.children, line);
    // Une méthode rangée sous son type peut être écrite loin de lui.
    if (inside.length || (item.line <= line && line <= item.end)) return [item, ...inside];
  }
  return [];
}
