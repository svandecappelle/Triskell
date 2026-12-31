/** Choix de la langue, avant tout autre module : certains préparent leurs textes dès leur chargement. */
import { app } from 'electron';
import { readFileSync } from 'node:fs';
import { type Locale, LOCALES, localeOf } from '../shared/i18n';
import { userSettingsPath } from './settings';

/** « auto » : français si la langue du système ou ses formats régionaux le sont. */
function systemLocale(): Locale {
  // TRISKELL_LOCALE : pour essayer un autre système.
  const tags = process.env.TRISKELL_LOCALE ? [process.env.TRISKELL_LOCALE] : [Intl.DateTimeFormat().resolvedOptions().locale, app.getPreferredSystemLanguages()[0] ?? ''];
  return tags.some((t) => localeOf(t) === 'fr') ? 'fr' : 'en';
}

/** Langue demandée par les réglages globaux ; `null` : fichier illisible, qui sera signalé ailleurs. */
export function wantedLocale(): Locale | null {
  let text: string;
  try {
    text = readFileSync(userSettingsPath(), 'utf8');
  } catch {
    return systemLocale();
  }
  try {
    const { language } = JSON.parse(text);
    return LOCALES.includes(language) ? language : systemLocale();
  } catch {
    return null;
  }
}

// Une valeur reçue d'un autre Triskell, par un terminal, ne compte pas.
process.env.TRISKELL_LANG = wantedLocale() ?? systemLocale();
