/** Emplacement cité par un compilateur, un linter ou une trace ; `start` et `end` bornent le texte à souligner. */
export interface FileLink {
  start: number;
  end: number;
  path: string;
  line: number;
  column?: number;
}

const FORMS = [
  // Trace Python.
  /File "([^"]+)", line (\d+)/g,
  // Perl : « at lib/Calc.pm line 5. »
  /(?<=\bat )(\S+) line (\d+)/g,
  // Go, make, ruff, gcc, pytest… : « chemin:ligne » ou « chemin:ligne:colonne ».
  /(?<![^\s:"'`()[\]<>«»,;=|])([^\s:"'`()[\]<>«»,;=|]+):(\d+)(?::(\d+))?/g,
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
