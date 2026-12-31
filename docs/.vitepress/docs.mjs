/** Ce que le site et le wiki lisent dans docs/ : les pages, leur menu et leurs ancres. */
import { globSync, readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { fileURLToPath } from 'node:url';

export const DOCS = fileURLToPath(new URL('../', import.meta.url));
export const REPOSITORY = 'https://github.com/svandecappelle/Triskell';
export const LANGUAGES = { fr: 'Français', en: 'English' };

export const read = (page) => readFileSync(DOCS + page, 'utf8').replaceAll('\r\n', '\n');
export const pages = (language) => globSync(`${language}/**/*.md`, { cwd: DOCS }).map((p) => p.replaceAll('\\', '/')).sort();
export const titleOf = (page) => JSON.parse(/^title: (".*")$/m.exec(read(page))[1]);

/** Menu d'une langue : les titres « ### » de son sommaire, et les liens dessous. Une page oubliée ou en double arrête tout. */
export function menu(language) {
  const groups = [];
  for (const line of read(`${language}/index.md`).split('\n')) {
    const group = /^### (.+)$/.exec(line);
    const link = /^- \[([^\]]+)\]\(([^)#]+\.md)\)/.exec(line);
    if (group) groups.push({ text: group[1], pages: [] });
    else if (link && groups.length) groups.at(-1).pages.push({ text: link[1], page: posix.join(language, link[2]) });
  }
  const listed = groups.flatMap((g) => g.pages.map((p) => p.page)).concat(`${language}/index.md`).sort();
  if (listed.join() !== pages(language).join()) throw new Error(`Le sommaire de docs/${language}/index.md ne correspond pas aux fichiers : ${[...new Set(listed).symmetricDifference(new Set(pages(language)))].join(', ') || 'page en double'}`);
  return groups;
}

/** Ancre d'un titre, comme GitHub : les liens valent alors dans le dépôt, sur le site et dans le wiki. */
export const slug = (title) => title.trim().toLowerCase().replace(/[^\p{L}\p{M}\p{N}\s_-]/gu, '').replace(/\s/g, '-');
