/** Éditeur de thème, à droite de la fenêtre : chaque couleur se choisit et se voit aussitôt dans tout Triskell. */
import { BUILTIN, type Colors, customFrom, HEX, hardToRead, normalize, resolveTheme, SECRET_THEME, type Syntax, themeOf } from '../shared/themes';
import { tr } from '../shared/i18n';
import { api, workspace } from './context';
import { currentTheme, previewTheme, setColors } from './theme';
import { attempt, h, icon, iconButton, toast } from './ui';

const INTERFACE: Record<keyof Colors, string> = {
  bg: tr`Fond de l’éditeur`, side: tr`Barre latérale et menus`, panel: tr`Panneau du bas`, line: tr`Bordures`,
  text: tr`Texte`, muted: tr`Texte discret`, accent: tr`Accent`, accentText: tr`Texte sur l’accent`, hover: tr`Ligne survolée`, selection: tr`Sélection`,
  error: tr`Erreurs`, warning: tr`Avertissements`, ok: tr`Réussites`,
};
const CODE: Record<keyof Syntax, string> = {
  comment: tr`Commentaires`, keyword: tr`Mots-clés`, string: tr`Chaînes de texte`, number: tr`Nombres`, type: tr`Types`, variable: tr`Variables`, operator: tr`Opérateurs`,
};
const LABELS: Record<string, string> = { ...INTERFACE, ...CODE };

interface Row {
  show(color: string): void;
  warn(text: string): void;
}

export class ThemeEditor {
  readonly element = h('aside', { class: 'theme-editor', hidden: true, ariaLabel: tr`Éditeur de thème` });
  /** Réapplique le thème : l'aperçu pendant la modification, puis celui des réglages. */
  onPreview: () => void = () => {};
  onSaved: (id: string) => Promise<void> = async () => {};
  onClosed: () => void = () => {};
  /** Thème modifié ; absent pour un nouveau. */
  private id?: string;
  private colors!: Colors;
  private syntax!: Syntax;
  private frame = 0;
  private readonly rows = new Map<string, Row>();
  private readonly name = h('input', { type: 'text', spellcheck: false, ariaLabel: tr`Nom du thème` });

  get editing(): boolean {
    return !this.element.hidden;
  }

  /** Un thème à soi se modifie ; un thème intégré, ou celui du projet, sert de départ à un nouveau. */
  async open(): Promise<void> {
    if (this.editing) return this.name.focus();
    const own = await api.userThemes();
    const chosen = workspace.settings.theme;
    const { theme } = currentTheme();
    const mine = Object.hasOwn(own, chosen);
    // Ses propres couleurs ne bougent pas : un mauvais essai ne doit pas cacher de quoi le corriger.
    setColors(this.element, BUILTIN[theme.base]);
    this.element.style.colorScheme = theme.base;
    this.start(mine ? chosen : undefined, mine ? theme.label : '', theme.colors, theme.syntax);
  }

  private start(id: string | undefined, label: string, colors: Colors, syntax: Syntax): void {
    this.id = id;
    this.colors = { ...colors };
    this.syntax = { ...syntax };
    this.name.value = label;
    this.name.placeholder = tr`Mon thème`;
    this.build();
    this.element.hidden = false;
    this.preview();
    this.name.focus();
    this.name.select();
  }

  private build(): void {
    this.rows.clear();
    const themes = { ...Object.fromEntries(Object.entries(BUILTIN).filter(([id]) => id !== SECRET_THEME)), ...workspace.settings.themes };
    const from = h('select', { onchange: () => {
      const { theme } = resolveTheme(from.value, workspace.settings.themes);
      this.colors = { ...theme.colors };
      this.syntax = { ...theme.syntax };
      from.value = '';
      this.preview();
    } }, h('option', { value: '' }, tr`Choisir…`), ...Object.entries(themes).map(([value, t]) => h('option', { value }, t.label || value)));
    this.element.replaceChildren(
      h('header', {}, h('h2', {}, this.id ? tr`Modifier le thème` : tr`Nouveau thème`), iconButton('close', tr`Fermer sans enregistrer`, () => this.close())),
      h('div', { class: 'theme-fields' },
        h('label', {}, tr`Nom`, this.name),
        h('label', {}, tr`Reprendre les couleurs de`, from),
        h('h3', {}, tr`Interface`), ...Object.keys(INTERFACE).map((key) => this.row(this.colorsOf('colors'), key)),
        h('h3', {}, tr`Code`), ...Object.keys(CODE).map((key) => this.row(this.colorsOf('syntax'), key))),
      h('footer', {},
        this.id && iconButton('copy', tr`Dupliquer : en faire un nouveau thème`, () => this.start(undefined, tr`${this.name.value} (copie)`, this.colors, this.syntax)),
        this.id && iconButton('trash', tr`Supprimer ce thème`, () => void this.remove()),
        h('span', { class: 'spacer' }),
        h('button', { onclick: () => this.close() }, tr`Annuler`),
        h('button', { class: 'primary', onclick: () => void this.save() }, tr`Enregistrer`)),
    );
  }

  /** Lu à chaque fois : « Reprendre les couleurs de » remplace l'objet. */
  private colorsOf(section: 'colors' | 'syntax'): () => Record<string, string> {
    return () => this[section];
  }

  private row(values: () => Record<string, string>, key: string): HTMLElement {
    const set = (color: string) => {
      values()[key] = color;
      this.preview();
    };
    // Le sélecteur ne connaît pas la transparence : celle déjà écrite est gardée.
    const swatch = h('input', { type: 'color', ariaLabel: LABELS[key], oninput: () => set(swatch.value + values()[key].slice(7)) });
    const text = h('input', {
      type: 'text', spellcheck: false, ariaLabel: tr`${LABELS[key]}, code de la couleur`,
      oninput: () => {
        const typed = text.value.trim().replace(/^#?/, '#');
        const valid = HEX.test(typed);
        text.classList.toggle('wrong', !valid);
        if (valid) set(normalize(typed).toLowerCase());
      },
      // Une saisie incomplète n'a rien changé : la couleur en place revient.
      onblur: () => this.rows.get(key)!.show(values()[key]),
    });
    const warning = h('span', { class: 'theme-warning', hidden: true, role: 'img' }, icon('warning'));
    this.rows.set(key, {
      show: (color) => {
        swatch.value = color.slice(0, 7);
        if (document.activeElement === text && !text.classList.contains('wrong') && normalize(text.value.trim().replace(/^#?/, '#')).toLowerCase() === color) return;
        text.value = color;
        text.classList.remove('wrong');
      },
      warn: (message) => {
        warning.hidden = !message;
        warning.title = warning.ariaLabel = message;
      },
    });
    return h('div', { class: 'theme-row', 'data-key': key }, h('span', {}, LABELS[key]), warning, swatch, text);
  }

  private preview(): void {
    const theme = themeOf(this.name.value, this.colors, this.syntax);
    previewTheme(theme);
    const low = Map.groupBy(hardToRead(theme), (l) => l.key);
    for (const [key, row] of this.rows) {
      row.show(key in this.colors ? this.colors[key as keyof Colors] : this.syntax[key as keyof Syntax]);
      row.warn(low.has(key) ? tr`Peu lisible sur : ${low.get(key)!.map((l) => LABELS[l.on]).join(', ')}` : '');
    }
    // Glisser dans le sélecteur donne des dizaines de couleurs par seconde.
    cancelAnimationFrame(this.frame);
    this.frame = requestAnimationFrame(() => this.onPreview());
  }

  close(): void {
    cancelAnimationFrame(this.frame);
    this.element.hidden = true;
    previewTheme(undefined);
    this.onPreview();
    this.onClosed();
  }

  private async save(): Promise<void> {
    const label = this.name.value.trim();
    if (!label) {
      this.name.focus();
      return toast(tr`Donnez un nom au thème`, 'error');
    }
    const id = this.id ?? (label.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'theme');
    if (!this.id && (Object.hasOwn(BUILTIN, id) || id === 'auto')) return toast(tr`« ${label} » est le nom d’un thème intégré`, 'error');
    const saved = await attempt(async () => {
      const own = await api.userThemes();
      await api.saveTheme(id, customFrom(id, label, this.colors, this.syntax, own), !this.id);
      return true;
    });
    if (!saved) return;
    await this.onSaved(id);
    this.close();
  }

  private async remove(): Promise<void> {
    const { id } = this;
    if (!id || (await api.confirm(tr`Supprimer le thème « ${this.name.value} » ?`, tr`Ses couleurs seront retirées de vos réglages.`, [tr`Supprimer`, tr`Annuler`])) !== 0) return;
    if (!(await attempt(async () => (await api.deleteTheme(id), true)))) return;
    await this.onSaved('auto');
    this.close();
  }
}
