/** Marque-pages : suivre une ligne pendant que son texte change. */
export interface Bookmark {
  line: number;
  /** Texte de la ligne, pour la reconnaître si le fichier change pendant qu'il est fermé. */
  text: string;
}
export interface TextChange {
  range: { startLineNumber: number; startColumn: number; endLineNumber: number; endColumn: number };
  text: string;
}

/** Nouvelle place d'une ligne après des modifications faites ensemble. */
export function follow(line: number, changes: readonly TextChange[]): number {
  let at = line;
  // Toutes sont données par rapport au texte d'avant : de bas en haut, aucune ne déplace les suivantes.
  for (const { range: r, text } of [...changes].sort((a, b) => b.range.startLineNumber - a.range.startLineNumber || b.range.startColumn - a.range.startColumn)) {
    const added = text.split('\n').length - 1;
    // Ce qui s'arrête au tout début de la ligne la laisse entière : elle est seulement poussée.
    const pushed = line > r.endLineNumber || (line === r.endLineNumber && r.endColumn === 1);
    if (pushed) at += added - (r.endLineNumber - r.startLineNumber);
    else if (line > r.startLineNumber) at = r.startLineNumber;
  }
  return Math.max(1, at);
}

/** Ligne qui porte encore ce texte, au plus près de l'ancienne ; à défaut, l'ancienne. */
export function relocate({ line, text }: Bookmark, lines: string[]): number {
  const same = (n: number) => lines[n - 1]?.trim() === text;
  const last = Math.max(1, Math.min(line, lines.length));
  if (!text || same(line)) return last;
  for (let d = 1; d < lines.length; d++) {
    if (same(line - d)) return line - d;
    if (same(line + d)) return line + d;
  }
  return last;
}
