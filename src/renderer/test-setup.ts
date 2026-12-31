/** Fenêtre qui remplit « testCommands », dans les réglages du projet ou dans les réglages globaux. */
import { checkCommands, currentCommands, templates, type TestCommands, writeCommands } from '../shared/test-setup';
import type { Language } from '../shared/types';
import { api, named, onWindows, settingsOf, workspace } from './context';
import { attempt, h, toast } from './ui';
import { tr } from '../shared/i18n';

export const LANGUAGES: Record<Language, string> = { go: 'Go', python: 'Python', perl: 'Perl' };
const FIELDS: { key: keyof TestCommands; label: string; goOnly?: boolean }[] = [
  { key: 'command', label: tr`Lancer un test, un fichier ou un paquet` },
  { key: 'all', label: tr`Lancer tous les tests` },
  { key: 'debug', label: tr`Déboguer`, goOnly: true },
  { key: 'coverage', label: tr`Couverture d’un test ou d’un paquet`, goOnly: true },
  { key: 'coverageAll', label: tr`Couverture de tous les tests`, goOnly: true },
];

type Scope = 'project' | 'global';

/** `at` : le projet à configurer. */
export async function openTestSetup(at: string, languages: Language[], onSaved: () => Promise<unknown>): Promise<void> {
  const written = await attempt(() => api.testCommandScopes(at));
  if (!written) return;
  document.querySelector('.test-setup')?.closest('.overlay')?.remove();
  const remote = !!workspace.remote;
  const previous = document.activeElement as HTMLElement | null;
  let language = languages[0];
  // On modifie d'abord là où les commandes sont écrites.
  const origin = (): Scope => (written.global[language] && !Object.hasOwn(written.project, language) ? 'global' : 'project');
  let scope = origin();
  const scopes = h('select', { ariaLabel: tr`Portée`, onchange: () => ((scope = scopes.value as Scope), show()) }, h('option', { value: 'project' }, tr`Ce projet`), h('option', { value: 'global' }, tr`Tous les projets`));
  const select = h('select', { ariaLabel: tr`Langage`, onchange: () => ((language = select.value as Language), (scope = origin()), show()) }, ...languages.map((l) => h('option', { value: l }, LANGUAGES[l])));
  const body = h('div', {});
  const save = h('button', { type: 'submit', class: 'primary' }, tr`Enregistrer`);
  const close = () => {
    overlay.remove();
    previous?.focus?.();
  };
  let areas = new Map<keyof TestCommands, HTMLTextAreaElement>();
  const values = () => Object.fromEntries(FIELDS.map(({ key }) => [key, areas.get(key)?.value.replace(/\s*\n\s*/g, ' ').trim() ?? ''])) as unknown as TestCommands;

  /** Réglages vus depuis la portée choisie. */
  const seen = () => (scope === 'project' ? settingsOf(at) : { ...settingsOf(at), testCommands: written.global });
  const finish = async (message: string, change: () => Promise<unknown>) => {
    if (!(await attempt(async () => (await change(), true)))) return;
    close();
    await onSaved();
    toast(message);
  };

  const show = () => {
    scopes.value = scope;
    const overrides = Object.hasOwn(written.project, language);
    const now = currentCommands(seen(), language, remote);
    const notes = new Map<keyof TestCommands, HTMLElement>();
    areas = new Map();
    const check = () => {
      const errors = checkCommands(values());
      for (const [key, note] of notes) {
        note.textContent = errors[key] ?? '';
        areas.get(key)!.setAttribute('aria-invalid', String(!!errors[key]));
      }
      save.disabled = Object.keys(errors).length > 0;
    };
    const fields = FIELDS.filter((f) => !f.goOnly || language === 'go').map(({ key, label }) => {
      const area = h('textarea', { rows: 1, spellcheck: false, placeholder: key === 'all' || key === 'coverageAll' ? tr`Vide : paquet par paquet, ou fichier par fichier` : tr`Vide : lanceur intégré`, value: now[key], oninput: check });
      const note = h('small', { class: 'error-text' });
      areas.set(key, area);
      notes.set(key, note);
      return h('label', {}, h('span', {}, label), area, note);
    });
    const models = templates(settingsOf(at), language, onWindows());
    const model = h('select', { ariaLabel: tr`Modèle de commandes` }, ...models.map((m, i) => h('option', { value: String(i) }, m.name)));
    const fill = h('button', { type: 'button', onclick: () => {
      const { commands } = models[Number(model.value)];
      for (const [key, area] of areas) if (!area.value.trim()) area.value = commands[key];
      check();
    } }, tr`Remplir les cases vides`);
    const about = scope === 'global'
      ? overrides && tr`Ce projet a ses propres commandes : elles y restent prioritaires.`
      : written.global[language] && (overrides ? tr`Ces commandes remplacent celles de tous les projets.` : tr`Commandes de tous les projets. Les modifier ici ne changera que ce projet.`);
    body.replaceChildren(
      about ? h('p', { class: 'hint scope-note' }, about, ' ', scope === 'project' && overrides && h('button', { type: 'button', onclick: () => void finish(tr`Ce projet suit les commandes de test globales`, () => api.inheritTestCommands(language, at)) }, tr`Reprendre les commandes globales`)) : '',
      h('div', { class: 'setup-script' }, h('label', {}, tr`Modèle `, model), fill),
      ...fields,
      h('p', { class: 'hint' }, tr`Paramètres : {File} fichier, {Dir} son dossier, {TestName} nom du test${language === 'python' ? tr` avec ses classes, {FunctionName} fonction seule` : ''}${language === 'go' ? tr`, {Port} port de Delve, {Profile} fichier de couverture à écrire` : ''}. Tout vider rend la main au lanceur intégré.`),
    );
    check();
  };

  const submit = async () => {
    const global = scope === 'global';
    await finish(tr`Commandes de test enregistrées ${global ? tr`pour tous les projets` : tr`dans .triskell/settings.json`}`, async () => {
      const next = writeCommands(seen().testCommands?.[language], remote, values());
      await (global ? api.saveGlobalTestCommands(language, next) : api.saveTestCommands(language, next, at));
    });
  };
  const form = h('form', {
    class: 'dialog test-setup', role: 'dialog', ariaLabel: tr`Commandes de test`,
    onsubmit: (e: Event) => (e.preventDefault(), void submit()),
    onkeydown: (e: KeyboardEvent) => {
      e.stopPropagation();
      if (e.key === 'Escape') (e.preventDefault(), close());
    },
  },
    h('h2', {}, named(at, tr`Commandes de test`)), h('div', { class: 'setup-script' }, languages.length > 1 ? select : h('strong', {}, LANGUAGES[language]), h('label', {}, tr`Pour `, scopes)), body,
    h('div', { class: 'actions' }, h('button', { type: 'button', onclick: close }, tr`Annuler`), save));
  const overlay = h('div', { class: 'overlay' }, form);
  show();
  document.body.append(overlay);
  areas.get('command')!.focus();
}
