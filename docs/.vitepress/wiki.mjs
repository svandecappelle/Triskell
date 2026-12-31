/**
 * Écrit docs/ sous la forme d'un wiki GitHub : node .vitepress/wiki.mjs <dossier>.
 * Un wiki n'a ni dossiers ni en-têtes : chaque page porte son titre, et les liens deviennent des adresses complètes.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { DOCS, LANGUAGES, menu, pages, read, REPOSITORY, slug, titleOf } from './docs.mjs';

const MARK = '<!-- Page produite depuis docs/ : ne pas la modifier ici. -->';
const out = process.argv[2];
if (!out) throw new Error('Dossier du wiki ?');

const HOME = { fr: 'Documentation en français', en: 'English documentation' };
const all = Object.keys(LANGUAGES).flatMap((language) => pages(language).map((page) => ({ language, page, title: page === `${language}/index.md` ? HOME[language] : titleOf(page) })));
const names = new Map(all.map(({ language, page, title }) => {
  // Même titre dans les deux langues, « Git » par exemple : le nom précise laquelle.
  const shared = all.some((o) => o.page !== page && o.title.toLowerCase() === title.toLowerCase());
  return [page, `${title}${shared ? ` ${language}` : ''}`.replace(/[\\/:*?"<>|#%]/g, ' ').trim().replace(/\s+/g, '-')];
}));
if (new Set([...names.values()].map((n) => n.toLowerCase())).size !== names.size) throw new Error('Deux pages du wiki auraient le même nom');
const address = (page) => `${REPOSITORY}/wiki/${encodeURIComponent(names.get(page))}`;

/** Applique `change` hors des blocs de code. */
const outsideCode = (text, change) => text.split(/(^```[^]*?^```$)/m).map((part, i) => (i % 2 ? part : change(part))).join('');
const anchors = (page) => {
  const found = [];
  outsideCode(read(page), (part) => (found.push(...[...part.matchAll(/^#+ (.+)$/gm)].map((m) => slug(m[1]))), part));
  return found;
};
function convert(page) {
  const body = read(page).replace(/^---\n[^]*?\n---\n/, '').replace(/^\s*# .+\n+/, '');
  return outsideCode(body, (part) => part.replace(/(!?)\[([^\]]*)\]\(([^)\s]+)\)/g, (whole, image, text, target) => {
    if (/^[a-z]+:/i.test(target)) return whole;
    const [path, anchor] = target.split('#');
    const to = path ? posix.join(posix.dirname(page), path) : page;
    if (image && existsSync(DOCS + to)) return `![${text}](${REPOSITORY.replace('github.com', 'raw.githubusercontent.com')}/main/docs/${to})`;
    if (!names.has(to)) throw new Error(`docs/${page} : lien vers une page absente, ${target}`);
    if (anchor && !anchors(to).includes(decodeURIComponent(anchor))) throw new Error(`docs/${page} : ancre absente, ${target}`);
    return `[${text}](${path ? address(to) : ''}${anchor ? `#${anchor}` : ''})`;
  }));
}

const files = new Map(all.map(({ page }) => [`${names.get(page)}.md`, convert(page)]));
const languages = Object.keys(LANGUAGES);
files.set('Home.md', `${languages.map((l) => `- [${HOME[l]}](${address(`${l}/index.md`)})`).join('\n')}\n`);
files.set('_Sidebar.md', languages.map((l) => `<details>\n<summary><b>${LANGUAGES[l]}</b></summary>\n\n[${HOME[l]}](${address(`${l}/index.md`)})\n\n${menu(l).map((g) => `**${g.text}**\n\n${g.pages.map((p) => `- [${p.text}](${address(p.page)})`).join('\n')}\n`).join('\n')}\n</details>\n`).join('\n'));
files.set('_Footer.md', `Ce wiki est produit depuis [docs/](${REPOSITORY}/tree/main/docs) : proposez-y vos corrections. · This wiki is generated from [docs/](${REPOSITORY}/tree/main/docs): please send corrections there.\n`);

mkdirSync(out, { recursive: true });
// Seules les pages déjà produites d'ici sont remplacées : une page écrite à la main dans le wiki reste.
for (const name of readdirSync(out).filter((f) => f.endsWith('.md'))) {
  const ours = readFileSync(join(out, name), 'utf8').startsWith(MARK);
  if (ours) rmSync(join(out, name));
  else if (files.has(name) && name !== 'Home.md') throw new Error(`${name} a été écrit à la main dans le wiki : renommez-le ou supprimez-le`);
}
for (const [name, text] of files) writeFileSync(join(out, name), `${MARK}\n\n${text}`);
console.log(`${files.size} fichiers dans ${out}`);
