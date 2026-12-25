export interface MakeTarget {
  name: string;
  description: string;
}

/** Cibles à proposer, lues sans lancer make : ni règles génériques, ni fichiers produits, sauf s'ils sont déclarés .PHONY. */
export function makeTargets(text: string): MakeTarget[] {
  const targets = new Map<string, string>();
  const phony = new Set<string>();
  let comment = '';
  let define = false;
  for (const line of text.replace(/\\\r?\n/g, ' ').split(/\r?\n/)) {
    if (define || /^\s*define\b/.test(line)) {
      define = !/^\s*endef\b/.test(line);
      continue;
    }
    const note = /^#+\s*(.*)/.exec(line);
    if (note) {
      comment = note[1].trim();
      continue;
    }
    // « : », « :: » ou « &: », mais pas l'affectation « := » ou « ::= ».
    const rule = /^([\w.%/][^:=#$()\t]*?)\s*&?::?(?![:=])(.*)/.exec(line);
    if (rule) {
      const [, names, rest] = rule;
      const list = names.split(/\s+/);
      if (names === '.PHONY') rest.replace(/#.*/, '').trim().split(/\s+/).forEach((n) => phony.add(n));
      else {
        const description = /##\s*(.*)/.exec(rest)?.[1].trim() || comment;
        for (const name of list) if (!targets.get(name)) targets.set(name, description);
      }
    }
    comment = '';
  }
  return [...targets].filter(([name]) => !name.startsWith('.') && !name.includes('%') && (phony.has(name) || !/[./]/.test(name)))
    .map(([name, description]) => ({ name, description }));
}
