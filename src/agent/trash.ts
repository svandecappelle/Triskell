/** Corbeille du bureau (spécification freedesktop), pour un serveur sans Electron. */
import { cp, lstat, mkdir, open, rename, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';

export async function trash(path: string): Promise<void> {
  const base = join(process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share'), 'Trash');
  await mkdir(join(base, 'files'), { recursive: true, mode: 0o700 });
  await mkdir(join(base, 'info'), { recursive: true, mode: 0o700 });
  for (let n = 1; ; n++) {
    const name = n === 1 ? basename(path) : `${basename(path)}.${n}`;
    const infoPath = join(base, 'info', `${name}.trashinfo`);
    // La création exclusive réserve le nom.
    const info = await open(infoPath, 'wx', 0o600).catch((e) => {
      if (e.code === 'EEXIST') return null;
      throw e;
    });
    if (!info) continue;
    const target = join(base, 'files', name);
    try {
      // Reste d'une corbeille incomplète : ne pas l'écraser.
      if (await lstat(target).then(() => true, () => false)) {
        await info.close();
        await rm(infoPath);
        continue;
      }
      const date = new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 19);
      await info.writeFile(`[Trash Info]\nPath=${path.split('/').map(encodeURIComponent).join('/')}\nDeletionDate=${date}\n`);
      await info.close();
      await rename(path, target).catch(async (e) => {
        if (e.code !== 'EXDEV') throw e;
        // Autre disque : copie entière d'abord, suppression ensuite.
        await cp(path, target, { recursive: true, errorOnExist: true, force: false, verbatimSymlinks: true, preserveTimestamps: true });
        await rm(path, { recursive: true });
      });
      return;
    } catch (e) {
      await rm(infoPath, { force: true });
      throw e;
    }
  }
}
