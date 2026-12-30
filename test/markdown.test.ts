/** Aperçu Markdown : cibles des liens, ancres et lecture des images. Le rendu et l'assainissement s'essaient dans l'application (e2e.test.ts), avec le vrai navigateur. */
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { slash } from '../src/main/paths';
import { createWorkspace } from '../src/main/workspace';
import { AGENT_READY } from '../src/shared/agent';
import { jsonLines } from '../src/shared/json-lines';
import { headingId, imageType, linkTarget } from '../src/shared/markdown';
import { tempDir, until } from './fixture';

const PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

test('liens : fichiers du projet, ancres et web', () => {
  const to = (link: string) => linkTarget(link, '/projet/docs/guide.md', '/projet');
  const file = (path: string, anchor?: string) => ({ kind: 'file', path, anchor });
  expect(to('image.png')).toEqual(file('/projet/docs/image.png'));
  expect(to('./a/../b.md#titre')).toEqual(file('/projet/docs/b.md', 'titre'));
  expect(to('../LICENSE')).toEqual(file('/projet/LICENSE'));
  expect(to('/build/icon.svg?raw=true')).toEqual(file('/projet/build/icon.svg'));
  expect(to('un%20dossier/%C3%A9t%C3%A9.png')).toEqual(file('/projet/docs/un dossier/été.png'));
  expect(to('100%.png')).toEqual(file('/projet/docs/100%.png'));
  expect(to('#d%C3%A9marrer')).toEqual({ kind: 'anchor', id: 'démarrer' });
  expect(to('https://exemple.org/a?b=1#c')).toEqual({ kind: 'web', url: 'https://exemple.org/a?b=1#c' });
  expect(to('//exemple.org/a')).toEqual({ kind: 'web', url: 'https://exemple.org/a' });
  // Nouveau fichier, sans emplacement.
  expect(linkTarget('image.png')).toBeNull();
});

test('liens : rien ne passe pour ce qu’il n’est pas', () => {
  const to = (link: string) => linkTarget(link, 'C:/projet/docs/guide.md', 'C:/projet');
  for (const link of ['javascript:alert(1)', 'java\nscript:alert(1)', ' JavaScript:alert(1)', 'file:///etc/passwd', 'file://serveur/partage/x.png', 'data:text/html,x', 'vbscript:x', 'C:/Windows/x.png', 'c:\\x.png', '']) expect(to(link)).toBeNull();
  // Un partage réseau de Windows recevrait le mot de passe chiffré de l'utilisateur : ces formes n'y mènent jamais.
  expect(to('\\\\serveur\\partage\\x.png')).toMatchObject({ kind: 'web' });
  expect(to('%5C%5Cserveur%5Cpartage%5Cx.png')).toEqual({ kind: 'file', path: 'C:/projet/serveur/partage/x.png' });
  expect(to('/%5Cserveur/partage/x.png')).toEqual({ kind: 'file', path: 'C:/projet/serveur/partage/x.png' });
  // Sorties du projet : le chemin est calculé en entier, pour être refusé ensuite.
  for (const link of ['../../secret.png', '..\\..\\secret.png', '..%5C..%5Csecret.png', '%2e%2e/%2e%2e/secret.png']) expect(to(link)).toEqual({ kind: 'file', path: 'C:/secret.png' });
});

test('ancres des titres, comme sur GitHub', () => {
  const seen = new Map<string, number>();
  expect(['Démarrer', 'Sous Windows', 'Le fichier `~/.ssh/config`', 'Démarrer', 'C’est « prêt » !', 'snake_case & co'].map((t) => headingId(t, seen))).toEqual(
    ['démarrer', 'sous-windows', 'le-fichier-sshconfig', 'démarrer-1', 'cest--prêt--', 'snake_case--co']);
});

/** Un projet avec une image, et une autre à côté, hors du projet. */
function withImages(): { root: string; outside: string } {
  const dir = slash(tempDir('triskell-images-'));
  const root = `${dir}/projet`;
  mkdirSync(join(root, 'docs'), { recursive: true });
  writeFileSync(`${root}/docs/point.PNG`, Buffer.from(PIXEL, 'base64'));
  writeFileSync(`${root}/secret.txt`, 'secret');
  writeFileSync(`${root}/grande.png`, Buffer.alloc((10 << 20) + 1));
  writeFileSync(`${dir}/dehors.png`, Buffer.from(PIXEL, 'base64'));
  return { root, outside: `${dir}/dehors.png` };
}

test('images : lues dans les dossiers ouverts seulement, en « data: »', async () => {
  expect([imageType('a/b.SVG'), imageType('a.png/b'), imageType('.constructor'), imageType('a.html')]).toEqual(['image/svg+xml', undefined, undefined, undefined]);
  const { root, outside } = withImages();
  const { methods, control } = createWorkspace({ emit: () => {}, trash: async () => {}, userSettings: () => ({}) });
  const read = async (path: string) => methods.readImage(path);
  try {
    control.open(root, false);
    expect(await read(`${root}/docs/point.PNG`)).toBe(`data:image/png;base64,${PIXEL}`);
    await expect(read(outside)).rejects.toThrow('hors des dossiers ouverts');
    await expect(read(`${root}/docs/../../dehors.png`)).rejects.toThrow('hors des dossiers ouverts');
    await expect(read(`${root}/secret.txt`)).rejects.toThrow('format');
    await expect(read(`${root}/grande.png`)).rejects.toThrow('10 Mo');
    await expect(read(`${root}/absente.png`)).rejects.toThrow('ENOENT');
  } finally {
    control.close();
  }
});

test('images d’un dossier distant : l’agent SSH les envoie, avec les mêmes limites', async () => {
  const { root, outside } = withImages();
  const agent = spawn(process.execPath, [join(__dirname, '..', 'dist', 'agent.js')], { stdio: ['pipe', 'pipe', 'inherit'], env: { ...process.env, TRISKELL_NO_SHELL_ENV: '1' } });
  const answers: any[] = [];
  let ready = false;
  const receive = jsonLines((msg) => answers.push(msg));
  agent.stdout.setEncoding('utf8').on('data', (d: string) => {
    const start = ready ? 0 : d.indexOf(AGENT_READY) + AGENT_READY.length + 1;
    ready ||= d.includes(AGENT_READY);
    if (ready) receive(d.slice(start));
  });
  const call = async (id: number, method: string, ...args: unknown[]) => {
    agent.stdin.write(`${JSON.stringify({ id, method, args })}\n`);
    return until(() => answers.find((a) => a.id === id), method);
  };
  try {
    await until(() => ready, 'agent prêt');
    await call(1, 'open', root, false);
    expect(await call(2, 'readImage', `${root}/docs/point.PNG`)).toMatchObject({ result: `data:image/png;base64,${PIXEL}` });
    expect(await call(3, 'readImage', outside)).toMatchObject({ error: 'Image hors des dossiers ouverts' });
  } finally {
    agent.stdin.end();
    agent.kill();
  }
});
