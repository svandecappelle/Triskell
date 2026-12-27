/** Emplacement cité par un compilateur, un linter ou une trace ; `start` et `end` bornent le texte à souligner. */
export interface FileLink {
  start: number;
  end: number;
  path: string;
  line: number;
  column?: number;
}

/** Adresses web citées, avec les « localhost:8080 » sans http. */
export function webLinks(text: string): { start: number; end: number; url: string }[] {
  return [...text.matchAll(/https?:\/\/[^\s"'`<>«»]+|(?<![\w.:/-])(?:localhost|127\.0\.0\.1|0\.0\.0\.0):\d{2,5}(?![\w:])(?:\/[^\s"'`<>«»]*)?/g)].flatMap((m) => {
    let shown = m[0].replace(/[.,;:!?]+$/, '');
    // Parenthèse ou crochet qui entoure l'adresse, sans en faire partie.
    while (/[)\]]$/.test(shown) && shown.split(shown.at(-1)!).length > shown.split(shown.at(-1) === ')' ? '(' : '[').length) shown = shown.slice(0, -1).replace(/[.,;:!?]+$/, '');
    const url = /^http/.test(shown) ? shown : `http://${shown}`;
    return URL.canParse(url) ? [{ start: m.index, end: m.index + shown.length, url }] : [];
  });
}

const FORMS = [
  // Trace Python.
  /File "([^"]+)", line (\d+)/g,
  // Perl : « at lib/Calc.pm line 5. »
  /(?<=\bat )(\S+) line (\d+)/g,
  // Go, make, ruff, gcc, pytest… : « chemin:ligne » ou « chemin:ligne:colonne ».
  /(?<![^\s:"'`()[\]<>«»,;=|])((?:[A-Za-z]:(?=[\\/]))?[^\s:"'`()[\]<>«»,;=|]+):(\d+)(?::(\d+))?/g,
];

/** Le texte seul ne dit pas si le fichier existe : à vérifier ensuite. */
export function fileLinks(text: string): FileLink[] {
  const found: FileLink[] = [];
  for (const form of FORMS) {
    for (const m of text.matchAll(form)) {
      const [all, path, line, column] = m;
      const start = m.index;
      const end = start + all.length;
      // Une heure (12:30:45) ou une adresse (http://hôte:80) n'est pas un fichier.
      if (!/\p{L}/u.test(path) || path.startsWith('//') || Number(line) < 1) continue;
      if (found.some((f) => start < f.end && end > f.start)) continue;
      found.push({ start, end, path, line: Number(line), column: column ? Number(column) : undefined });
    }
  }
  return found.sort((a, b) => a.start - b.start);
}
