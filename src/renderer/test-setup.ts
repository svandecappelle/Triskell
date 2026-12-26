/** Fenêtre qui remplit « testCommands » dans les réglages du projet. */
import { checkCommands, currentCommands, propose, type TestCommands, type TestScripts, writeCommands } from '../shared/test-setup';
import type { Language } from '../shared/types';
import { api, workspace } from './context';
import { attempt, h, toast } from './ui';

export const LANGUAGES: Record<Language, string> = { go: 'Go', python: 'Python', perl: 'Perl' };
const FIELDS: { key: keyof TestCommands; label: string; goOnly?: boolean }[] = [
  { key: 'command', label: 'Lancer un test, un fichier ou un paquet' },
  { key: 'all', label: 'Lancer tous les tests' },
  { key: 'debug', label: 'Déboguer', goOnly: true },
  { key: 'coverage', label: 'Couverture d’un test ou d’un paquet', goOnly: true },
  { key: 'coverageAll', label: 'Couverture de tous les tests', goOnly: true },
];

export function openTestSetup(languages: Language[], scripts: TestScripts, onSaved: () => Promise<unknown>): void {
  document.querySelector('.test-setup')?.closest('.overlay')?.remove();
  const remote = !!workspace.remote;
  const previous = document.activeElement as HTMLElement | null;
  let language = languages[0];
  const select = h('select', { ariaLabel: 'Langage', onchange: () => ((language = select.value as Language), show()) }, ...languages.map((l) => h('option', { value: l }, LANGUAGES[l])));
  const body = h('div', {});
  const save = h('button', { type: 'submit', class: 'primary' }, 'Enregistrer');
  const close = () => {
    overlay.remove();
    previous?.focus?.();
  };
  let areas = new Map<keyof TestCommands, HTMLTextAreaElement>();
  const values = () => Object.fromEntries(FIELDS.map(({ key }) => [key, areas.get(key)?.value.replace(/\s*\n\s*/g, ' ').trim() ?? ''])) as unknown as TestCommands;

  const show = () => {
    const now = currentCommands(workspace.settings, language, remote);
    const script = scripts[language];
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
      const area = h('textarea', { rows: 1, spellcheck: false, placeholder: key === 'all' || key === 'coverageAll' ? 'Vide : paquet par paquet, ou fichier par fichier' : 'Vide : lanceur intégré', value: now[key], oninput: check });
      const note = h('small', { class: 'error-text' });
      areas.set(key, area);
      notes.set(key, note);
      return h('label', {}, h('span', {}, label), area, note);
    });
    const proposal = script ? propose(language, script) : undefined;
    const missing = proposal ? FIELDS.filter(({ key }) => proposal[key] && !now[key]) : [];
    const fill = h('button', { type: 'button', disabled: !missing.length, onclick: () => {
      for (const { key } of missing) if (!areas.get(key)!.value.trim()) areas.get(key)!.value = proposal![key];
      fill.disabled = true;
      check();
    } }, `Remplir les cases vides avec ${script}`);
    body.replaceChildren(
      script
        ? h('div', { class: 'setup-script' }, h('span', {}, missing.length ? `${script} est installé ${remote ? `sur ${workspace.remote}` : 'sur ce poste'}.` : `${script} est installé, et toutes les commandes sont déjà données.`), missing.length > 0 && fill)
        : h('p', {}, `Aucun script make_local_tests.sh trouvé ${remote ? `sur ${workspace.remote}` : 'sur ce poste'}. Vous pouvez écrire vos propres commandes.`),
      ...fields,
      h('p', { class: 'hint' }, `Paramètres : {File} fichier, {Dir} son dossier, {TestName} nom du test${language === 'go' ? ', {Port} port de Delve, {Profile} fichier de couverture à écrire' : ''}. Tout vider rend la main au lanceur intégré.`),
    );
    check();
  };

  const submit = async () => {
    const saved = await attempt(async () => {
      await api.saveTestCommands(language, writeCommands(workspace.settings.testCommands?.[language], remote, values()));
      return true;
    });
    if (!saved) return;
    close();
    await onSaved();
    toast('Commandes de test enregistrées dans .triskell/settings.json');
  };
  const form = h('form', {
    class: 'dialog test-setup', role: 'dialog', ariaLabel: 'Commandes de test',
    onsubmit: (e: Event) => (e.preventDefault(), void submit()),
    onkeydown: (e: KeyboardEvent) => {
      e.stopPropagation();
      if (e.key === 'Escape') (e.preventDefault(), close());
    },
  },
    h('h2', {}, 'Commandes de test de ce projet'), languages.length > 1 ? select : h('strong', {}, LANGUAGES[language]), body,
    h('div', { class: 'actions' }, h('button', { type: 'button', onclick: close }, 'Annuler'), save));
  const overlay = h('div', { class: 'overlay' }, form);
  show();
  document.body.append(overlay);
  areas.get('command')!.focus();
}
