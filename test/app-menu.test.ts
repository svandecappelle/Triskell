import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from '../src/main/paths';
import { describe, expect, test } from 'vitest';
import { createAppMenu, desktopEntry } from '../src/main/app-menu';
import { has, tempDir } from './fixture';

const setup = () => {
  const dir = tempDir('triskell-menu-');
  const [image, icon, data] = [join(dir, 'Triskell.AppImage'), join(dir, 'icon.png'), join(dir, 'donnees')];
  writeFileSync(image, '');
  writeFileSync(icon, 'image');
  return { dir, image, icon, data, entry: join(data, 'applications', 'triskell.desktop'), picture: join(data, 'icons', 'triskell.png') };
};

describe.skipIf(process.platform === 'win32')('menu des applications', () => {
  test('chemins difficiles : échappés dans l’entrée, refusés si le menu ne les accepte pas', () => {
    expect(desktopEntry('/a b/T"$`\\f.AppImage', '/i.png')).toContain(String.raw`Exec="/a b/T\\"\\$\\` + '`' + String.raw`\\\\f.AppImage"` + '\n');
    expect(() => desktopEntry('/a\nExec=autre', '/i.png')).toThrow('renommez-la');
    expect(() => desktopEntry('/a/100%.AppImage', '/i.png')).toThrow('renommez-la');
  });

  test.skipIf(!has('desktop-file-validate'))('entrée conforme à la norme', () => {
    const { dir } = setup();
    const file = join(dir, 'essai.desktop');
    for (const image of ['/opt/Triskell.AppImage', '/a b/T"$`\\f é.AppImage']) {
      writeFileSync(file, desktopEntry(image, '/i.png'));
      expect(execFileSync('desktop-file-validate', [file], { encoding: 'utf8' })).not.toMatch(/error/);
    }
  });

  test('ajout répété, AppImage déplacée, seconde copie, icône changée, retrait', async () => {
    const { dir, image, icon, data, entry, picture } = setup();
    const menu = createAppMenu(image, icon, data);
    await menu.refresh();
    expect(existsSync(data)).toBe(false);
    await menu.methods.appMenuAdd();
    await menu.methods.appMenuAdd();
    expect(readdirSync(join(data, 'applications'))).toEqual(['triskell.desktop']);
    // Une seconde copie lancée pour voir ne prend pas la place de la première.
    const other = join(dir, 'Autre #1 é.AppImage');
    writeFileSync(other, '');
    await createAppMenu(other, icon, data).refresh();
    expect(readFileSync(entry, 'utf8')).toBe(desktopEntry(image, picture));
    // La première a disparu : l'entrée suit celle qui tourne.
    renameSync(image, `${image}.vieille`);
    await createAppMenu(other, icon, data).refresh();
    expect(readFileSync(entry, 'utf8')).toBe(desktopEntry(other, picture));
    writeFileSync(icon, 'nouvelle image');
    await createAppMenu(other, icon, data).refresh();
    expect(readFileSync(picture, 'utf8')).toBe('nouvelle image');
    expect(await createAppMenu(other, icon, data).methods.appMenuRemove()).toBe(true);
    expect([existsSync(entry), existsSync(picture)]).toEqual([false, false]);
    expect(await menu.methods.appMenuRemove()).toBe(false);
  });

  test('entrée d’un autre outil gardée ; hors d’une AppImage, refus expliqué', async () => {
    const { image, icon, data, entry } = setup();
    mkdirSync(join(data, 'applications'), { recursive: true });
    writeFileSync(entry, '[Desktop Entry]\nName=Autre\n');
    const menu = createAppMenu(image, icon, data);
    await expect(menu.methods.appMenuAdd()).rejects.toThrow('n’a pas été créé par Triskell');
    await expect(menu.methods.appMenuRemove()).rejects.toThrow('n’a pas été créé par Triskell');
    expect(readFileSync(entry, 'utf8')).toBe('[Desktop Entry]\nName=Autre\n');
    const none = createAppMenu(null, icon, data);
    await none.refresh();
    await expect(none.methods.appMenuAdd()).rejects.toThrow('Seule l’AppImage');
  });
});
