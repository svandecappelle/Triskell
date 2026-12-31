/** Aperçu d'un fichier Markdown. Le texte vient du projet : rien de ce qu'il contient ne s'exécute ni ne touche au reste de la fenêtre. */
import createDOMPurify from 'dompurify';
import { Marked } from 'marked';
import * as monaco from 'monaco-editor';
import { headingId, linkTarget } from '../shared/markdown';
import { api, basename, folderOf, isUntitled, shownPath } from './context';
import type { Doc } from './editor-group';
import { cleanError, h, icon } from './ui';
import { tr } from '../shared/i18n';

const MAX_TEXT = 1_000_000;
/** Au-delà, un bloc de code reste sans couleurs. */
const MAX_CODE = 50_000;
/** Préfixe des ancres, ajouté aussi par DOMPurify : un titre « app » ne doit pas prendre la place de #app. */
const ANCHOR = 'user-content-';

const marked = new Marked({ gfm: true, async: false });
const purify = createDOMPurify(window);
// Une classe ferait passer un élément pour une partie de l'interface : seul le langage d'un bloc de code en garde une.
purify.addHook('uponSanitizeAttribute', (_node, data) => {
  if (data.attrName === 'class' && !/^language-\S+$/.test(data.attrValue)) data.keepAttr = false;
});
/** Listes fermées, sans « style », formulaires, médias ni SVG. */
const ALLOWED = {
  ALLOWED_TAGS: ['a', 'abbr', 'b', 'blockquote', 'br', 'caption', 'cite', 'code', 'col', 'colgroup', 'dd', 'del', 'details', 'dfn', 'div', 'dl', 'dt', 'em', 'figcaption', 'figure', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'i', 'img', 'input', 'ins', 'kbd', 'li', 'mark', 'ol', 'p', 'pre', 'q', 's', 'samp', 'small', 'span', 'strike', 'strong', 'sub', 'summary', 'sup', 'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'tr', 'tt', 'u', 'ul', 'var', 'wbr'],
  ALLOWED_ATTR: ['align', 'alt', 'checked', 'class', 'colspan', 'height', 'href', 'id', 'name', 'open', 'reversed', 'rowspan', 'src', 'start', 'title', 'type', 'valign', 'width'],
  ALLOW_DATA_ATTR: false,
  ALLOW_ARIA_ATTR: false,
  SANITIZE_NAMED_PROPS: true,
};

/** Markdown mis en forme et assaini, dans un document inerte : aucune image n'y est encore demandée. */
function toFragment(text: string): DocumentFragment {
  const fragment = purify.sanitize(marked.parse(text) as string, { ...ALLOWED, RETURN_DOM_FRAGMENT: true })!;
  for (const input of fragment.querySelectorAll('input')) {
    if (input.getAttribute('type') === 'checkbox') input.disabled = true;
    else input.remove();
  }
  const seen = new Map<string, number>();
  for (const title of fragment.querySelectorAll('h1, h2, h3, h4, h5, h6')) {
    const id = headingId(title.textContent, seen);
    if (id && !title.id) title.id = ANCHOR + id;
  }
  return fragment;
}

const languageNamed = (name: string) => monaco.languages.getLanguages().find((l) => l.id === name || l.aliases?.some((a) => a.toLowerCase() === name) || l.extensions?.includes(`.${name}`))?.id;

/** Colore un bloc de code comme dans l'éditeur, dont il suit alors le thème. */
async function colorize(code: Element): Promise<void> {
  const language = languageNamed(code.className.replace('language-', '').toLowerCase());
  const text = code.textContent.replace(/\n$/, '');
  if (!language || !text || text.length > MAX_CODE) return;
  const colored = document.createElement('code');
  // Monaco échappe le texte. Une tabulation y vaut une espace, pour que chaque caractère garde sa place.
  colored.innerHTML = await monaco.editor.colorize(text, language, { tabSize: 1 });
  for (const br of colored.querySelectorAll('br')) br.replaceWith('\n');
  if (colored.textContent.replace(/\n$/, '').length !== text.length) return;
  // Monaco met des espaces insécables : on remet le texte d'origine, pour qu'une commande copiée fonctionne.
  const nodes = document.createTreeWalker(colored, NodeFilter.SHOW_TEXT);
  for (let at = 0; nodes.nextNode(); ) {
    const node = nodes.currentNode as Text;
    node.data = text.slice(at, (at += node.length));
  }
  code.replaceChildren(...colored.childNodes);
}

/** Ce qui tient la place d'une image absente, et dit pourquoi. */
function missing(img: HTMLImageElement, reason: string, url?: string): HTMLElement {
  const content = [icon('file-media'), img.alt || 'image'];
  const title = [img.title, reason, url].filter(Boolean).join('\n');
  // Déjà dans un lien : c'est lui qui compte.
  return url && !img.closest('a') ? h('a', { class: 'md-missing', title, href: url }, ...content) : h('span', { class: 'md-missing', title }, ...content);
}

interface Picture {
  url?: string;
  error?: string;
  loading: Promise<void>;
}

export class MarkdownPreview {
  private readonly body = h('article', {});
  readonly element = h('div', { class: 'markdown', tabIndex: 0, hidden: true, role: 'document', ariaLabel: tr`Aperçu Markdown` }, this.body);
  onWeb: (url: string) => void = () => {};
  onFile: (path: string, anchor?: string) => void = () => {};
  private doc?: Doc;
  private listener?: monaco.IDisposable;
  private pictures = new Map<string, Picture>();
  /** Endroit à montrer dès que le texte sera affiché : défilement, ou ancre. */
  private pending?: number | string;
  private timer?: number;
  private delay = 100;
  private busy = false;
  private again = false;

  constructor() {
    this.element.addEventListener('click', (e) => {
      const link = (e.target as Element).closest('a[href]');
      if (!link) return;
      e.preventDefault();
      const target = this.target(link.getAttribute('href')!);
      if (target?.kind === 'web') this.onWeb(target.url);
      else if (target?.kind === 'anchor') this.reveal(target.id);
      else if (target?.path === this.doc?.path) this.reveal(target?.anchor ?? '');
      else if (target) this.onFile(target.path, target.anchor);
    });
  }

  /** `at` : défilement à retrouver, ou ancre à montrer. */
  show(doc: Doc | undefined, at?: number | string): void {
    this.listener?.dispose();
    this.element.hidden = !doc;
    if (doc !== this.doc) {
      this.body.replaceChildren();
      this.pictures.clear();
    }
    this.doc = doc;
    this.pending = at;
    this.listener = doc?.model.onDidChangeContent(() => (this.timer ??= window.setTimeout(() => void this.render(), this.delay)));
    if (doc) void this.render();
  }

  get position(): number | string {
    return this.pending ?? this.element.scrollTop;
  }

  setFont({ fontSize }: { fontSize?: number }): void {
    if (fontSize) this.element.style.fontSize = `${fontSize}px`;
  }

  /** Fichiers modifiés sur le disque : une image peut avoir changé, ou être arrivée. */
  filesChanged(paths: string[]): void {
    if (paths.filter((p) => this.pictures.delete(p)).length) void this.render();
  }

  private target = (link: string) => {
    const { path } = this.doc!;
    return isUntitled(path) ? linkTarget(link) : linkTarget(link, path, folderOf(path)?.root);
  };

  /** Montre un titre ou un repère ; vide : le début. */
  reveal(id: string): void {
    const at = [...this.body.querySelectorAll('[id], [name]')].find((e) => [e.id, e.getAttribute('name')].includes(ANCHOR + id));
    if (at) at.scrollIntoView();
    else if (!id || id === 'top') this.element.scrollTop = 0;
  }

  /** Un rendu à la fois : pendant une frappe continue, l'aperçu avance quand même. */
  private async render(): Promise<void> {
    clearTimeout(this.timer);
    this.timer = undefined;
    const { doc } = this;
    if (!doc) return;
    if (this.busy) return void (this.again = true);
    this.busy = true;
    const start = performance.now();
    try {
      const content = await this.build(doc);
      if (doc === this.doc) this.body.replaceChildren(content);
    } catch (e) {
      if (doc === this.doc) this.body.replaceChildren(h('p', { class: 'error-text' }, tr`Aperçu impossible : ${cleanError(e)}`));
    }
    if (doc === this.doc) {
      const { pending } = this;
      this.pending = undefined;
      if (typeof pending === 'string') this.reveal(pending);
      else if (pending !== undefined) this.element.scrollTop = pending;
    }
    // Un long fichier laisse du temps à la frappe.
    this.delay = Math.max(100, Math.min(1000, 2 * (performance.now() - start)));
    this.busy = false;
    if (this.again) {
      this.again = false;
      void this.render();
    }
  }

  private async build(doc: Doc): Promise<DocumentFragment> {
    const text = doc.model.getValue();
    if (text.length > MAX_TEXT) throw new Error(tr`fichier trop long (plus d’un million de caractères)`);
    const content = toFragment(text);
    for (const link of content.querySelectorAll('a[href]')) {
      const target = this.target(link.getAttribute('href')!);
      // Montre où mène le lien, quoi que dise son texte.
      if (!target) link.removeAttribute('href');
      else if (target.kind !== 'anchor') link.setAttribute('title', [link.getAttribute('title'), target.kind === 'web' ? target.url : shownPath(target.path)].filter(Boolean).join('\n'));
    }
    const used = new Set<string>();
    for (const img of content.querySelectorAll('img')) this.place(img, used);
    for (const path of this.pictures.keys()) if (!used.has(path)) this.pictures.delete(path);
    await Promise.all([...content.querySelectorAll('pre > code[class]')].map(colorize));
    return content;
  }

  /** Les images du projet sont lues par le processus principal ; celles du web ne sont pas demandées. */
  private place(img: HTMLImageElement, used: Set<string>): void {
    const source = img.getAttribute('src') ?? '';
    if (/^data:image\//i.test(source)) return;
    img.removeAttribute('src');
    const target = this.target(source);
    if (target?.kind === 'web') return img.replaceWith(missing(img, tr`Image du web, non chargée`, target.url));
    if (target?.kind !== 'file' || !folderOf(target.path)) {
      return img.replaceWith(missing(img, isUntitled(this.doc!.path) ? tr`Enregistrez le fichier pour voir ses images` : tr`Image hors du projet, non chargée`));
    }
    const { path } = target;
    used.add(path);
    let picture = this.pictures.get(path);
    if (!picture) {
      const added: Picture = {
        loading: api.readImage(path).then((url) => void (added.url = url), (e) => {
          const reason = cleanError(e);
          added.error = tr`${reason.startsWith('ENOENT') ? tr`Image introuvable` : reason} : ${shownPath(path)}`;
        }),
      };
      this.pictures.set(path, (picture = added));
    }
    const { loading } = picture;
    const put = ({ url, error }: Picture) => (url ? (img.src = url) : img.replaceWith(missing(img, error!)));
    img.alt ||= basename(path);
    if (picture.url || picture.error) put(picture);
    else void loading.then(() => put(picture));
  }
}
