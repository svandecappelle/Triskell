/** Adresse d'un dossier distant : ssh://hôte/chemin, où l'hôte est celui qu'on donnerait à ssh (utilisateur@machine:port). */
export interface RemoteFolder {
  host: string;
  path: string;
}
export const remoteUri = (host: string, path: string) => `ssh://${host}${path}`;
export function parseRemote(uri: string): RemoteFolder | null {
  const m = /^ssh:\/\/([^/]+)(\/.*)$/s.exec(uri);
  return m && { host: m[1], path: m[2] };
}

/** Arguments de ssh qui désignent l'hôte. Une adresse qui commencerait par « - » serait lue comme une option. */
export function sshTarget(host: string): string[] {
  const m = /^(?:([\w.][\w.@+\\-]*)@)?(?:([\w.][\w.-]*)|\[([\da-fA-F:.]+(?:%[\w.-]+)?)\])(?::(\d{1,5}))?$/.exec(host);
  if (!m) throw new Error(`Adresse SSH invalide : ${host}`);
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
