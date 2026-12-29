/**
 * Essai d'un paquet construit ou installé : node scripts/smoke.mjs <programme> [options de Triskell]
 * Ouvre un dossier, vérifie la version, l'éditeur et un terminal. Rien n'est lu ni écrit dans le vrai compte.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron } from 'playwright-core';

const [program, ...options] = process.argv.slice(2);
if (!program) {
  console.error('Programme à essayer ?');
  process.exit(1);
}
const WINDOWS = process.platform === 'win32';
const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'triskell-essai-')));
const [home, root] = [join(dir, 'compte'), join(dir, 'projet')];
const config = join(home, 'triskell');
for (const d of [config, root]) mkdirSync(d, { recursive: true });
writeFileSync(join(root, 'app.py'), 'print("bonjour")\n');
writeFileSync(join(config, 'settings.json'), JSON.stringify({ updates: false }));
// Le dossier est déjà approuvé : la question est une fenêtre du système, à laquelle rien ne répondrait.
const trusted = WINDOWS ? root.replaceAll('\\', '/').replace(/^[a-z]:/, (d) => d.toUpperCase()) : root;
writeFileSync(join(home, 'state.json'), JSON.stringify({ trusted: [trusted], recent: [] }));

let app;
let page;
try {
  app = await _electron.launch({
    executablePath: resolve(program),
    args: [...options, ...(WINDOWS ? [] : ['--ozone-platform=headless']), root],
    env: { ...process.env, TRISKELL_USER_DATA: home, TRISKELL_NO_SHELL_ENV: '1', ...(WINDOWS ? { APPDATA: home } : { XDG_CONFIG_HOME: home, XDG_DATA_HOME: join(home, 'donnees') }) },
    timeout: 60_000,
  });
  page = await app.firstWindow();
  page.setDefaultTimeout(30_000);
  await page.waitForSelector('.tree .row:has-text("app.py")');
  const state = await page.evaluate(() => window.triskell.call('updateState', []));
  if (state.current !== version) throw new Error(`Version ${state.current} au lieu de ${version}`);
  await page.click('.tree .row:has-text("app.py")');
  await page.waitForFunction(() => window.__triskell.editors.editor.getValue().includes('bonjour'));
  await page.evaluate(() => window.__triskell.runCommand('terminal.new'));
  await page.waitForSelector('.term:not([hidden]) .xterm-helper-textarea', { state: 'attached' });
  // Laisse au shell le temps d'afficher son invite.
  await page.waitForTimeout(WINDOWS ? 5000 : 1500);
  await page.keyboard.type('echo bonjour > terminal.txt');
  await page.keyboard.press('Enter');
  for (let i = 0; !existsSync(join(root, 'terminal.txt')); i++) {
    if (i > 100) throw new Error('Le terminal n’a pas exécuté la commande');
    await page.waitForTimeout(200);
  }
  console.log(`Triskell ${version} démarre : dossier, éditeur et terminal (mise à jour ${state.automatic ? 'automatique' : 'à la main'})`);
} catch (e) {
  console.error(e.message);
  if (page) await page.screenshot({ path: 'essai.png' }).catch(() => {});
  process.exitCode = 1;
} finally {
  await app?.evaluate(({ app }) => app.exit(0)).catch(() => {});
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  } catch (e) {
    // Windows garde un moment les fichiers des programmes qui s'arrêtent : le paquet n'y est pour rien.
    console.warn(`Dossier d’essai laissé : ${e.message}`);
  }
}
