/** Adresse d'un dossier distant : ssh://hôte/chemin, où l'hôte est celui qu'on donnerait à ssh (utilisateur@machine:port). */
import { tr } from './i18n';

export interface RemoteFolder {
  host: string;
  path: string;
}
/** « port » ou « machine:port », vu du serveur. */
export function forwardTarget(text: string): { target: string; host: string; port: number } {
  const [, host = 'localhost', digits] = /^(?:([a-z\d][\w.-]*):)?(\d{1,5})$/i.exec(text.trim()) ?? [];
  const port = Number(digits);
  if (!(port > 0 && port < 65536)) throw new Error(tr`Port invalide : « ${text} ». Exemples : 8080, ou 172.18.0.2:8080`);
  return { target: host === 'localhost' ? String(port) : `${host}:${port}`, host, port };
}

export const remoteUri = (host: string, path: string) => `ssh://${host}${path}`;
export function parseRemote(uri: string): RemoteFolder | null {
  const m = /^ssh:\/\/([^/]+)(\/.*)$/s.exec(uri);
  return m && { host: m[1], path: m[2] };
}

/** Arguments de ssh qui désignent l'hôte. Une adresse qui commencerait par « - » serait lue comme une option. */
export function sshTarget(host: string): string[] {
  const m = /^(?:([\w.][\w.@+\\-]*)@)?(?:([\w.][\w.-]*)|\[([\da-fA-F:.]+(?:%[\w.-]+)?)\])(?::(\d{1,5}))?$/.exec(host);
  if (!m) throw new Error(tr`Adresse SSH invalide : ${host}`);
  const [, user, name, ipv6, port] = m;
  return [...(port ? ['-p', port] : []), `${user ? `${user}@` : ''}${name ?? ipv6}`];
}

/** Hôtes nommés dans un fichier de configuration de ssh ; les motifs (« * », « ? », « ! ») n'en sont pas. */
export function configHosts(text: string): { hosts: string[]; includes: string[] } {
  const hosts: string[] = [];
  const includes: string[] = [];
  for (const line of text.split('\n')) {
    const m = /^\s*(host|include)(?:\s+|\s*=\s*)(.+?)\s*$/i.exec(line);
    if (!m) continue;
    const words = (m[2].replace(/\s+#.*$/, '').match(/"[^"]*"|\S+/g) ?? []).map((w) => w.replace(/^"|"$/g, ''));
    if (m[1].toLowerCase() === 'include') includes.push(...words);
    else hosts.push(...words.filter((w) => !/[*?!]/.test(w)));
  }
  return { hosts, includes };
}
