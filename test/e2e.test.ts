/** Parcours dans l'application réelle, sans affichage. Captures dans $TRISKELL_SHOTS ; $TRISKELL_BINARY teste un paquet construit. */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer, get as httpGet } from 'node:http';
import { _electron, type ElectronApplication, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, test, type TestContext } from 'vitest';
import { delimiter, homedir, join, pathToFileURL, slash, WINDOWS } from '../src/main/paths';
import { DEFAULTS } from '../src/main/settings';
import { resolveTool } from '../src/main/tools';
import { canServe, PASSPHRASE, type Server, startServer } from './sshd';
import { fakeDocker, fakeProgram, sealedPath } from './fake-docker';
import { DEBUG_PYTHON, FILES, has, patience, PERL, PYTEST_PATH, project, script, sh, tempDir, until } from './fixture';

const repo = join(__dirname, '..');
const packaged = process.env.TRISKELL_BINARY;
// Git pour Windows convertit les fins de ligne par défaut ; les tests comparent les fichiers tels qu'ils sont écrits.
if (WINDOWS) Object.assign(process.env, { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.autocrlf', GIT_CONFIG_VALUE_0: 'false' });
/** Environnement du poste, complété. Windows ne distingue pas « Path » de « PATH » : garder les deux perdrait le nôtre. */
const environment = (added: Record<string, string>) =>
  ({ ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !WINDOWS || !Object.keys(added).some((a) => a.toUpperCase() === k.toUpperCase()))), ...added }) as Record<string, string>;

async function launch(ctx: TestContext, root: string, options: { trusted?: boolean; theme?: string; home?: string; folder?: boolean; env?: Record<string, string>; wait?: boolean; lint?: boolean; language?: string } = {}) {
  const home = options.home ?? tempDir('triskell-home-');
  mkdirSync(join(home, 'config', 'triskell'), { recursive: true });
  writeFileSync(join(home, 'config', 'triskell', 'settings.json'), JSON.stringify({ theme: options.theme ?? 'dark', language: options.language ?? 'fr', tools: { python: DEBUG_PYTHON }, ...(options.lint ? {} : { lsp: { 'golangci-lint': false } }) }));
  if (!options.home) writeFileSync(join(home, 'state.json'), JSON.stringify({ trusted: options.trusted === false ? [] : [root], recent: [] }));
  const app: ElectronApplication = await _electron.launch({
    executablePath: packaged ?? join(repo, 'node_modules', 'electron', 'dist', 'electron'),
    // --no-sandbox : uniquement ici, sur un projet créé par le test. Sous Windows, cette option fige l'affichage
    // plusieurs secondes au démarrage : les boîtes de l'éditeur, comme celle de F2, ne s'ouvrent pas.
    args: [...(WINDOWS ? [] : ['--no-sandbox', '--ozone-platform=headless']), ...(packaged ? [] : [repo]), ...(options.folder === false ? [] : [root])],
    env: environment({ TRISKELL_USER_DATA: home, XDG_CONFIG_HOME: join(home, 'config'), TRISKELL_NO_SHELL_ENV: '1', SHELL: '/bin/bash', ...(options.env?.APPIMAGE ? { XDG_DATA_HOME: join(home, 'donnees') } : {}), ...options.env }),
  });
  // Répond aux boîtes de dialogue natives par le premier bouton, ou « Édition seule ».
  await app.evaluate(({ dialog }, response) => {
    dialog.showMessageBox = (async () => ({ response, checkboxChecked: false })) as any;
  }, options.trusted === false ? 1 : 0);
  const page = await app.firstWindow();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.setDefaultTimeout(patience(12_000));
  const shot = async (name: string): Promise<void> => {
    if (process.env.TRISKELL_SHOTS) await page.screenshot({ path: join(process.env.TRISKELL_SHOTS, `${name}.png`) });
  };
  ctx.onTestFinished(async () => {
    if (ctx.task.result?.state === 'fail') {
      await shot(`echec-${ctx.task.name.slice(0, 12).replace(/\W/g, '')}-${process.hrtime.bigint()}`).catch(() => {});
      const journal = await page.evaluate(() => JSON.parse(localStorage.getItem('journal') ?? '[]').map((e: { message: string }) => e.message) as string[]).catch(() => []);
      // Le journal de sshd dit pourquoi une connexion est refusée ; ssh, lui, reste vague.
      const sshd = join(options.env?.HOME ?? '/absent', '..', 'journal');
      console.log([ctx.task.name, ...errors, ...journal, ...(existsSync(sshd) ? readFileSync(sshd, 'utf8').trim().split('\n').slice(-25) : [])].join('\n'));
    }
    await app.evaluate(({ app }) => app.exit(0)).catch(() => {});
  });
  if (options.wait !== false) await page.waitForSelector('.workbench:not([hidden]) .tree .row');
  return { app, page, errors, shot, home };
}

/** Arrêt brutal. Sous Windows, « app.process() » n'est que le cmd qui a lancé l'application : elle lui survivrait. */
const crash = async (app: ElectronApplication) => {
  const dead = new Promise((r) => app.process().once('exit', r));
  process.kill(await app.evaluate(() => process.pid), 'SIGKILL');
  await dead;
};
const alive = (pid: string) => {
  try {
    return process.kill(Number(pid), 0);
  } catch {
    return false;
  }
};
const openFile = async (page: Page, name: string) => {
  await page.keyboard.press('Control+p');
  await page.fill('.pick input', name);
  await page.waitForSelector('.pick-item.active');
  await page.keyboard.press('Enter');
  await page.waitForSelector(`.tab.active:has-text("${name.split('/').pop()}")`);
};
const ready = (page: Page, server: string) => page.waitForSelector(`.server:has(.codicon-pass):has-text("${server}")`);
const markers = (page: Page, file: string) =>
  page.evaluate((f) => (window as any).__triskell.monaco.editor.getModelMarkers({}).filter((m: any) => m.resource.path.endsWith(f)).map((m: any) => `${m.source}: ${m.message}`) as string[], file);
const cursor = (page: Page, line: number, column = 1) =>
  page.evaluate(([l, c]) => {
    const e = (window as any).__triskell.editors.editor;
    e.setPosition({ lineNumber: l, column: c });
    e.focus();
  }, [line, column]);
/** Texte modifié que montre la comparaison du premier côté. */
const compared = (page: Page) => page.evaluate(() => ((window as any).__triskell.editors.groups[0].active?.diff?.modified.getValue() ?? '') as string);
/** Dossier limité à ces fichiers. */
const small = (files: Record<string, string>) => {
  const root = tempDir('triskell-e2e-');
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(root, name, '..'), { recursive: true });
    writeFileSync(join(root, name), text);
  }
  return root;
};
const value = (page: Page) => page.evaluate(() => (window as any).__triskell.editors.editor.getValue() as string);

describe.concurrent('application', () => {
  test('Python : erreurs de type, complétion, mise en forme, enregistrement', async (ctx) => {
    const root = project();
    const { page, errors, shot } = await launch(ctx, root);
    await openFile(page, 'main.go');
    await openFile(page, 'app.py');
    // Le sélecteur ne doit rien écrire dans l'éditeur qui reprend le focus.
    await openFile(page, 'main.go');
    expect(await value(page)).toBe(FILES['main.go']);
    await openFile(page, 'app.py');
    expect(await value(page)).toBe(FILES['app.py']);
    expect(await page.locator('.tab.dirty').count()).toBe(0);
    await ready(page, 'basedpyright');
    await until(async () => (await markers(page, 'app.py')).some((m) => m.includes('basedpyright') && m.includes('int')), 'erreur de type');
    await cursor(page, 11);
    await page.keyboard.type('os.pat');
    await page.waitForSelector('.suggest-widget.visible .monaco-list-row:has-text("path")');
    await shot('python-completion');
    await page.keyboard.press('Escape');
    if (has('ruff')) {
      await ready(page, 'ruff');
      await page.keyboard.press('Control+a');
      await page.keyboard.type('x   =  1');
      await page.keyboard.press('Control+Shift+I');
      await until(async () => (await value(page)).trim() === 'x = 1', 'mise en forme');
    }
    expect(await page.locator('.tab.dirty').count()).toBe(1);
    await page.keyboard.press('Control+s');
    await until(async () => (await page.locator('.tab.dirty').count()) === 0, 'enregistrement');
    expect(readFileSync(join(root, 'app.py'), 'utf8')).toContain('x = 1');
    expect(errors).toEqual([]);
  });

  test('erreurs signalées pendant la frappe : Go, Python et Perl', async (ctx) => {
    const root = project();
    const { page, errors, shot } = await launch(ctx, root);
    const go = has('gopls') ? 'gopls' : 'triskell-go';
    for (const [file, server, code, expected] of [
      ['app.py', 'basedpyright', 'import absent\nprint(inconnu)\n', ['absent', 'inconnu']],
      ['main.pl', 'perlnavigator', 'use strict;\nuse lib "lib";\nuse Calc;\nCalc::nope();\npas_la();\n', ['Calc::nope', 'pas_la']],
      ['main.go', go, 'package main\n\nimport "fmt"\n\nfunc main() {\n\tfmt.Printn(1)\n\tpasLa()\n}\n', ['Printn', 'pasLa']],
    ] as const) {
      await openFile(page, file);
      await ready(page, server);
      await page.evaluate((t) => (window as any).__triskell.editors.editor.getModel().setValue(t), code);
      let seen: string[] = [];
      await until(async () => (seen = await markers(page, file)) && expected.every((e) => seen.some((m) => m.includes(e))), `${file} : ${expected.join(', ')}`).catch((e) => {
        throw new Error(`${e.message}\nReçu : ${seen.join(' | ')}`);
      });
    }
    await page.click('.status button[title="Problèmes"]');
    await page.waitForSelector('.row:has-text("undefined: pasLa")');
    await shot('erreurs');
    // La correction efface les erreurs, sans enregistrer.
    await page.evaluate((t) => (window as any).__triskell.editors.editor.getModel().setValue(t), FILES['main.go']);
    await until(async () => (await markers(page, 'main.go')).length === 0, 'erreurs effacées');
    expect(errors).toEqual([]);
  });

  test('problèmes de tout le projet Go, fichiers fermés compris ; Go introuvable expliqué', async (ctx) => {
    const root = project();
    mkdirSync(join(root, 'outil'));
    writeFileSync(join(root, 'outil', 'outil.go'), 'package outil\n\nfunc F() { absente() }\n');
    const { page, errors, shot } = await launch(ctx, root);
    const row = page.locator('.panel .row:has-text("undefined: absente")');
    await row.waitFor({ timeout: patience(20_000) });
    await shot('problemes-projet');
    // Le clic ouvre le fichier, dont l'erreur reste affichée une seule fois.
    await row.click();
    await page.waitForSelector('.tab.active:has-text("outil.go")');
    await until(async () => (await markers(page, 'outil.go')).length === 1, 'marque dans le fichier ouvert');
    await page.waitForTimeout(500);
    expect(await row.count()).toBe(1);
    await page.keyboard.press('Control+w');
    await page.waitForTimeout(1500);
    expect(await row.count()).toBe(1);
    writeFileSync(join(root, 'outil', 'outil.go'), 'package outil\n');
    await row.waitFor({ state: 'detached', timeout: patience(20_000) });

    mkdirSync(join(root, '.triskell'));
    writeFileSync(join(root, '.triskell', 'settings.json'), '{"tools": {"go": "/absent/go"}}');
    await openFile(page, 'main.go');
    await page.evaluate(() => (window as any).__triskell.runCommand('lsp.restart'));
    await page.waitForSelector('.toast.error:has-text("/absent/go")');
    expect(await page.locator('.server:has-text("go")').count()).toBe(0);
    expect(errors).toEqual([]);
  });

  test.skipIf(has('gopls'))('dépendances Go manquantes : message clair et téléchargement', async (ctx) => {
    const root = project();
    const dir = tempDir('triskell-proxy-');
    // Proxy Go réduit à des fichiers, avec un seul module.
    sh(dir, DEBUG_PYTHON ?? 'python3', '-c', `
import os, zipfile
os.makedirs('proxy/exemple.org/lib/@v'); os.chdir('proxy/exemple.org/lib/@v')
mod = 'module exemple.org/lib\\n'
open('list','w').write('v1.0.0\\n'); open('v1.0.0.mod','w').write(mod); open('v1.0.0.info','w').write('{"Version":"v1.0.0"}')
with zipfile.ZipFile('v1.0.0.zip','w') as z:
    z.writestr('exemple.org/lib@v1.0.0/go.mod', mod); z.writestr('exemple.org/lib@v1.0.0/lib.go', 'package lib\\n\\nfunc Bonjour() {}\\n')
`);
    const env = { GOPROXY: pathToFileURL(join(dir, 'proxy')).href, GOSUMDB: 'off', GOFLAGS: '-modcacherw', GOMODCACHE: join(dir, 'cache') };
    mkdirSync(join(root, 'outil'));
    writeFileSync(join(root, 'outil', 'outil.go'), 'package outil\n\nimport "exemple.org/lib"\n\nfunc F() { lib.Bonjour() }\n');
    // go.sum est rempli avec un autre cache : celui de l'application reste vide.
    execFileSync('go', ['get', 'exemple.org/lib@v1.0.0'], { cwd: root, env: environment({ ...env, GOMODCACHE: join(dir, 'autre') }), stdio: 'pipe' });
    const { page, errors, shot } = await launch(ctx, root, { env });
    const row = page.locator('.panel .row:has-text("Module pas encore téléchargé")');
    await row.waitFor({ timeout: patience(20_000) });
    expect(await page.locator('.panel .row:has-text("GOPROXY")').count()).toBe(0);
    await page.waitForSelector('.toast:has-text("dépendances Go")');
    await shot('go-dependances');
    await page.click('.toast button:has-text("Télécharger")');
    await page.waitForSelector('.term-list .active, .term .xterm-rows');
    await until(() => existsSync(join(env.GOMODCACHE, 'exemple.org', 'lib@v1.0.0', 'lib.go')), 'module téléchargé');
    // Les erreurs s'effacent sans rien relancer.
    await row.waitFor({ state: 'detached', timeout: patience(20_000) });
    await shot('go-dependances-apres');
    expect(errors).toEqual([]);
  });

  test('champs et méthodes proposés en tapant : Go, Python et Perl', async (ctx) => {
    const root = project();
    const { page, errors, shot } = await launch(ctx, root);
    for (const [file, server, code, typed, expected] of [
      ['main.go', has('gopls') ? 'gopls' : 'triskell-go', 'package main\n\ntype Personne struct {\n\tNom string\n\tAge int\n}\n\nfunc (p Personne) Saluer() {}\n\nfunc main() {\n\tp := Personne{}\n\t\n}\n', 'p.', ['Nom', 'Age', 'Saluer']],
      ['app.py', 'basedpyright', 'class Personne:\n    def __init__(self):\n        self.nom = "a"\n    def saluer(self): ...\n\n\np = Personne()\n\n', 'p.', ['nom', 'saluer']],
      ['main.pl', 'perlnavigator', 'package Personne;\nsub new { return bless {}, shift }\nsub saluer { 1 }\npackage main;\nmy $p = Personne->new;\n\n', '$p->', ['saluer']],
    ] as const) {
      await openFile(page, file);
      await ready(page, server);
      await page.evaluate((t) => (window as any).__triskell.editors.editor.getModel().setValue(t), code);
      const lines = code.split('\n');
      const line = file === 'main.go' ? 12 : lines.length - 1;
      // PerlNavigator ne connaît le type de $p qu'une fois le fichier modifié recompilé : on retape alors.
      await until(async () => {
        await cursor(page, line, lines[line - 1].length + 1);
        await page.keyboard.type(typed, { delay: 60 });
        if (await page.waitForSelector(`.suggest-widget.visible .monaco-list-row:has-text("${expected[0]}")`, { timeout: file === 'main.pl' ? 1500 : 10_000 }).catch(() => null)) return true;
        await page.keyboard.press('Escape');
        for (const _ of typed) await page.keyboard.press('Backspace');
        return false;
      }, `${file} : complétion`);
      for (const label of expected) {
        await page.waitForSelector(`.suggest-widget.visible .monaco-list-row:has-text("${label}")`).catch(async (e) => {
          throw new Error(`${file} : ${label} absent. Affiché : ${await page.locator('.suggest-widget .monaco-list-row').allInnerTexts()}\n${e.message}`);
        });
      }
      await shot(`membres-${server}`);
      if (file === 'main.go') {
        await page.keyboard.type('No');
        await page.waitForSelector('.suggest-widget.visible .monaco-list-row.focused:has-text("Nom")');
        await page.keyboard.press('Tab');
        await until(async () => (await value(page)).includes('\tp.Nom\n'), 'champ inséré');
      }
      await page.keyboard.press('Escape');
    }
    expect(errors).toEqual([]);
  });

  test.skipIf(!PERL)('Perl : complétion, définition, erreur de syntaxe, exécution et débogage', async (ctx) => {
    const root = project();
    const { page, errors, shot } = await launch(ctx, root);
    await openFile(page, 'main.pl');
    await ready(page, 'perlnavigator');
    // Définition : Calc::add, ligne 9.
    await until(async () => {
      await cursor(page, 9, 21);
      await page.keyboard.press('F12');
      return page.waitForSelector('.tab.active:has-text("Calc.pm")', { timeout: 1500 }).catch(() => null);
    }, 'aller à la définition');
    await openFile(page, 'main.pl');
    await cursor(page, 20);
    await page.keyboard.type('Calc::a');
    await page.keyboard.press('Control+Space');
    await page.waitForSelector('.suggest-widget.visible .monaco-list-row:has-text("add")');
    await page.keyboard.press('Escape');
    await page.keyboard.type('dd(1,;');
    await page.keyboard.press('Control+s');
    await until(async () => (await markers(page, 'main.pl')).some((m) => m.includes('syntax error')), 'erreur de syntaxe');
    await page.evaluate((t) => (window as any).__triskell.editors.editor.getModel().setValue(t), FILES['main.pl']);
    // Exécution dans le terminal intégré.
    await page.keyboard.press('Control+F5');
    let screen = '';
    await until(async () => (screen = await page.locator('.xterm-rows').innerText()).includes('perl 15'), 'sortie du programme').catch((e) => {
      throw new Error(`${e.message}\nTerminal : ${JSON.stringify(screen)}`);
    });
    await shot('perl-terminal');
    // Débogage. Le terminal garde Ctrl+P pour le shell : on revient d'abord à l'éditeur.
    await cursor(page, 1);
    await openFile(page, 'Calc.pm');
    await cursor(page, 9);
    await page.keyboard.press('F9');
    await openFile(page, 'main.pl');
    await page.keyboard.press('F5');
    await page.waitForSelector('.variable:has-text("$sum"):has-text("11")');
    await page.waitForSelector('.debug-line');
    await page.fill('.console input', '$sum * 3');
    await page.press('.console input', 'Enter');
    await page.waitForSelector('.c-result:has-text("33")');
    await page.click('.variable:has-text("%info")');
    await page.waitForSelector('.variable:has-text("calc")');
    await shot('perl-debogage');
    await page.keyboard.press('Shift+F5');
    await page.waitForSelector('body:not(.debugging)');
    expect(errors).toEqual([]);
  });

  test('zoom de la police : clavier, molette, bornes et mémorisation', async (ctx) => {
    const { app, page, errors, shot } = await launch(ctx, project());
    const size = () => page.evaluate(() => {
      const { editors, monaco } = (window as any).__triskell;
      return editors.editor.getOption(monaco.editor.EditorOption.fontSize) as number;
    });
    await openFile(page, 'main.go');
    expect(await size()).toBe(14);
    await page.keyboard.press('Control+=');
    await page.keyboard.press('Control+Shift++');
    await page.keyboard.press('Control+NumpadAdd');
    expect(await size()).toBe(17);
    await page.waitForSelector('.status button:has-text("17 px")');
    await shot('zoom');
    await page.keyboard.press('Control+-');
    expect(await size()).toBe(16);
    await page.hover('.view-lines');
    await page.keyboard.down('Control');
    await page.mouse.wheel(0, -120);
    await until(async () => (await size()) === 17, 'molette vers le haut');
    await page.mouse.wheel(0, 120);
    await page.mouse.wheel(0, 120);
    await until(async () => (await size()) === 15, 'molette vers le bas');
    await page.keyboard.up('Control');
    // La taille survit au rechargement ; l'interface, elle, ne bouge pas.
    await page.reload();
    await page.waitForSelector('.workbench:not([hidden]) .tree .row');
    expect(await size()).toBe(15);
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.zoomLevel)).toBe(0);
    await page.evaluate(() => { for (let i = 0; i < 80; i++) (window as any).__triskell.runCommand('zoom.out'); });
    await until(async () => (await size()) === 6, 'borne basse');
    await openFile(page, 'main.go');
    await page.keyboard.press('Control+=');
    expect(await size()).toBe(7);
    await page.keyboard.press('Control+0');
    expect(await size()).toBe(14);
    expect(await value(page)).toBe(FILES['main.go']);
    expect(errors).toEqual([]);
  });

  test('zoom séparé de l’arbre des fichiers, du terminal et de l’éditeur', async (ctx) => {
    const { page, errors, shot } = await launch(ctx, project());
    await openFile(page, 'main.go');
    const sizes = () => page.evaluate(() => {
      const { editors, monaco } = (window as any).__triskell;
      const row = document.querySelector('.tree .row')!.getBoundingClientRect().height;
      const line = document.querySelector('.xterm-rows > div')?.getBoundingClientRect().height ?? 0;
      return { editor: editors.editor.getOption(monaco.editor.EditorOption.fontSize) as number, row, line };
    });
    await page.keyboard.press('Control+Shift+T');
    await page.waitForSelector('.xterm-rows > div');
    await page.click('.xterm-screen');
    await page.keyboard.type('stty size');
    await page.keyboard.press('Enter');
    const text = () => page.locator('.xterm-rows').innerText();
    const grids = async () => [...(await text()).matchAll(/^(\d+) (\d+)\s*$/gm)].map((m) => Number(m[2]));
    await until(async () => (await grids()).length === 1, 'taille du terminal');
    const before = await sizes();
    const [columns] = await grids();

    // Terminal au clavier : lui seul grandit, et le shell connaît sa nouvelle largeur.
    for (let i = 0; i < 4; i++) await page.keyboard.press('Control+=');
    await until(async () => (await sizes()).line > before.line, 'terminal agrandi');
    expect(await sizes()).toMatchObject({ editor: before.editor, row: before.row });
    await page.waitForTimeout(200);
    await page.keyboard.type('clear; stty size');
    await page.keyboard.press('Enter');
    await until(async () => (await grids()).some((c) => c < columns), 'largeur transmise au shell');

    // Arbre : molette, puis clavier après un clic.
    await page.hover('.tree .row');
    await page.keyboard.down('Control');
    await page.mouse.wheel(0, -120);
    await page.keyboard.up('Control');
    await until(async () => (await sizes()).row > before.row, 'arbre agrandi');
    const once = (await sizes()).row;
    await page.click('.tree .row:has-text("lib")');
    await page.keyboard.press('Control+=');
    await until(async () => (await sizes()).row > once, 'arbre agrandi au clavier');
    expect((await sizes()).editor).toBe(before.editor);
    await page.click('.tree .row:has-text("Calc.pm")');
    await page.waitForSelector('.tab.active:has-text("Calc.pm")');
    await shot('zoom-zones');
    expect(await page.locator('.zooms button').allInnerTexts()).toEqual(['15 px', '17 px']);

    // Mémorisation, puis retour à la normale zone par zone.
    await page.reload();
    await page.waitForSelector('.workbench:not([hidden]) .tree .row');
    expect((await sizes()).row).toBeGreaterThan(once);
    await page.locator('.zooms button').first().click();
    await until(async () => (await sizes()).row === before.row, 'arbre rétabli');
    expect(await page.locator('.zooms button').allInnerTexts()).toEqual(['17 px']);
    expect(errors).toEqual([]);
  });

  test('thèmes : aperçu, choix, personnalisation, thème du projet ; icônes de fichiers', async (ctx) => {
    const root = project();
    for (const f of ['go.sum', 'README.md', 'Dockerfile', '.gitignore', 'data.json', 'ci.yml', 'run.sh']) writeFileSync(join(root, f), '');
    const { app, page, errors, shot } = await launch(ctx, root);
    const bg = () => page.evaluate(() => [
      getComputedStyle(document.body).backgroundColor,
      getComputedStyle(document.querySelector('.monaco-editor .monaco-editor-background')!).backgroundColor,
    ].join(' / '));
    const both = (rgb: string) => `${rgb} / ${rgb}`;
    const settingsPath = await page.evaluate(() => (window as any).triskell.call('settingsFile', ['user']) as Promise<string>);
    const saved = () => JSON.parse(readFileSync(settingsPath, 'utf8'));
    const run = (id: string) => page.evaluate((i) => (window as any).__triskell.runCommand(i), id);

    // Chaque fichier a son dessin et sa couleur.
    const icons = await page.locator('.tree .row .seti').evaluateAll((all) => all.map((e) => [e.parentElement!.textContent, getComputedStyle(e, '::before').maskImage.slice(0, 9), getComputedStyle(e, '::before').backgroundColor]));
    expect(icons.find((i) => i[0] === 'main.go')).toEqual(['main.go', 'url("data', 'rgb(81, 154, 186)']);
    expect(icons.find((i) => i[0] === 'main_test.go')![2]).toBe('rgb(227, 121, 51)');
    expect(icons).toHaveLength(await page.locator('.tree .row').count() - 2);
    await openFile(page, 'main.go');
    await shot('icones-sombre');

    const initial = await bg();
    expect(initial).toBe(both('rgb(27, 29, 35)'));
    await run('theme.pick');
    await page.fill('.pick input', 'dracula');
    await until(async () => (await bg()) === both('rgb(40, 42, 54)'), 'aperçu');
    await page.keyboard.press('Escape');
    await until(async () => (await bg()) === initial, 'retour après Échap');
    expect(saved().theme).toBe('dark');

    await run('theme.pick');
    await page.fill('.pick input', 'github');
    await page.keyboard.press('Enter');
    await until(async () => (await bg()) === both('rgb(255, 255, 255)') && saved().theme === 'github-light', 'thème choisi');
    expect(saved().tools).toBeTruthy(); // les autres réglages sont gardés
    await shot('icones-clair');

    // Éditeur de thème : chaque couleur se voit aussitôt, rien n'est écrit avant d'enregistrer.
    const color = (key: string, kind = 'text') => page.locator(`.theme-row[data-key="${key}"] input[type="${kind}"]`);
    await run('theme.create');
    await color('bg').fill('#102030');
    await until(async () => (await bg()) === both('rgb(16, 32, 48)'), 'aperçu d’une couleur');
    // Texte foncé sur un fond devenu sombre : signalé.
    expect(await page.locator('.theme-row[data-key="text"] .theme-warning').getAttribute('title')).toContain('Fond de l’éditeur');
    // L'éditeur de thème, lui, reste lisible.
    expect(await color('bg').evaluate((e) => [getComputedStyle(e).backgroundColor, getComputedStyle(e).color])).toEqual(['rgb(253, 253, 252)', 'rgb(35, 39, 46)']);
    await color('bg').fill('#10');
    await color('bg').blur();
    expect(await color('bg').inputValue()).toBe('#102030');
    await shot('theme-editeur');
    await page.click('.theme-editor button:has-text("Annuler")');
    await until(async () => (await bg()) === both('rgb(255, 255, 255)'), 'retour après Annuler');
    expect(saved().theme).toBe('github-light');
    expect(saved().themes).toBeUndefined();

    await run('theme.create');
    await page.click('.theme-editor button.primary');
    await page.waitForSelector('.toast.error:has-text("Donnez un nom")');
    await page.fill('.theme-editor input[aria-label="Nom du thème"]', 'Mon équipe');
    await color('accent', 'color').fill('#aa3366');
    expect(await color('accent').inputValue()).toBe('#aa3366');
    await page.click('.theme-editor button.primary');
    await page.waitForSelector('.theme-editor', { state: 'hidden' });
    expect(saved()).toMatchObject({ theme: 'mon-equipe', themes: { 'mon-equipe': { label: 'Mon équipe', colors: { bg: '#ffffff', accent: '#aa3366' } } } });

    // Son propre thème se modifie sur place, se duplique et se supprime.
    await run('theme.create');
    expect(await page.inputValue('.theme-editor input[aria-label="Nom du thème"]')).toBe('Mon équipe');
    await page.selectOption('.theme-editor select', 'nord');
    await until(async () => (await bg()) === both('rgb(46, 52, 64)'), 'couleurs reprises');
    await page.click('.theme-editor button[title^="Dupliquer"]');
    await page.click('.theme-editor button.primary');
    await page.waitForSelector('.theme-editor', { state: 'hidden' });
    expect(saved()).toMatchObject({ theme: 'mon-equipe-copie', themes: { 'mon-equipe': { colors: { bg: '#ffffff' } }, 'mon-equipe-copie': { label: 'Mon équipe (copie)', colors: { bg: '#2e3440' } } } });
    await run('theme.create');
    await page.click('.theme-editor button[title="Supprimer ce thème"]');
    await page.waitForSelector('.theme-editor', { state: 'hidden' });
    expect(saved().theme).toBe('auto');
    expect(Object.keys(saved().themes)).toEqual(['mon-equipe']);

    await run('theme.pick');
    await page.fill('.pick input', 'Mon équipe');
    await page.keyboard.press('Enter');
    await until(async () => (await bg()) === both('rgb(255, 255, 255)') && saved().theme === 'mon-equipe', 'thème personnel choisi');
    await run('settings.user');
    await page.waitForSelector('.tab.active:has-text("settings.json")');
    // Le schéma des réglages donne une pastille de couleur, et signale une clé erronée.
    await page.evaluate(() => {
      const e = (window as any).__triskell.editors.editor;
      e.revealLineInCenter(e.getValue().split('\n').findIndex((l: string) => l.includes('"bg"')) + 1);
    });
    await page.waitForSelector('.colorpicker-color-decoration');
    await shot('theme-personnalise');
    await page.evaluate(() => {
      const m = (window as any).__triskell.editors.editor.getModel();
      m.setValue(m.getValue().replace('"bg": "#ffffff"', '"bg": "#102030"').replace('"text": "#1f2328"', '"text": "#eeeeee"'));
    });
    await page.keyboard.press('Control+s');
    await until(async () => (await bg()) === both('rgb(16, 32, 48)'), 'couleur modifiée appliquée');
    expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe('dark');

    await page.evaluate(() => {
      const m = (window as any).__triskell.editors.editor.getModel();
      m.setValue(m.getValue().replace('"bg"', '"fond"'));
    });
    await until(async () => (await markers(page, 'settings.json')).some((m) => m.includes('fond')), 'clé inconnue signalée');
    await openFile(page, 'data.json');
    await page.evaluate(() => (window as any).__triskell.editors.editor.getModel().setValue('{"a": }'));
    await until(async () => (await markers(page, 'data.json')).length > 0, 'erreur de syntaxe JSON');

    // Le thème du projet passe avant celui de l'utilisateur.
    mkdirSync(join(root, '.triskell'), { recursive: true });
    writeFileSync(join(root, '.triskell', 'settings.json'), JSON.stringify({ theme: 'equipe', themes: { equipe: { extends: 'nord', colors: { bg: '#203040' } } } }));
    await page.reload();
    await page.waitForSelector('.workbench:not([hidden]) .tree .row');
    await until(() => page.evaluate(() => getComputedStyle(document.body).backgroundColor === 'rgb(32, 48, 64)'), 'thème du projet');
    expect(app.windows()).toHaveLength(1);
    expect(errors).toEqual([]);
  });

  test('charge : résumé, barres, historique, affichage retenu', async (ctx) => {
    const { expect } = ctx;
    const { page, errors, shot } = await launch(ctx, project());
    await openFile(page, 'app.py');
    await ready(page, 'basedpyright');
    await page.keyboard.press('Control+Shift+T');
    await page.waitForSelector('.term .xterm-rows');
    await page.keyboard.type(WINDOWS ? 'while ($true) {}\n' : 'while :; do :; done\n');
    const button = page.locator('.status .load');
    await until(async () => /^\d+ % · [\d,]+ [MG]o$/.test((await button.textContent()) ?? ''), 'résumé');
    // Fenêtre étroite : l'icône seule.
    await page.setViewportSize({ width: 1000, height: 800 });
    const figures = page.locator('.status .load > span:not(.codicon)');
    expect(await figures.isVisible()).toBe(false);
    await page.setViewportSize({ width: 1400, height: 800 });
    await figures.waitFor();

    const view = page.locator('.load-view');
    expect(await view.isVisible()).toBe(false);
    await button.click();
    const row = (label: RegExp) => view.locator('tbody tr').filter({ has: page.locator('th', { hasText: label }) });
    // La boucle du terminal occupe un cœur ; elle est comptée avec les terminaux, pas avec Triskell.
    await until(async () => Number.parseInt(await row(/^Terminaux/).locator('td').first().innerText()) > 30, 'charge du terminal');
    expect(await row(/^Triskell$/).count()).toBe(1);
    expect(await row(/^basedpyright/).count()).toBe(1);
    expect(await view.locator('caption b').allTextContents()).toEqual(['Ce poste']);
    // La plus grande barre de mémoire remplit sa colonne.
    const widths = await view.locator('tbody td:nth-child(3) .load-bar').evaluateAll((all) => all.map((b) => b.getBoundingClientRect().width / b.parentElement!.clientWidth));
    expect(Math.max(...widths)).toBeCloseTo(1, 1);
    expect(Math.min(...widths)).toBeLessThan(0.5);
    expect(await view.locator('tbody th').evaluateAll((all) => all.filter((t) => t.scrollWidth > t.clientWidth).map((t) => t.textContent))).toEqual([]);
    await shot('charge-barres');

    // Elle reste en place pendant le travail, sous une autre vue, et ne prend pas le clavier.
    await page.click('.activity button[title^="Recherche"]');
    expect(await view.isVisible()).toBe(true);
    await openFile(page, 'main.go');

    // Quinze minutes de mesures, dont une interruption.
    await page.evaluate(() => {
      const { load } = (window as any).__triskell;
      const now = load.history.at(-1);
      load.history = Array.from({ length: 445 }, (_, i) => {
        const cpu = 20 + 15 * Math.sin(i / 20) + (i > 300 && i < 330 ? 120 : 0);
        return { ...now, at: now.at - (446 - i) * 2000, desk: { ...now.desk, cpu, memory: (500 + i) * 2 ** 20, parts: [{ label: 'gopls', cpu, memory: 1, count: 1 }] } };
      }).filter((_, i) => i < 100 || i > 140);
    });
    await view.locator('button:text-is("Historique")').click();
    await page.waitForFunction(() => document.querySelectorAll('.load-line').length === 2 && document.querySelector('.load-line')!.getAttribute('d')!.length > 3000);
    // La coupure se voit : deux morceaux de courbe.
    expect(await view.locator('.load-line').first().evaluate((p) => p.getAttribute('d')!.match(/M/g)!.length)).toBe(2);
    const chart = view.locator('.load-chart').first();
    const box = (await chart.locator('svg').boundingBox())!;
    await page.mouse.move(box.x + box.width * 0.7, box.y + 20);
    const tip = page.locator('.load-tip');
    await tip.waitFor();
    expect(await tip.innerText()).toMatch(/^\d\d:\d\d:\d\d\n1[2-5]\d %\nCe poste\n1[2-5]\d %\ngopls$/);
    await shot('charge-historique');
    // Le repère suit son instant quand une mesure arrive.
    const text = await tip.innerText();
    await page.waitForTimeout(2500);
    expect(await tip.innerText()).toBe(text);
    await page.mouse.move(box.x + box.width + 300, box.y - 200);
    await tip.waitFor({ state: 'hidden' });
    // Au clavier : dernière mesure, puis la précédente.
    await chart.focus();
    await page.keyboard.press('ArrowLeft');
    await tip.waitFor();
    const first = await tip.locator('small').innerText();
    await page.keyboard.press('ArrowLeft');
    expect(await tip.locator('small').innerText() < first).toBe(true);
    await page.keyboard.press('Escape');
    await tip.waitFor({ state: 'hidden' });

    // Hauteur et affichage reviennent au lancement suivant.
    const before = (await view.boundingBox())!;
    await page.mouse.move(before.x + 50, before.y);
    await page.mouse.down();
    await page.mouse.move(before.x + 50, before.y - 80, { steps: 4 });
    await page.mouse.up();
    const height = (await view.boundingBox())!.height;
    expect(height).toBeGreaterThan(before.height + 70);
    await page.reload();
    await page.waitForSelector('.load-view [aria-pressed="true"]:text-is("Historique")');
    expect((await view.boundingBox())!.height).toBeCloseTo(height, 0);
    await button.click();
    await view.waitFor({ state: 'hidden' });
    expect(errors).toEqual([]);
  });

  test('secret : mot de la palette, pilules, thème, lapin et pluie de fond', async (ctx) => {
    const { expect } = ctx;
    const root = project();
    const { page, errors, shot, home } = await launch(ctx, root);
    const saved = () => JSON.parse(readFileSync(join(home, 'config', 'triskell', 'settings.json'), 'utf8'));
    const run = (id: string) => page.evaluate((i) => (window as any).__triskell.runCommand(i), id);
    const themes = async () => {
      await run('theme.pick');
      const all = await page.locator('.pick-item span').allTextContents();
      await page.keyboard.press('Escape');
      await page.waitForSelector('.overlay', { state: 'detached' });
      return all;
    };
    const secret = async () => {
      await run('go.command');
      await page.fill('.pick input', 'matri');
      expect((await page.locator('.pick-item').allTextContents()).filter((t) => /matrix|pluie/i.test(t) || !t.trim())).toEqual([]);
      await page.keyboard.type('x');
      await page.waitForSelector('.wake');
    };
    await openFile(page, 'main.go');
    expect(await themes()).not.toContain('Matrix');

    // Une touche abrège le texte ; la pilule bleue ne change rien.
    await secret();
    expect(await page.locator('.pill.red').isVisible()).toBe(false);
    await page.keyboard.press('Enter');
    await page.waitForSelector('.pill.red:focus');
    await shot('matrix-pilules');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.overlay', { state: 'detached' });
    expect(await page.evaluate(() => (window as any).__triskell.editors.editor.hasTextFocus())).toBe(true);
    expect(saved().theme).toBe('dark');
    expect(await themes()).not.toContain('Matrix');
    expect(await page.locator('.rabbit').count()).toBe(0);

    // La rouge lance la pluie, qui s'arrête seule, et installe le thème.
    await secret();
    await page.click('.pill.red', { timeout: patience(12_000) });
    await page.waitForSelector('.downpour canvas');
    await page.waitForTimeout(1200);
    await shot('matrix-pluie');
    await page.waitForSelector('.overlay', { state: 'detached' });
    expect(saved()).toMatchObject({ theme: 'matrix', tools: { python: DEBUG_PYTHON } });
    expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe('rgb(5, 10, 6)');
    expect(await page.evaluate(() => (window as any).__triskell.editors.editor.hasTextFocus())).toBe(true);
    await shot('matrix-theme');

    // Le lapin relance la pluie, une touche l'arrête sans atteindre le fichier.
    await page.click('.rabbit');
    await page.waitForSelector('.downpour');
    await page.keyboard.press('a');
    await page.waitForSelector('.overlay', { state: 'detached' });
    expect(existsSync(join(root, 'lapin_blanc.txt'))).toBe(false);
    expect(await value(page)).toBe(FILES['main.go']);

    // Pluie de fond : coupée au départ, puis réglable depuis la palette.
    expect(await page.locator('.center > .rain').count()).toBe(0);
    await page.evaluate(() => (window as any).__triskell.runCommand('terminal.new'));
    await run('go.command');
    await page.fill('.pick input', 'pluie de code');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.center > .rain', { state: 'attached' });
    expect(saved().matrixRain).toBe(true);
    const seen = await page.evaluate(() => ['.monaco-editor', '.monaco-editor .margin', '.monaco-editor-background', '.panel'].map((s) => getComputedStyle(document.querySelector(`.center ${s}`)!).backgroundColor));
    expect(new Set(seen)).toEqual(new Set(['rgba(0, 0, 0, 0)']));
    await page.waitForTimeout(500);
    await shot('matrix-fond');
    await run('matrix.rain');
    await page.waitForSelector('.center > .rain', { state: 'detached' });

    // Le thème reste dans la liste une fois trouvé ; un autre range le lapin.
    await run('theme.pick');
    await page.fill('.pick input', 'dracula');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.rabbit', { state: 'detached' });
    expect(await themes()).toContain('Matrix');

    // Le même secret en ligne de commande de Vim, animations réduites : pas de pluie.
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await run('keymap.pick');
    await page.click('.pick-item:has-text("Neovim")');
    await page.waitForSelector('.mode-name:text-is("NORMAL")');
    await cursor(page, 1);
    await page.keyboard.type(':');
    // Les réglages finissent de se relire : la ligne de commande garde le focus.
    await page.waitForTimeout(500);
    await page.keyboard.type('matrix');
    await page.keyboard.press('Enter');
    await page.click('.wake .pill.red');
    await page.waitForSelector('.rabbit');
    expect(await page.locator('.overlay').count()).toBe(0);
    expect(saved().theme).toBe('matrix');

    // Et avec M-x d'Emacs.
    await run('keymap.pick');
    await page.click('.pick-item:has-text("Emacs")');
    await cursor(page, 1);
    await page.keyboard.press('Alt+x');
    await page.waitForSelector('.pick input:focus');
    // Les réglages finissent de se relire après le choix des raccourcis : la palette garde le focus.
    await page.waitForTimeout(500);
    expect(await page.locator('.pick input:focus').count()).toBe(1);
    await page.keyboard.type('matrix');
    await page.waitForSelector('.wake');
    await page.keyboard.press('Escape');
    await page.waitForSelector('.overlay', { state: 'detached' });
    expect(await value(page)).toBe(FILES['main.go']);
    expect(errors).toEqual([]);
  });

  test('raccourcis Neovim : modes, commandes, presse-papiers, sauts, éditeur partagé', async (ctx) => {
    const { expect } = ctx;
    const root = small({ 'go.mod': 'module exemple\n\ngo 1.22\n', 'main.go': 'package main\n\nfunc main() {\n\tprintln(aide(1))\n\tprintln("fin")\n}\n', 'aide.go': 'package main\n\n// aide ajoute un.\nfunc aide(n int) int {\n\treturn n + 1\n}\n' });
    const { page, errors, shot, home } = await launch(ctx, root);
    const line = page.locator('.editor-group.focused .mode-line');
    const mode = (name: string) => page.waitForSelector(`.editor-group.focused .mode-name:text-is("${name}")`);
    const type = (keys: string) => page.keyboard.type(keys);
    const ex = async (command: string) => (await type(`:${command}`), await page.keyboard.press('Enter'));
    await openFile(page, 'main.go');
    expect(await page.locator('.mode-line:visible').count()).toBe(0);
    await page.keyboard.press('Control+Shift+p');
    await page.fill('.pick input', 'neovim');
    await page.keyboard.press('Enter');
    await page.click('.pick-item:has-text("Neovim")');
    await mode('NORMAL');
    expect(JSON.parse(readFileSync(join(home, 'config', 'triskell', 'settings.json'), 'utf8')).keymap).toBe('neovim');
    await page.waitForSelector('.status button:text-is("Neovim")');

    // Une lettre n'écrit rien en mode normal ; elle écrit en insertion.
    await cursor(page, 5);
    await type('zq');
    await type('yyp');
    await type('f"ci"');
    await mode('INSERTION');
    await type('deux');
    await shot('neovim-insertion');
    await page.keyboard.press('Escape');
    await mode('NORMAL');
    await ctx.expect.poll(() => value(page)).toContain('\tprintln("fin")\n\tprintln("deux")\n');
    await type('u');
    await type('Vj');
    await mode('VISUEL LIGNE');
    await page.keyboard.press('Escape');
    await ex('%s/fin/FIN/g');
    await ctx.expect.poll(() => value(page)).toContain('println("FIN")');
    await ex('w');
    await ctx.expect.poll(() => readFileSync(join(root, 'main.go'), 'utf8')).toContain('println("FIN")');
    await ex('nexistepas');
    await ctx.expect.poll(() => line.textContent()).toContain('Commande inconnue : nexistepas');
    await shot('neovim-inconnue');

    // Commentaire, presse-papiers dans les deux sens.
    await cursor(page, 5);
    await type('gcc');
    await ctx.expect.poll(() => value(page)).toContain('\t// println("FIN")');
    await type('gcc');
    await type('"+yy');
    await ctx.expect.poll(() => page.evaluate(() => navigator.clipboard.readText().then((s) => s.replaceAll('\r\n', '\n')))).toBe('\tprintln("FIN")\n');
    await page.evaluate(() => navigator.clipboard.writeText('\t// dehors\n'));
    await type('"');
    await page.waitForTimeout(150);
    await type('+p');
    await ctx.expect.poll(() => value(page)).toContain('println("FIN")\n\t// dehors\n');
    await ex('w');

    // Définition dans un autre fichier, puis retour et aller ; Ctrl+O n'ouvre pas de dossier.
    await ready(page, 'go');
    await cursor(page, 4, 10);
    await type('gd');
    await page.waitForSelector('.tab.active:has-text("aide.go")');
    await mode('NORMAL');
    await page.keyboard.press('Control+o');
    await page.waitForSelector('.tab.active:has-text("main.go")');
    expect(await page.evaluate(() => (window as any).__triskell.editors.editor.getPosition().lineNumber)).toBe(4);
    await page.keyboard.press('Control+i');
    await page.waitForSelector('.tab.active:has-text("aide.go")');
    await type('gg');
    await type('/ajoute');
    await page.keyboard.press('Enter');
    expect(await page.evaluate(() => (window as any).__triskell.editors.editor.getPosition().lineNumber)).toBe(3);
    await type('gT');
    await page.waitForSelector('.tab.active:has-text("main.go")');

    // Côtés : Ctrl+W ne ferme pas l'onglet ; :only garde les onglets.
    await page.keyboard.press('Control+w');
    await type('v');
    await page.waitForSelector('.split .editor-group:nth-of-type(1)');
    expect(await page.locator('.mode-line:visible').count()).toBe(2);
    await shot('neovim-partage');
    await page.keyboard.press('Control+w');
    await type('h');
    await page.waitForSelector('.editor-group.focused .tab:has-text("aide.go")');
    await ex('e aide.go');
    await page.waitForSelector('.editor-group.focused .tab.active:has-text("aide.go")');
    await ex('only');
    await ctx.expect.poll(() => page.locator('.split').count()).toBe(0);
    expect(await page.locator('.tab').count()).toBe(2);

    // Complétion en insertion, et liste refermée par Échap.
    await type('Go');
    await type('func b() { ai');
    await page.keyboard.press('Control+n');
    await page.waitForSelector('.suggest-widget.visible');
    await page.keyboard.press('Escape');
    await mode('NORMAL');
    await ctx.expect.poll(() => page.locator('.suggest-widget.visible').count()).toBe(0);
    // :q! abandonne, Ctrl+P reste à l'application.
    await ex('q!');
    await page.waitForSelector('.tab.active:has-text("main.go")');
    expect(readFileSync(join(root, 'aide.go'), 'utf8')).not.toContain('func b');
    await openFile(page, 'aide.go');
    await ctx.expect.poll(() => value(page)).not.toContain('func b');
    await type('ix');
    await page.keyboard.press('Escape');
    await ex('wq');
    await ctx.expect.poll(() => readFileSync(join(root, 'aide.go'), 'utf8')).toMatch(/^xpackage/);
    await ctx.expect.poll(() => page.locator('.tab').count()).toBe(1);

    // Retour aux raccourcis par défaut, sans relancer.
    await page.click('.status button:text-is("Neovim")');
    await page.click('.pick-item:has-text("Par défaut")');
    await ctx.expect.poll(() => page.locator('.mode-line:visible').count()).toBe(0);
    await cursor(page, 1);
    await type('dd');
    await ctx.expect.poll(() => value(page)).toMatch(/^ddpackage/);
    expect(errors).toEqual([]);
  });

  test('raccourcis Emacs : région, anneau, préfixes, recherche, sauts', async (ctx) => {
    const { expect } = ctx;
    const root = small({ 'go.mod': 'module exemple\n\ngo 1.22\n', 'main.go': 'package main\n\nfunc main() {\n\tprintln(aide(1))\n}\n', 'aide.go': 'package main\n\nfunc aide(n int) int {\n\treturn n + 1\n}\n', 'notes.txt': 'un deux trois\nquatre cinq\nsix\n' });
    const { page, errors, shot } = await launch(ctx, root);
    const press = async (...keys: string[]) => { for (const k of keys) await page.keyboard.press(k); };
    const text = () => value(page);
    const at = () => page.evaluate(() => { const p = (window as any).__triskell.editors.editor.getPosition(); return [p.lineNumber, p.column]; });
    const note = () => page.locator('.editor-group.focused .mode-note').textContent();
    await openFile(page, 'notes.txt');
    await page.evaluate(() => (window as any).__triskell.runCommand('keymap.pick'));
    await page.click('.pick-item:has-text("Emacs")');
    await page.waitForSelector('.mode-name:text-is("EMACS")');
    await cursor(page, 1);
    // Ctrl+N, Ctrl+P, Ctrl+B et Ctrl+W ne vont pas à l'application.
    await press('Control+n', 'Control+e', 'Control+b');
    expect(await at()).toEqual([2, 11]);
    await press('Control+p', 'Control+a', 'Alt+f');
    expect(await at()).toEqual([1, 3]);
    await press('Control+Space', 'Alt+f', 'Control+w');
    expect(await text()).toBe('un trois\nquatre cinq\nsix\n');
    // Deux C-k qui se suivent se collent ensemble.
    await press('Control+a', 'Control+k', 'Control+k');
    expect(await text()).toBe('quatre cinq\nsix\n');
    await press('Control+n', 'Control+y');
    expect(await text()).toBe('quatre cinq\nun trois\nsix\n');
    expect(await at()).toEqual([3, 1]);
    await press('Alt+y');
    expect(await text()).toBe('quatre cinq\n deuxsix\n');
    await press('Alt+y');
    expect(await text()).toBe('quatre cinq\nun trois\nsix\n');
    // Les copies de l'éditeur partent en différé : la dernière effacerait celle-ci.
    await page.waitForTimeout(500);
    await page.evaluate(() => navigator.clipboard.writeText('dehors '));
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.waitForTimeout(150);
    await press('Control+y');
    expect(await text()).toBe('quatre cinq\nun trois\ndehors six\n');
    await press('Control+/');
    expect(await text()).toBe('quatre cinq\nun trois\nsix\n');
    // Argument numérique, marque et flèches, abandon.
    await press('Alt+Shift+<');
    expect(await at()).toEqual([1, 1]);
    await press('Control+u', '3', 'Control+f');
    expect(await at()).toEqual([1, 4]);
    await press('Control+Space', 'ArrowRight', 'ArrowRight');
    expect(await page.evaluate(() => { const s = (window as any).__triskell.editors.editor.getSelection(); return s.endColumn - s.startColumn; })).toBe(2);
    await press('Control+g');
    expect(await note()).toBe('Abandon');
    await press('Control+x');
    expect(await note()).toBe('C-x-');
    await press('q');
    expect(await note()).toBe('C-x q n’est pas défini');
    await shot('emacs');
    expect(await text()).toBe('quatre cinq\nun trois\nsix\n');
    await press('Alt+u');
    expect(await text()).toBe('quatrE cinq\nun trois\nsix\n');
    // Recherche : Entrée s'arrête sur le résultat, C-g revient au départ.
    await press('Alt+Shift+<', 'Control+s');
    await page.waitForSelector('.find-widget.visible');
    await page.keyboard.type('i');
    await ctx.expect.poll(async () => (await at())[0]).toBe(1);
    await press('Control+s');
    await ctx.expect.poll(async () => (await at())[0]).toBe(2);
    await press('Enter');
    await ctx.expect.poll(() => page.locator('.find-widget.visible').count()).toBe(0);
    expect((await at())[0]).toBe(2);
    await press('Control+s', 'Control+s');
    await press('Control+g');
    expect((await at())[0]).toBe(2);
    await press('Control+x', 'Control+s');
    await ctx.expect.poll(() => readFileSync(join(root, 'notes.txt'), 'utf8')).toBe('quatrE cinq\nun trois\nsix\n');

    // Fichiers, listes parcourues avec C-n, côtés, définition et retour.
    await press('Control+x', 'Control+f');
    await page.fill('.pick input', 'main.go');
    await page.waitForSelector('.pick-item.active:has-text("main.go")');
    await press('Enter');
    await page.waitForSelector('.tab.active:has-text("main.go")');
    await ready(page, 'go');
    await cursor(page, 4, 10);
    await press('Alt+.');
    await page.waitForSelector('.tab.active:has-text("aide.go")');
    await press('Alt+,');
    await page.waitForSelector('.tab.active:has-text("main.go")');
    expect(await at()).toEqual([4, 10]);
    await press('Control+x', 'b');
    await page.waitForSelector('.pick-item.active');
    const first = await page.locator('.pick-item.active').textContent();
    await press('Control+n');
    expect(await page.locator('.pick-item.active').textContent()).not.toBe(first);
    await press('Control+g');
    await ctx.expect.poll(() => page.locator('.pick').count()).toBe(0);
    await press('Control+x', '3');
    await page.waitForSelector('.split');
    await press('Control+x', 'o', 'Control+x', '1');
    await ctx.expect.poll(() => page.locator('.split').count()).toBe(0);
    await page.waitForSelector('.tab.active:has-text("main.go")');
    await press('Alt+x');
    await page.waitForSelector('.pick input');
    await press('Escape', 'Control+x', 'k');
    await ctx.expect.poll(() => page.locator('.tab').count()).toBe(2);
    expect(errors).toEqual([]);
  });

  test('session : arrêt brutal, fermeture normale, fichier changé ou supprimé entre-temps', async (ctx) => {
    const root = project();
    const first = await launch(ctx, root);
    let { page } = first;
    const { home } = first;
    const tabs = () => page.locator('.tab').allInnerTexts().then((all) => all.map((t) => t.trim()));
    const dirty = () => page.locator('.tab.dirty').allInnerTexts().then((all) => all.map((t) => t.trim()));
    const session = () => {
      const [file] = readdirSync(join(home, 'sessions')).filter((f) => f.endsWith('.json'));
      return { file: join(home, 'sessions', file), data: JSON.parse(readFileSync(join(home, 'sessions', file), 'utf8')) };
    };
    await openFile(page, 'main.pl');
    await openFile(page, 'app.py');
    await openFile(page, 'go.mod');
    await openFile(page, 'main.go');
    await cursor(page, 7, 3);
    await page.keyboard.press('F9');
    await openFile(page, 'app.py');
    await cursor(page, 5, 1);
    await page.keyboard.type('# brouillon\n');
    await until(() => existsSync(join(home, 'sessions')) && readdirSync(join(home, 'sessions')).some((f) => f.endsWith('.json')), 'première sauvegarde');
    await until(() => session().data.tabs.some((t: any) => t.unsaved?.text.includes('# brouillon\n')), 'session écrite pendant la frappe');
    if (!WINDOWS) expect(statSync(session().file).mode & 0o777).toBe(0o600);

    // Arrêt brutal, puis relance sans indiquer de dossier.
    await crash(first.app);
    // L’avis ne reste que quatre secondes : le guetter dès l’ouverture de la fenêtre.
    const second = await launch(ctx, root, { home, folder: false, wait: false });
    page = second.page;
    await page.waitForSelector('.toast:has-text("app.py")');
    expect(await tabs()).toEqual(['main.pl', 'app.py', 'go.mod', 'main.go']);
    expect(await dirty()).toEqual(['app.py']);
    await page.waitForSelector('.tab.active:has-text("app.py")');
    expect(await value(page)).toContain('# brouillon');
    expect(readFileSync(join(root, 'app.py'), 'utf8')).toBe(FILES['app.py']);
    expect(await page.evaluate(() => (window as any).__triskell.editors.editor.getPosition().lineNumber)).toBe(6);
    await second.shot('session');
    // Annuler ramène au contenu du disque.
    await cursor(page, 6);
    await page.keyboard.press('Control+z');
    await until(async () => (await value(page)) === FILES['app.py'] && !(await dirty()).length, 'annulation');
    await page.keyboard.press('Control+Shift+z');
    await until(async () => (await dirty()).length === 1, 'rétablissement');
    await page.click('.tab:has-text("main.go")');
    expect(await page.evaluate(() => (window as any).__triskell.editors.breakpoints.size)).toBe(1);
    await page.waitForSelector('.bp');
    expect(await page.evaluate(() => (window as any).__triskell.editors.editor.getPosition())).toMatchObject({ lineNumber: 7, column: 3 });
    await cursor(page, 1);
    await page.keyboard.type('// à garder\n');
    await page.click('.tab:has-text("main.pl") .codicon-close');
    expect(second.errors).toEqual([]);

    // Fermeture normale : aucune question, rien de perdu.
    const closed = new Promise((r) => second.app.process().once('exit', r));
    await second.app.evaluate(({ BrowserWindow, dialog }) => {
      dialog.showMessageBoxSync = () => { throw new Error('question inattendue'); };
      setTimeout(() => BrowserWindow.getAllWindows()[0].close(), 0);
    });
    await closed;
    writeFileSync(join(root, 'app.py'), 'changé = 1\n');
    rmSync(join(root, 'go.mod'));
    rmSync(join(root, 'main.go'));
    const third = await launch(ctx, root, { home });
    page = third.page;
    await page.waitForSelector('.tab');
    await until(async () => (await tabs()).join() === 'app.py,main.go', 'onglets');
    expect(await dirty()).toEqual(['app.py', 'main.go']);
    await page.waitForSelector('.tab.active:has-text("main.go")');
    expect(await value(page)).toMatch(/^\/\/ à garder/);
    await page.keyboard.press('Control+s');
    await until(async () => (await dirty()).join() === 'app.py', 'fichier supprimé recréé');
    // Le premier bouton (« Garder ma version ») répond à la question sur le conflit.
    await third.app.evaluate(({ dialog }) => {
      const show = dialog.showMessageBox as any;
      dialog.showMessageBox = ((...a: any[]) => ((globalThis as any).question = a[1].message, show(...a))) as any;
    });
    await page.click('.tab:has-text("app.py")');
    await page.keyboard.press('Control+s');
    await until(async () => !(await dirty()).length, 'conflit réglé');
    expect(await third.app.evaluate(() => (globalThis as any).question)).toContain('a changé sur le disque');
    expect(readFileSync(join(root, 'app.py'), 'utf8')).toContain('# brouillon');

    // Changer de dossier garde le brouillon du premier, sans le mêler au second.
    await cursor(page, 1);
    await page.keyboard.type('# second brouillon\n');
    const other = tempDir('triskell-autre-');
    writeFileSync(join(other, 'b.txt'), 'b\n');
    const go = async (folder: string) => {
      await third.app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [path] })) as any; }, folder);
      await page.keyboard.press('Control+o');
    };
    await go(other);
    await page.waitForSelector('.tree .row:has-text("b.txt")');
    expect(await tabs()).toEqual([]);
    await openFile(page, 'b.txt');
    await page.waitForTimeout(1000);
    await go(root);
    await until(async () => (await tabs()).join() === 'app.py,main.go', 'retour au premier dossier');
    expect(await value(page)).toContain('# second brouillon');
    expect(third.errors).toEqual([]);
  });

  test('plusieurs dossiers : ajout, recherche, écriture, reprise et retrait', async (ctx) => {
    const root = project();
    const other = small({ 'autre.py': 'def ailleurs():\n    return inconnu\n', 'app.py': 'x = 1\n' });
    const name = other.split('/').pop()!;
    const first = await launch(ctx, root);
    const { home } = first;
    const choose = (app: ElectronApplication, path: string) => app.evaluate(({ dialog }, p) => {
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [p] })) as any;
    }, path);
    const run = (page: Page, id: string) => page.evaluate((c) => (window as any).__triskell.runCommand(c), id);
    const roots = (page: Page) => page.locator('.tree .row.root > span:not(.codicon)').allInnerTexts();
    let { page } = first;
    expect(await roots(page)).toEqual([]);
    // Un onglet modifié et un fichier de l'autre dossier, encore en lecture seule.
    await openFile(page, 'app.py');
    await ready(page, 'basedpyright');
    await page.evaluate((p) => (window as any).__triskell.editors.open(p), join(other, 'autre.py'));
    await page.waitForSelector('.tab.active:has-text("autre.py") .codicon-lock');

    await choose(first.app, join(root, 'lib'));
    await run(page, 'folder.add');
    await page.waitForSelector('.toast.error:has-text("déjà visible")');
    await choose(first.app, other);
    await page.click('.sidebar button[title^="Ajouter un dossier"]');
    await page.waitForSelector(`.tree .row.root:has-text("${name}")`);
    expect(await roots(page)).toEqual([root.split('/').pop(), name]);
    expect(await page.locator('.tab').count()).toBe(2);
    await page.waitForSelector('.tree .row:has-text("autre.py")');
    expect(await page.locator('.tab.active .codicon-lock').count()).toBe(0);
    // Les serveurs du nouveau projet démarrent avec son premier fichier.
    await until(async () => (await markers(page, 'autre.py')).some((m) => m.includes('inconnu')), 'erreur du projet ajouté', 20_000);
    await first.shot('plusieurs-dossiers');

    await cursor(page, 1);
    await page.keyboard.type('# ici\n');
    await page.keyboard.press('Control+s');
    await until(() => readFileSync(join(other, 'autre.py'), 'utf8').startsWith('# ici\n'), 'enregistré dans l’autre dossier');
    await page.keyboard.press('Control+p');
    await page.fill('.pick input', 'app.py');
    await page.waitForSelector(`.pick-item small:text-is("${name}/app.py")`);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Control+Shift+F');
    await page.keyboard.type('ailleurs');
    await page.keyboard.press('Enter');
    await page.waitForSelector(`.search-file:has-text("${name}/autre.py")`);
    // Nouveau fichier et nouveau dossier au bon endroit.
    await page.click('.activity button[title="Explorateur"]');
    await page.click(`.tree .row.root:has-text("${name}")`, { button: 'right' });
    await page.click('.context-menu button:text-is("Nouveau fichier")');
    await page.keyboard.type('texte');
    await page.keyboard.press('Control+s');
    await page.waitForSelector('.pick input');
    expect(await page.inputValue('.pick input')).toBe(`${other}/`);
    await page.keyboard.type('note.txt');
    await page.keyboard.press('Enter');
    await until(() => existsSync(join(other, 'note.txt')) && readFileSync(join(other, 'note.txt'), 'utf8') === 'texte', 'nouveau fichier');
    // Une modification faite ailleurs apparaît.
    writeFileSync(join(other, 'dehors.txt'), '');
    await page.waitForSelector('.tree .row:has-text("dehors.txt")');
    await page.keyboard.type('pas enregistré');
    await until(() => readdirSync(join(home, 'sessions')).some((f) => readFileSync(join(home, 'sessions', f), 'utf8').includes('pas enregistré')), 'session');
    expect(first.errors).toEqual([]);
    await first.app.evaluate(({ app }) => app.exit(0)).catch(() => {});

    // Rouvrir le dossier principal rouvre l'ensemble.
    const again = await launch(ctx, root, { home });
    page = again.page;
    await page.waitForSelector('.tab.active.dirty:has-text("note.txt")');
    expect(await roots(page)).toEqual([root.split('/').pop(), name]);
    expect(await page.locator('.tab.active .codicon-lock').count()).toBe(0);
    // Première réponse : « Enregistrer ».
    await page.click(`.tree .row.root:has-text("${name}")`, { button: 'right' });
    await page.click('text="Retirer de l’espace de travail"');
    await until(async () => (await roots(page)).length === 0, 'retiré');
    expect((await page.locator('.tab').allInnerTexts()).map((x) => x.trim())).toEqual(['app.py']);
    expect(readFileSync(join(other, 'note.txt'), 'utf8')).toContain('pas enregistré');
    expect(JSON.parse(readFileSync(join(home, 'state.json'), 'utf8')).folders).toEqual({});

    await until(() => readdirSync(join(home, 'sessions')).every((f) => !readFileSync(join(home, 'sessions', f), 'utf8').includes('note.txt')), 'session à jour');
    // Disparu : gardé, signalé, et retirable.
    await choose(again.app, other);
    await run(page, 'folder.add');
    await until(async () => (await roots(page)).length === 2, 'ajouté à nouveau');
    // Windows ne renomme pas un dossier que l'application surveille : elle s'arrête d'abord.
    await again.app.evaluate(({ app }) => app.exit(0)).catch(() => {});
    await until(() => {
      try {
        return renameSync(other, `${other}-parti`), true;
      } catch {
        return false;
      }
    }, 'dossier renommé');
    const last = await launch(ctx, root, { home });
    await last.page.waitForSelector('.tree .row.root.missing:has-text("introuvable")');
    await last.page.click('.tree .row.root.missing', { button: 'right' });
    await last.page.click('text="Retirer de l’espace de travail"');
    await until(async () => (await roots(last.page)).length === 0, 'retiré');
    expect([...again.errors, ...last.errors]).toEqual([]);
  });

  test('langue : anglais choisi, repris au redémarrage, « auto » selon le système', async (ctx) => {
    const root = small({ 'a.go': 'package a\n' });
    const first = await launch(ctx, root);
    const run = (page: Page, id: string) => page.evaluate((c) => (window as any).__triskell.runCommand(c), id);
    const menus = (app: ElectronApplication) => app.evaluate(({ Menu }) => Menu.getApplicationMenu()!.items.map((i) => i.label));
    const tabs = (page: Page) => page.$$eval('.activity button', (all) => all.map((b) => b.getAttribute('aria-label')));
    expect(await menus(first.app)).toEqual(expect.arrayContaining(['Fichier', 'Affichage', 'Aide']));
    expect(await tabs(first.page)).toContain('Explorateur');

    // Rien ne change avant de redémarrer ; revenir au français retire toute question.
    await first.app.evaluate(({ app }) => void (app.relaunch = () => void process.stdout.write('relancé\n')));
    let out = '';
    first.app.process().stdout!.on('data', (d) => (out += d));
    void run(first.page, 'language.pick');
    await first.page.click('.pick-item:has-text("English")');
    await first.page.waitForSelector('.toast:has-text("La langue changera au prochain démarrage")');
    const file = join(first.home, 'config', 'triskell', 'settings.json');
    expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ language: 'en', theme: 'dark' });
    expect(await tabs(first.page)).toContain('Explorateur');
    // La fenêtre se ferme aussitôt, mais Windows met plusieurs secondes à terminer le programme.
    const closed = first.app.waitForEvent('close', { timeout: patience(30_000) });
    await first.page.click('.toast >> text="Redémarrer"');
    await closed;
    await until(() => out.includes('relancé'), 'Triskell relancé');
    expect(first.errors).toEqual([]);

    const second = await launch(ctx, root, { home: first.home, language: 'en' });
    expect(await menus(second.app)).toEqual(expect.arrayContaining(['File', 'Edit', 'View', 'Help']));
    expect(await tabs(second.page)).toContain('Explorer');
    expect(await second.page.evaluate(() => document.documentElement.lang)).toBe('en');
    await second.shot('anglais');
    // Aucun mot français dans ce qui est affiché, vue par vue.
    // La barre est redessinée à chaque choix.
    for (const [i, name] of (await tabs(second.page)).entries()) {
      await second.page.locator('.activity button').nth(i).click();
      await second.shot(`anglais-${name}`);
      const text = await second.page.evaluate(() => [document.body.innerText, ...[...document.querySelectorAll('[title],[aria-label],[placeholder]')].map((e) => ['title', 'aria-label', 'placeholder'].map((a) => e.getAttribute(a)).join(' '))].join('\n'));
      expect(text.split('\n').filter((l) => /[À-ÿ«»]| (?:le|la|les|des|du|un|une) /.test(l))).toEqual([]);
    }
    expect(second.errors).toEqual([]);

    for (const [system, menu] of [['fr-CA', 'Fichier'], ['de-DE', 'File']]) {
      const { app } = await launch(ctx, root, { language: 'auto', env: { TRISKELL_LOCALE: system } });
      expect(await menus(app)).toContain(menu);
    }
  });

  test.skipIf(!!packaged || WINDOWS)('mise à jour : avis, version ignorée, téléchargement, remplacement et relance', async (ctx) => {
    const root = small({ 'a.txt': 'bonjour\n' });
    const place = tempDir('triskell-maj-');
    const image = join(place, 'Triskell.AppImage');
    writeFileSync(image, 'ancienne');
    const fresh = `#!/bin/sh\nprintf '%s\\n' "$@" > '${place}/lancee.txt'\n`;
    let sum = 'faux';
    let online = true;
    const server = createServer((req, res) => {
      if (!online) return void res.writeHead(503).end();
      if (req.url!.startsWith('/latest-linux.yml')) return void res.end(JSON.stringify({ version: '9.1.0', files: [{ url: 'Triskell-9.1.0.AppImage', sha512: sum, size: fresh.length }], path: 'Triskell-9.1.0.AppImage', sha512: sum, releaseNotes: '# Titre\n- Première nouveauté', releaseDate: '2027-01-05T10:00:00.000Z' }));
      if (req.url!.startsWith('/Triskell-9.1.0.AppImage')) return void res.end(fresh);
      res.writeHead(404).end();
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    ctx.onTestFinished(() => void server.close());
    const config = join(place, 'app-update.yml');
    writeFileSync(config, `provider: generic\nurl: http://127.0.0.1:${(server.address() as { port: number }).port}\nupdaterCacheDirName: triskell-updater\n`);
    const env = { TRISKELL_UPDATE_CONFIG: config, APPIMAGE: image, APPDIR: `${repo}//node_modules`, XDG_CACHE_HOME: join(place, 'cache') };
    const { page, app, home, shot } = await launch(ctx, root, { env });
    const check = () => page.evaluate(() => (window as any).__triskell.runCommand('update.check'));

    // L'avis arrive seul ; « Ignorer » le fait taire, la demande explicite le ramène.
    await page.click('.status .update:has-text("Triskell 9.1.0")');
    await page.waitForSelector('.update-dialog:has-text("Première nouveauté"):has-text("5 janvier 2027")');
    await shot('mise-a-jour');
    await page.click('text="Ignorer cette version"');
    await page.waitForSelector('.update-dialog', { state: 'detached' });
    expect(JSON.parse(readFileSync(join(home, 'updates.json'), 'utf8'))).toEqual({ skipped: '9.1.0' });
    online = false;
    await check();
    await page.waitForSelector('.toast.error:has-text("Recherche de mise à jour impossible")');
    online = true;
    await check();
    // Somme de contrôle fausse : rien n'est gardé.
    await page.click('text="Télécharger"');
    await page.waitForSelector('.toast.error:has-text("le fichier reçu est abîmé")');
    expect(readFileSync(image, 'utf8')).toBe('ancienne');
    sum = createHash('sha512').update(fresh).digest('base64');
    await page.keyboard.press('Escape');
    await check();
    await page.click('text="Télécharger"');
    await page.waitForSelector('text="Redémarrer et mettre à jour"');
    await shot('mise-a-jour-prete');
    expect(readFileSync(image, 'utf8')).toBe('ancienne');
    await page.click('text="Plus tard"');

    // Un texte non enregistré survit au redémarrage.
    await openFile(page, 'a.txt');
    await cursor(page, 1);
    await page.keyboard.type('brouillon ');
    await page.click('.status .update:has-text("prêt")');
    const closed = app.waitForEvent('close');
    await page.click('text="Redémarrer et mettre à jour"');
    await closed;
    await until(() => existsSync(join(place, 'lancee.txt')), 'nouvelle version lancée');
    expect(readFileSync(image, 'utf8')).toBe(fresh);
    expect(readFileSync(join(place, 'lancee.txt'), 'utf8')).toContain(`--no-sandbox`);
    expect(readdirSync(join(home, 'sessions')).some((f) => readFileSync(join(home, 'sessions', f), 'utf8').includes('brouillon bonjour'))).toBe(true);
  });

  test.skipIf(!!packaged || WINDOWS)('menu des applications : ajout, AppImage renommée, retrait ; rien hors d’une AppImage', async (ctx) => {
    const root = small({ 'a.txt': 'bonjour\n' });
    const place = tempDir('triskell-menu-');
    const [image, renamed] = [join(place, 'Triskell.AppImage'), join(place, 'Triskell 2.AppImage')];
    writeFileSync(image, '', { mode: 0o755 });
    const data = join(place, 'donnees');
    const entry = join(data, 'applications', 'triskell.desktop');
    const env = (APPIMAGE: string) => ({ APPIMAGE, APPDIR: join(repo, 'node_modules'), XDG_DATA_HOME: data });
    const help = (app: ElectronApplication) => app.evaluate(({ Menu }) => Menu.getApplicationMenu()!.items.at(-1)!.submenu!.items.map((i) => i.label));
    const palette = async (page: Page, text: string) => {
      await page.keyboard.press('Control+Shift+P');
      await page.fill('.pick input', text);
    };

    const first = await launch(ctx, root, { env: env(image) });
    expect(await help(first.app)).toEqual(expect.arrayContaining(['Ajouter Triskell au menu des applications', 'Retirer Triskell du menu des applications']));
    // Rien n'est écrit sans demande. Le dossier, lui, peut être créé par un autre programme.
    const icon = join(data, 'icons', 'triskell.png');
    expect([existsSync(entry), existsSync(icon)]).toEqual([false, false]);
    await palette(first.page, 'Ajouter Triskell');
    await first.page.click('.pick-item:has-text("Ajouter Triskell au menu des applications")');
    await first.page.waitForSelector('.toast:has-text("Triskell est dans le menu des applications")');
    expect(readFileSync(entry, 'utf8')).toContain(`Exec="${image}"\n`);
    expect(readFileSync(join(data, 'icons', 'triskell.png'))).toEqual(readFileSync(join(repo, 'build', 'icons', '256x256.png')));
    await first.app.evaluate(({ app }) => app.exit(0)).catch(() => {});

    renameSync(image, renamed);
    const second = await launch(ctx, root, { env: env(renamed) });
    await until(() => readFileSync(entry, 'utf8').includes(`Exec="${renamed}"\n`), 'entrée mise à jour');
    const remove = () => second.app.evaluate(({ Menu }) => Menu.getApplicationMenu()!.items.at(-1)!.submenu!.items.find((i) => i.label.startsWith('Retirer'))!.click());
    await remove();
    await second.page.waitForSelector('.toast:has-text("n’est plus dans le menu")');
    expect([existsSync(entry), existsSync(join(data, 'icons', 'triskell.png'))]).toEqual([false, false]);
    await remove();
    await second.page.waitForSelector('.toast:has-text("n’était pas dans le menu")');

    const plain = await launch(ctx, root);
    expect((await help(plain.app)).filter((l) => l.includes('menu des applications'))).toEqual([]);
    await palette(plain.page, 'menu des applications');
    await until(async () => (await plain.page.locator('.pick-item').count()) === 0, 'aucune commande');
    expect([...first.errors, ...second.errors, ...plain.errors]).toEqual([]);
  });

  test.skipIf(!!packaged || WINDOWS)('mise à jour : dépôt GitHub privé, avec la connexion de gh', async (ctx) => {
    const place = tempDir('triskell-maj-');
    const image = join(place, 'Triskell.AppImage');
    writeFileSync(image, 'ancienne');
    const fresh = '#!/bin/sh\n';
    const sum = createHash('sha512').update(fresh).digest('base64');
    const seen: string[] = [];
    let allowed = false;
    let port = 0;
    const server = createServer((req, res) => {
      const { authorization = '', host = '' } = req.headers;
      seen.push(`${host.split(':')[0]} ${req.url} ${authorization}`);
      // « localhost » joue le serveur de fichiers vers lequel GitHub redirige.
      if (host.startsWith('localhost')) return void res.end(req.url === '/yml' ? JSON.stringify({ version: '9.2.0', files: [{ url: 'T-9.2.0.AppImage', sha512: sum, size: fresh.length }], path: 'T-9.2.0.AppImage', sha512: sum, releaseNotes: 'Privé', releaseDate: '2027-01-05T10:00:00.000Z' }) : fresh);
      if (authorization !== 'token jeton-essai' || !allowed) return void res.writeHead(404).end();
      if (req.url === '/api/v3/repos/moi/prive/releases/latest') return void res.end(JSON.stringify({ name: 'v9.2.0', assets: [{ name: 'latest-linux.yml', url: `http://127.0.0.1:${port}/a/yml` }, { name: 'T-9.2.0.AppImage', url: `http://127.0.0.1:${port}/a/image` }] }));
      res.writeHead(302, { location: `http://localhost:${port}${req.url!.slice(2)}` }).end();
    });
    await new Promise<void>((done) => server.listen(0, done));
    port = (server.address() as { port: number }).port;
    ctx.onTestFinished(() => void server.close());
    const config = join(place, 'app-update.yml');
    writeFileSync(config, `provider: github\nowner: moi\nrepo: prive\nhost: 127.0.0.1:${port}\nprotocol: http\nupdaterCacheDirName: triskell-updater\n`);
    const bin = join(place, 'bin');
    mkdirSync(bin);
    writeFileSync(join(bin, 'gh'), `#!/bin/sh\n[ "$*" = 'auth token --hostname github.com' ] && [ -e '${place}/connecte' ] || exit 1\necho jeton-essai\n`, { mode: 0o755 });
    const env = { TRISKELL_UPDATE_CONFIG: config, APPIMAGE: image, APPDIR: join(repo, 'node_modules'), XDG_CACHE_HOME: join(place, 'cache'), PATH: `${bin}${delimiter}${process.env.PATH}` };
    const { page, home } = await launch(ctx, small({ 'a.txt': '' }), { env });
    const check = () => page.evaluate(() => (window as any).__triskell.runCommand('update.check'));
    // Au lancement, rien ne dérange ; à la demande, chaque obstacle est expliqué.
    await until(() => seen.length > 0, 'recherche au lancement');
    expect(await page.locator('.toast.error').count()).toBe(0);
    await check();
    await page.waitForSelector('.toast.error:has-text("gh auth login")');
    writeFileSync(join(place, 'connecte'), '');
    await check();
    await page.waitForSelector('.toast.error:has-text("n’a pas accès à moi/prive")');
    allowed = true;
    await check();
    await page.waitForSelector('.update-dialog:has-text("Privé")');
    await page.click('text="Télécharger"');
    await page.waitForSelector('text="Redémarrer et mettre à jour"');
    // Le jeton ne va qu'à GitHub, et n'est écrit nulle part.
    expect(seen.filter((s) => s.startsWith('localhost')).map((s) => s.trim()).sort()).toEqual(['localhost /image', 'localhost /yml']);
    expect(seen[0].trim()).toBe('127.0.0.1 /moi/prive/releases.atom');
    expect(sh(home, 'sh', '-c', `grep -rl jeton-essai '${home}' '${place}/cache' || true`)).toBe('');
  });

  test('mise à jour : depuis les sources, la demande est expliquée', async (ctx) => {
    const { page, errors } = await launch(ctx, small({ 'a.txt': '' }));
    await page.evaluate(() => (window as any).__triskell.runCommand('update.check'));
    await page.waitForSelector(`.toast.error:has-text("${packaged ? 'mise à jour' : 'depuis ses sources'}")`);
    expect(await page.locator('.status .update').innerText()).toBe('');
    expect(errors).toEqual([]);
  });

  test.skipIf(WINDOWS && !PYTEST_PATH)('plusieurs projets : langages, tests, tâches, terminal et débogage de chacun', async (ctx) => {
    const a = small({ 'a.py': 'x = 1\n', 'test_a.py': 'def test_dans_a():\n    assert True\n' });
    const b = small({
      'go.mod': 'module exemple.com/b\n\ngo 1.21\n',
      'b.go': 'package b\n\nfunc CalculB() int { return 1 }\n\nfunc appel() { absenteDeB() }\n',
      'seul.py': 'import os\nopen("cwd.txt", "w").write(os.getcwd())\nprint("bonjour de b")\n',
    });
    mkdirSync(join(b, 'essais'));
    writeFileSync(join(b, 'essais', 'b_test.go'), 'package essais\n\nimport "testing"\n\nfunc TestDansB(t *testing.T) {\n\tt.Log("ok")\n}\n');
    mkdirSync(join(b, '.triskell'));
    writeFileSync(join(b, '.triskell', 'settings.json'), JSON.stringify({ tabSize: 3, tasks: [{ name: 'tache-b', command: 'pwd > tache.txt' }], launch: [{ name: 'Lancer B', language: 'python', program: '${workspace}/seul.py' }] }));
    const nameB = b.split('/').pop()!;
    const home = tempDir('triskell-home-');
    writeFileSync(join(home, 'state.json'), JSON.stringify({ trusted: [a, b], recent: [], folders: { [a]: [b] } }));
    const { page, errors, shot } = await launch(ctx, a, { home, env: { PYTHONPATH: PYTEST_PATH } });
    const run = (id: string) => page.evaluate((c) => (window as any).__triskell.runCommand(c), id);
    const text = (path: string) => (existsSync(path) ? readFileSync(path, 'utf8').trim() : '');
    const go = has('gopls') ? 'gopls' : 'triskell-go';

    // Langages : ceux du projet affiché, lancés au premier fichier de ce langage.
    await openFile(page, 'a.py');
    await ready(page, 'basedpyright');
    await openFile(page, 'b.go');
    await ready(page, go);
    expect(await page.locator('.server:has-text("basedpyright")').count()).toBe(0);
    await until(async () => (await markers(page, 'b.go')).some((m) => m.includes('absenteDeB')), 'erreur Go', 20_000);
    expect(await page.evaluate(() => (window as any).__triskell.editors.editor.getModel().getOptions().tabSize)).toBe(3);
    await page.click('.status button[title="Problèmes"]');
    await page.waitForSelector(`.panel .row:has-text("absenteDeB"):has-text("${nameB}/b.go")`);
    const before = await value(page);
    await cursor(page, 5, 28);
    await page.keyboard.type('; Calc');
    await page.waitForSelector('.suggest-widget.visible .monaco-list-row:has-text("CalculB")');
    await page.keyboard.press('Escape');
    await page.evaluate((x) => (window as any).__triskell.editors.editor.getModel().setValue(x), before);
    await shot('plusieurs-projets');

    // Tests des deux projets, chacun lancé dans le sien.
    await page.click('.activity [title="Tests"]');
    await page.waitForSelector('.row.test:has-text("TestDansB")');
    await page.waitForSelector('.row.test:has-text("test_dans_a")');
    await page.click('.view:not([hidden]) > header [title="Lancer tous les tests"]');
    await until(async () => (await page.locator('.view:not([hidden]) .hint').first().innerText()).startsWith('2 réussi(s), 0 en échec'), 'tests des deux projets', 30_000);
    await shot('plusieurs-projets-tests');
    await openFile(page, 'b_test.go');
    await page.waitForSelector('.codelens-decoration a:has-text("Réussi")');

    // Tâche des réglages du second.
    await run('task.run');
    await page.fill('.pick input', 'tache-b');
    await page.waitForSelector(`.pick-item.active:has-text("tache-b"):has-text("${nameB}")`);
    await page.keyboard.press('Enter');
    await until(() => text(join(b, 'tache.txt')) === b, 'tâche dans son projet');
    // Terminal du projet affiché, puis exécution du fichier.
    await run('terminal.new');
    await page.waitForSelector('.term:not([hidden]) .xterm-helper-textarea');
    await page.waitForTimeout(500);
    await page.keyboard.type('pwd > terminal.txt');
    await page.keyboard.press('Enter');
    await until(() => text(join(b, 'terminal.txt')) === b, 'terminal dans son projet');
    await page.click('.tab.active');
    await cursor(page, 1);
    await openFile(page, 'seul.py');
    await run('run.file');
    await until(() => text(join(b, 'cwd.txt')) === b, 'exécution dans son projet');

    // Configuration de lancement du second projet, même depuis un fichier du premier.
    rmSync(join(b, 'cwd.txt'));
    await page.click('.tab:has-text("a.py")');
    await page.click('.activity [title="Débogage"]');
    await page.selectOption('select[aria-label="Configuration de lancement"]', { label: `${nameB} : Lancer B` });
    await run('debug.start');
    await until(() => text(join(b, 'cwd.txt')) === b, 'débogage dans son projet', 20_000);
    await page.waitForSelector('.console-text:has-text("bonjour de b")');

    // Retiré : ses serveurs, ses problèmes et ses tests partent avec lui.
    await page.click('.activity [title="Explorateur"]');
    await page.click(`.tree .row.root:has-text("${nameB}")`, { button: 'right' });
    await page.click('text="Retirer de l’espace de travail"');
    await page.waitForSelector('.tree .row.root', { state: 'detached' });
    await page.click('.status button[title="Problèmes"]');
    // La liste des problèmes se redessine un instant après.
    await page.waitForSelector('.panel .row:has-text("absenteDeB")', { state: 'detached' });
    expect(await page.locator('.toast.error').allInnerTexts()).toEqual([]);
    await page.click('.activity [title="Tests"]');
    await page.waitForSelector('.row.test:has-text("test_dans_a")');
    expect(await page.locator('.row.test:has-text("TestDansB")').count()).toBe(0);
    expect(errors).toEqual([]);
  });

  test('plusieurs dossiers et Git : une partie par dépôt, marge, blame et historique du bon dépôt', async (ctx) => {
    const repo = (branch: string, files: Record<string, string>) => {
      const root = small(files);
      for (const args of [['init', '-q', '-b', branch], ['config', 'user.email', 't@example.com'], ['config', 'user.name', `Auteur ${branch}`], ['config', 'commit.gpgsign', 'false'], ['add', '-A'], ['commit', '-qm', `départ ${branch}`]]) sh(root, 'git', ...args);
      return root;
    };
    const [a, b] = [repo('un', { 'a.txt': 'a1\na2\n' }), repo('deux', { 'b.txt': 'b1\nb2\n' })];
    const nameB = b.split('/').pop()!;
    const { app, page, errors, shot } = await launch(ctx, a);
    const add = async (path: string) => {
      await app.evaluate(({ dialog }, p) => {
        dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [p] })) as any;
      }, path);
      await page.evaluate(() => (window as any).__triskell.runCommand('folder.add'));
      await page.waitForSelector(`.tree .row.root:has-text("${path.split('/').pop()}")`);
    };
    const branch = page.locator('.status button:has(.codicon-git-branch)');
    await openFile(page, 'a.txt');
    await until(async () => (await branch.innerText()).trim() === 'un', 'branche seule');
    await page.click('.activity [title="Git"]');
    await page.waitForSelector('.git-history .row.commit:has-text("départ un")');
    // Un seul dossier : rien de plus à l'écran.
    expect(await page.locator('.repo-line:visible').count()).toBe(0);
    await page.click('.activity [title="Explorateur"]');
    await add(b);
    await openFile(page, 'b.txt');
    await until(async () => (await branch.innerText()).trim() === `${nameB} : deux`, 'branche du fichier affiché');
    // Auteur de la ligne, puis marque de la marge, dans le second dépôt.
    await page.waitForSelector('.blame-inline:has-text("Auteur deux")');
    await cursor(page, 1);
    await page.keyboard.type('neuf ');
    await page.waitForSelector('.git-mark.git-modified');
    await page.keyboard.press('Control+s');
    writeFileSync(join(a, 'a.txt'), 'a1 changé\na2\n');

    await page.click('.activity [title="Git"]');
    const part = (n: number) => page.locator('.repo').nth(n);
    await part(0).locator('.git-changes .row:has-text("a.txt")').waitFor();
    await part(1).locator('.git-changes .row:has-text("b.txt")').waitFor();
    expect(await part(0).locator('.git-changes .row').count()).toBe(1);
    expect((await part(1).locator('.repo-line').innerText()).replace(/\s+/g, ' ')).toContain('deux · 1 modif.');
    await shot('git-plusieurs');
    await part(1).locator('.git-changes .row').click();
    await page.waitForSelector('.diff-tools:has-text("Bloc 1 sur 1")');
    // Valider dans le second ne touche pas au premier.
    await part(0).locator('textarea').fill('message gardé');
    await part(1).locator('textarea').fill('commit deux');
    await part(1).locator('button:has-text("Tout valider")').click();
    await until(() => sh(b, 'git', 'log', '-1', '--format=%s').trim() === 'commit deux', 'commit');
    await part(1).locator('.git-changes .row').waitFor({ state: 'detached' });
    expect(sh(a, 'git', 'log', '-1', '--format=%s').trim()).toBe('départ un');
    expect(await part(0).locator('textarea').inputValue()).toBe('message gardé');
    expect(await part(0).locator('.git-changes .row').count()).toBe(1);

    // Historique d'un fichier ajouté, depuis l'explorateur ; puis repli de la partie.
    await page.click('.activity [title="Explorateur"]');
    await page.click('.tree .row:has-text("b.txt")', { button: 'right' });
    await page.click('.context-menu >> text=Historique Git');
    await part(1).locator('.git-history .row.commit:has-text("départ deux")').waitFor();
    await part(1).locator('.repo-line .group').click();
    expect(await part(1).locator('textarea').isVisible()).toBe(false);
    expect(await part(0).locator('textarea').isVisible()).toBe(true);

    // La commande agit sur le dépôt du fichier affiché, et le dit.
    await openFile(page, 'b.txt');
    await page.evaluate(() => (window as any).__triskell.runCommand('git.branch'));
    await page.fill(`.pick input[placeholder^="${nameB}"]`, 'Nouvelle');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.pick input[placeholder*="Nom de la nouvelle branche"]');
    await page.keyboard.type('trois');
    await page.keyboard.press('Enter');
    await until(() => sh(b, 'git', 'branch', '--show-current').trim() === 'trois', 'branche créée');
    expect(sh(a, 'git', 'branch', '--show-current').trim()).toBe('un');
    await until(async () => (await branch.innerText()).trim() === `${nameB} : trois`, 'barre d’état');
    expect(errors).toEqual([]);
  });

  test('plusieurs dossiers d’un même dépôt Git : une seule partie', async (ctx) => {
    const top = tempDir('triskell-mono-');
    for (const d of ['api', 'web']) {
      mkdirSync(join(top, d));
      writeFileSync(join(top, d, `${d}.txt`), 'x\n');
    }
    sh(top, 'git', 'init', '-q', '-b', 'mono');
    const home = tempDir('triskell-home-');
    const [api, web] = [join(top, 'api'), join(top, 'web')];
    writeFileSync(join(home, 'state.json'), JSON.stringify({ trusted: [api, web], recent: [], folders: { [api]: [web] } }));
    const { page, errors } = await launch(ctx, api, { home });
    await page.waitForSelector('.tree .row.root:has-text("web")');
    await page.click('.activity [title="Git"]');
    await page.waitForSelector('.repo-line:visible:has-text("api, web")');
    await until(async () => (await page.locator('.repo-line:visible').count()) === 1, 'une seule partie');
    await until(async () => (await page.locator('.git-changes .row:visible').count()) === 2, 'fichiers des deux dossiers');
    expect(errors).toEqual([]);
  });

  test('nouveau fichier : onglet immédiat, double-clic, texte gardé, nom demandé à l’enregistrement', async (ctx) => {
    const root = project();
    const first = await launch(ctx, root);
    const { home } = first;
    let { page } = first;
    const tabs = () => page.locator('.tab').allInnerTexts().then((all) => all.map((t) => t.trim()));
    const dirty = () => page.locator('.tab.dirty').allInnerTexts().then((all) => all.map((t) => t.trim()));
    await openFile(page, 'main.go');
    const bar = (await page.locator('.tabs').boundingBox())!;
    const inEmpty = () => page.mouse.dblclick(bar.x + bar.width - 20, bar.y + 15);
    await inEmpty();
    await page.waitForSelector('.tab.active:has-text("Nouveau fichier")');
    expect(await page.locator('.overlay').count()).toBe(0);
    // Vide : fermé sans question.
    await page.keyboard.press('Control+w');
    expect(await tabs()).toEqual(['main.go']);
    // Un double-clic sur un onglet n'en ouvre pas.
    await page.dblclick('.tab:has-text("main.go") span');
    expect(await tabs()).toEqual(['main.go']);
    await page.keyboard.press('Control+n');
    await page.keyboard.type('def neuf():\nreturn 1');
    expect(await dirty()).toEqual(['Nouveau fichier']);
    await inEmpty();
    await page.keyboard.type('second');
    expect(await tabs()).toEqual(['main.go', 'Nouveau fichier', 'Nouveau fichier 2']);
    await first.shot('nouveau-fichier');
    // Lancer une tâche ou un test n'interrompt pas par une question.
    await page.evaluate(() => (window as any).__triskell.editors.saveAll(true));
    expect(await page.locator('.overlay').count()).toBe(0);
    expect(first.errors).toEqual([]);

    const saved = () => readdirSync(join(home, 'sessions')).some((f) => f.endsWith('.json') && readFileSync(join(home, 'sessions', f), 'utf8').includes('"second"'));
    await until(() => existsSync(join(home, 'sessions')) && saved(), 'texte gardé');
    await crash(first.app);
    const again = await launch(ctx, root, { home });
    page = again.page;
    await page.waitForSelector('.tab.active:has-text("Nouveau fichier 2")');
    expect(await tabs()).toEqual(['main.go', 'Nouveau fichier', 'Nouveau fichier 2']);
    expect(await dirty()).toEqual(['Nouveau fichier', 'Nouveau fichier 2']);
    expect(await value(page)).toBe('second');

    await page.click('.tab:has-text("Nouveau fichier") >> nth=0');
    const text = await value(page);
    expect(text).toContain('def neuf():');
    const name = async (value: string) => {
      await page.waitForSelector('.pick input');
      await page.fill('.pick input', value);
      await page.keyboard.press('Enter');
    };
    await page.keyboard.press('Control+s');
    await page.waitForSelector('.pick input');
    await page.keyboard.press('Escape');
    expect(await dirty()).toContain('Nouveau fichier');
    // Un nom déjà pris est refusé, puis redemandé.
    await page.keyboard.press('Control+s');
    await name('app.py');
    await page.waitForSelector('.toast.error:has-text("existe déjà")');
    expect(readFileSync(join(root, 'app.py'), 'utf8')).toBe(FILES['app.py']);
    await name('neuf/dedans/essai.py');
    await page.waitForSelector('.tab.active:has-text("essai.py")');
    await until(async () => (await dirty()).join() === 'Nouveau fichier 2', 'enregistré');
    expect(await tabs()).toEqual(['main.go', 'essai.py', 'Nouveau fichier 2']);
    expect(readFileSync(join(root, 'neuf/dedans/essai.py'), 'utf8').trim()).toBe(text.trim());
    await page.waitForSelector('.tree .row:has-text("essai.py")');
    expect(await page.evaluate(() => (window as any).__triskell.editors.editor.getModel().getLanguageId())).toBe('python');

    // Fermer en enregistrant : la première réponse est « Enregistrer ».
    await page.click('.tab:has-text("Nouveau fichier 2")');
    await page.keyboard.press('Control+w');
    await page.waitForSelector('.pick input');
    expect(await page.inputValue('.pick input')).toBe('');
    await name('second.txt');
    await until(async () => (await tabs()).join() === 'main.go,essai.py', 'fermé après enregistrement');
    expect(readFileSync(join(root, 'second.txt'), 'utf8')).toBe('second');

    // Depuis l'explorateur, le dossier cliqué est proposé.
    await page.click('.tree .row:has-text("lib")', { button: 'right' });
    await page.click('text="Nouveau fichier"');
    await page.keyboard.type('x');
    await page.keyboard.press('Control+s');
    await page.waitForSelector('.pick input');
    expect(await page.inputValue('.pick input')).toBe('lib/');
    await page.keyboard.type('n.txt');
    await page.keyboard.press('Enter');
    await until(() => existsSync(join(root, 'lib/n.txt')) && readFileSync(join(root, 'lib/n.txt'), 'utf8') === 'x', 'dans lib');
    expect(again.errors).toEqual([]);
  });

  test('à propos : logo, version et licence, même sans dossier ouvert', async (ctx) => {
    const { app, page, errors, shot } = await launch(ctx, project(), { folder: false, wait: false });
    await page.waitForFunction(() => (window as any).__triskell);
    const { version, license } = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8'));
    const open = () => app.evaluate(({ Menu }) => {
      const help = Menu.getApplicationMenu()!.items.find((i) => i.label === 'Aide')!;
      help.submenu!.items.find((i) => i.label === 'À propos de Triskell')!.click();
    });
    const dialog = page.locator('.about-dialog');
    await open();
    await dialog.waitFor();
    expect(await dialog.locator('dd').allInnerTexts()).toEqual([version, license ?? 'aucune licence définie']);
    await ctx.expect.poll(() => dialog.locator('img').evaluate((i) => (i as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    await shot('a-propos');
    // Une seule fenêtre à la fois.
    await open();
    await page.waitForTimeout(200);
    expect(await dialog.count()).toBe(1);
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    await open();
    await dialog.locator('button:has-text("Fermer")').click();
    await dialog.waitFor({ state: 'detached' });
    expect(errors).toEqual([]);
  });

  test('fichier en Latin-1 : enregistrement, caractère absent, conversion, remplacement, renommage, session', async (ctx) => {
    const root = project();
    const path = join(root, 'main.pl');
    const lib = join(root, 'lib', 'Calc.pm');
    const latin = (text: string) => Buffer.from(text, 'latin1');
    writeFileSync(path, latin(readFileSync(path, 'utf8').replace('"perl"', '"été"')));
    writeFileSync(lib, latin(readFileSync(lib, 'utf8')));
    const first = await launch(ctx, root);
    let { page } = first;
    const encoding = () => page.locator('.status button[title^="Encodage du fichier"]').textContent();
    const answer = (response: number) => first.app.evaluate(({ dialog }, r) => {
      dialog.showMessageBox = (async (...a: any[]) => ((globalThis as any).question = a.at(-1).message, { response: r, checkboxChecked: false })) as any;
    }, response);
    const type = async (line: number, column: number, text: string) => {
      await cursor(page, line, column);
      await page.keyboard.insertText(text);
      await page.keyboard.press('Control+s');
    };
    await openFile(page, 'app.py');
    expect(await encoding()).toBe('');
    await openFile(page, 'main.pl');
    expect(await encoding()).toBe('Windows-1252');
    expect(await value(page)).toContain('"été"');
    await type(7, 17, ' à 5 €');
    await until(() => readFileSync(path).includes(Buffer.concat([latin('"été à 5 '), Buffer.from([0x80])])), 'enregistré en Windows-1252');
    await first.shot('encodage');

    // Un caractère que l'encodage n'a pas : rien n'est écrit sans accord.
    const before = readFileSync(path);
    await answer(1);
    await type(7, 17, '→');
    await until(() => first.app.evaluate(() => (globalThis as any).question?.includes('→')), 'question');
    expect(readFileSync(path).equals(before)).toBe(true);
    expect([await encoding(), await page.locator('.tab.active.dirty').count()]).toEqual(['Windows-1252', 1]);
    await answer(0);
    await page.keyboard.press('Control+s');
    await until(() => readFileSync(path, 'utf8').includes('"été→ à 5 €"'), 'enregistré en UTF-8');
    await until(async () => (await encoding()) === '', 'encodage oublié');

    // Retour à Windows-1252 : refusé tant que ce caractère est là.
    const choose = async (label: string) => {
      void page.evaluate(() => void (window as any).__triskell.runCommand('editor.encoding'));
      await page.waitForSelector('.pick-item.active:has-text("UTF-8")');
      await page.fill('.pick input', label);
      await page.keyboard.press('Enter');
    };
    await choose('Windows');
    await page.waitForSelector('.toast.error:has-text("ligne 7")');
    await cursor(page, 7, 18);
    await page.keyboard.press('Backspace');
    await choose('Windows');
    await until(() => readFileSync(path).equals(before), 'de nouveau en Windows-1252');
    await until(async () => (await encoding()) === 'Windows-1252', 'encodage affiché');

    // Renommage dans un fichier fermé, lui aussi en Latin-1.
    await ready(page, 'triskell-perl');
    await cursor(page, 9, 20);
    await page.keyboard.press('F2');
    await page.fill('.rename-box input', 'plus');
    await page.keyboard.press('Enter');
    await until(async () => (await value(page)).includes('Calc::plus($i, 10)'), 'renommage');
    await page.keyboard.press('Control+Shift+S');
    await until(() => readFileSync(lib).includes('sub plus {'), 'module enregistré');
    expect(readFileSync(lib).includes(latin('deep => "é"'))).toBe(true);

    // Remplacement sur le disque : le fichier n'a rien en cours.
    await page.keyboard.press('Control+Shift+h');
    await page.waitForSelector('input[type=search]:focus');
    await page.keyboard.type('à 5');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.search-hit');
    await page.fill('[aria-label="Remplacer par"]', 'à 6 œufs, 5');
    await page.locator('.search-hit').first().hover();
    await page.locator('.search-hit').first().locator('[title="Remplacer"]').click();
    await until(() => readFileSync(path).includes(Buffer.concat([latin('à 6 '), Buffer.from([0x9c]), latin('ufs, 5 '), Buffer.from([0x80])])), 'remplacé en Windows-1252');

    // Texte non enregistré : il revient avec son encodage.
    await openFile(page, 'main.pl');
    await cursor(page, 7, 17);
    await page.keyboard.insertText('ç');
    await page.waitForTimeout(1500);
    await first.app.close();
    const second = await launch(ctx, root, { home: first.home });
    page = second.page;
    await until(async () => (await value(page)).includes('étéç'), 'texte retrouvé');
    expect(await encoding()).toBe('Windows-1252');
    await page.keyboard.press('Control+s');
    await until(() => readFileSync(path).includes(latin('"étéç')), 'enregistré après reprise');
    expect([...first.errors, ...second.errors]).toEqual([]);
  });

  test('serveurs de langage : ceux du projet au lancement, les autres à la demande, redémarrés un par un', async (ctx) => {
    const root = small({ 'a.py': 'x: int = "texte"\n', 'notes.txt': 'rien\n' });
    const { page, errors } = await launch(ctx, root);
    const go = has('gopls') ? 'gopls' : 'triskell-go';
    const servers = () => page.locator('.status .server').allInnerTexts();
    const proc = (id: string) => page.evaluate((x) => (window as any).__triskell.lsp.clients.filter((c: any) => c.server.id === x).map((c: any) => c.procId).join(), id);
    const choose = async (text: string) => {
      await page.waitForSelector('.pick-item');
      await page.fill('.pick input', text);
      await page.waitForSelector(`.pick-item.active:has-text("${text}")`);
      await page.keyboard.press('Enter');
    };
    // Aucun fichier ouvert : Python est là, ni Go ni Perl.
    await ready(page, 'basedpyright');
    expect((await servers()).filter((s) => /go|perl/.test(s))).toEqual([]);

    // Un clic sur un serveur propose de le relancer, seul.
    await openFile(page, 'a.py');
    await until(async () => (await markers(page, 'a.py')).length, 'erreur de type');
    const old = await proc('basedpyright');
    await page.click('.status .server:has-text("basedpyright")');
    await page.waitForSelector('.pick-item.active:has-text("Redémarrer basedpyright")');
    await page.keyboard.press('Enter');
    await until(async () => { const now = await proc('basedpyright'); return now && now !== old; }, 'nouveau processus');
    await ready(page, 'basedpyright');
    await until(async () => (await markers(page, 'a.py')).length, 'erreur de type retrouvée');

    // Démarré à la main, sans fichier Go ; il revient quand tout est relancé.
    await page.evaluate(() => void (window as any).__triskell.runCommand('lsp.pick'));
    await choose(`Démarrer ${go}`);
    await ready(page, go);
    const python = await proc('basedpyright');
    await page.evaluate(() => void (window as any).__triskell.runCommand('lsp.pick'));
    await choose('Tout redémarrer');
    await until(async () => { const now = await proc('basedpyright'); return now && now !== python; }, 'tout relancé');
    await ready(page, go);

    // Un premier fichier Perl lance le sien.
    writeFileSync(join(root, 'b.pl'), 'print 1;\n');
    await openFile(page, 'b.pl');
    await ready(page, 'triskell-perl');
    expect(errors).toEqual([]);
  });

  test('.editorconfig : indentation, fins de ligne, changement pendant que les fichiers sont ouverts', async (ctx) => {
    const root = project();
    const read = (name: string) => readFileSync(join(root, name), 'utf8');
    const config = (text: string) => writeFileSync(join(root, '.editorconfig'), `root = true\n${text}`);
    config('[*]\nindent_style = space\nindent_size = 3\nend_of_line = crlf\n[*.pm]\nindent_style = tab\nindent_size = tab\ntab_width = 6\nend_of_line = lf\n');
    writeFileSync(join(root, 'lib', 'Windows.pm'), 'package Windows;\r\n1;\r\n');
    const { page, errors } = await launch(ctx, root);
    const options = () => page.evaluate(() => {
      const { insertSpaces, indentSize, tabSize } = (window as any).__triskell.editors.editor.getModel().getOptions();
      return [insertSpaces, indentSize, tabSize];
    });
    // Le texte est indenté de 4 espaces : le fichier du projet l'emporte.
    await openFile(page, 'main.pl');
    expect(await options()).toEqual([true, 3, 3]);
    await cursor(page, 6);
    await page.keyboard.press('Tab');
    await page.keyboard.type('# ici');
    // Ouvrir ne change rien ; enregistrer convertit tout le fichier.
    expect(read('main.pl')).not.toContain('\r');
    await page.keyboard.press('Control+s');
    await until(() => read('main.pl').includes('\r\n   # ici\r\n'), 'enregistré avec les fins de ligne demandées');
    expect(read('main.pl').replaceAll('\r\n', '')).not.toMatch(/[\r\n]/);
    // Le fichier est écrit un instant avant que l'onglet l'apprenne.
    await page.waitForSelector('.tab.dirty', { state: 'detached' });

    await openFile(page, 'Windows.pm');
    expect(await options()).toEqual([false, 6, 6]);
    await cursor(page, 2);
    await page.keyboard.press('Tab');
    await page.keyboard.press('Control+s');
    await until(() => read('lib/Windows.pm') === 'package Windows;\n\t1;\n', 'tabulation et fins de ligne Unix');

    // Go garde ses tabulations ; seule leur largeur suit.
    await openFile(page, 'main.go');
    expect(await options()).toEqual([false, 3, 3]);

    // Le projet change d'avis : les fichiers ouverts suivent, puis reviennent à ce que dit leur texte.
    config('[*.pl]\nindent_size = 2\n');
    await openFile(page, 'main.pl');
    await until(async () => (await options()).join() === 'true,2,2', 'nouvelle largeur');
    rmSync(join(root, '.editorconfig'));
    await until(async () => (await options()).join() === 'true,4,4', 'retour à la détection');
    expect(errors).toEqual([]);
  });

  test('langage du fichier : choisi à la main, serveurs, lancement, session, nouveau fichier', async (ctx) => {
    const root = project();
    writeFileSync(join(root, 'outil'), 'import os\nprint("sortie-outil")\n');
    const first = await launch(ctx, root);
    let { page } = first;
    const language = () => page.locator('.status button[title^="Langage du fichier"]').innerText().then((t) => t.trim());
    const model = () => page.evaluate(() => (window as any).__triskell.editors.editor.getModel().getLanguageId());
    const problems = () => page.evaluate(() => (window as any).__triskell.monaco.editor.getModelMarkers({}).filter((m: any) => m.resource.path.endsWith('/outil') || m.resource.path.endsWith('/app.py')).map((m: any) => m.owner));
    const choose = async (label: string) => {
      await page.click('.status button[title^="Langage du fichier"]');
      await page.fill('.pick input', label);
      await page.waitForSelector(`.pick-item.active:has-text("${label}")`);
      await page.keyboard.press('Enter');
    };
    await openFile(page, 'outil');
    expect(await language()).toBe('Texte brut');
    await page.click('.status button[title^="Langage du fichier"]');
    await page.waitForSelector('.pick-item.active:has-text("Détection automatique")');
    expect((await page.locator('.pick-item span').allInnerTexts()).slice(0, 5)).toEqual(['Détection automatique', 'Go', 'Python', 'Perl', 'Texte brut']);
    await first.shot('langage');
    await page.keyboard.press('Escape');

    // Python : les serveurs s'en occupent, et le fichier se lance.
    await choose('Python');
    expect(await language()).toBe('Python');
    await until(async () => (await problems()).length > 0, 'problèmes de Python');
    await cursor(page, 2);
    await page.keyboard.press('F9');
    await page.waitForSelector('.bp');
    await page.keyboard.press('F9');
    await page.keyboard.press('Control+F5');
    await until(() => page.evaluate(() => [...document.querySelectorAll('.term .xterm-rows > div')].some((d) => d.textContent!.trim() === 'sortie-outil')), 'fichier lancé', 30_000); // PowerShell est parfois long à démarrer

    // Un autre langage : plus aucun problème de Python, même pour un « .py ».
    // Le clavier est dans le terminal, où Ctrl+P appartient au shell.
    await page.click('.tab:has-text("outil")');
    await page.evaluate(() => (window as any).__triskell.editors.editor.focus());
    await choose('Ruby');
    await until(async () => (await problems()).length === 0, 'plus de problèmes');
    await openFile(page, 'app.py');
    await until(async () => (await problems()).length > 0, 'problèmes de app.py');
    await choose('Texte brut');
    await until(async () => (await problems()).length === 0, 'plus de problèmes de app.py');
    await page.waitForTimeout(1500);
    expect(await problems()).toEqual([]);
    await choose('Détection automatique');
    expect(await language()).toBe('Python');
    await until(async () => (await problems()).length > 0, 'problèmes revenus');

    // Nouveau fichier : le choix suit l'enregistrement, sauf si le nom dit autre chose.
    const save = async (name: string) => {
      await page.keyboard.press('Control+s');
      await page.waitForSelector('.pick input');
      await page.fill('.pick input', name);
      await page.keyboard.press('Enter');
      await page.waitForSelector(`.tab.active:has-text("${name}")`);
    };
    for (const [name, expected] of [['script', 'perl'], ['page.html', 'html']]) {
      await page.keyboard.press('Control+n');
      expect(await model()).toBe('plaintext');
      await choose('Perl');
      await page.evaluate(() => (window as any).__triskell.editors.editor.focus());
      await page.keyboard.type('1;');
      await save(name);
      expect(await model()).toBe(expected);
    }

    // Retrouvé au lancement suivant, y compris pour un fichier fermé entre-temps.
    await page.click('.tab:has-text("outil") .codicon-close');
    const sessions = () => readdirSync(join(first.home, 'sessions')).filter((f) => f.endsWith('.json')).map((f) => readFileSync(join(first.home, 'sessions', f), 'utf8')).join();
    await until(() => /"languages":\{[^}]*outil":"ruby"[^}]*script":"perl"/.test(sessions()) && !sessions().includes('"path":"' + join(root, 'outil')), 'session');
    await first.app.evaluate(({ app }) => app.exit(0)).catch(() => {});
    const again = await launch(ctx, root, { home: first.home });
    page = again.page;
    await page.waitForSelector('.tab:has-text("script")');
    await openFile(page, 'script');
    expect(await language()).toBe('Perl');
    await openFile(page, 'outil');
    expect(await language()).toBe('Ruby');
    expect([...first.errors, ...again.errors]).toEqual([]);
  });

  test('onglets : fermer tous, les autres, à gauche, à droite, avec une seule question', async (ctx) => {
    const root = project();
    const { app, page, errors, shot } = await launch(ctx, root);
    const names = () => page.locator('.tab').allInnerTexts().then((all) => all.map((t) => t.trim()).join());
    const open = async () => {
      for (const f of ['main.go', 'app.py', 'main.pl', 'lib/Calc.pm']) await openFile(page, f);
      expect(await names()).toBe('main.go,app.py,main.pl,Calc.pm');
    };
    const menu = async (tab: string) => {
      await page.click(`.tab:has-text("${tab}")`, { button: 'right' });
      return (await page.locator('.context-menu button').allInnerTexts()).filter((t) => t.startsWith('Fermer'));
    };
    const close = async (tab: string, label: string) => {
      await menu(tab);
      await page.click(`.context-menu button:text-is("${label}")`);
    };
    const answer = (response: number) => app.evaluate(({ dialog }, r) => {
      (globalThis as any).questions = [];
      dialog.showMessageBox = (async (...a: any[]) => ((globalThis as any).questions.push(a.at(-1).message), { response: r, checkboxChecked: false })) as any;
    }, response);
    const questions = () => app.evaluate(() => (globalThis as any).questions as string[]);
    const [ALL, OTHERS, LEFT, RIGHT] = ['Fermer tous les onglets', 'Fermer tous les onglets sauf celui-ci', 'Fermer tous les onglets à gauche', 'Fermer tous les onglets à droite'];

    await open();
    expect(await menu('main.pl')).toEqual(['Fermer', ALL, OTHERS, LEFT, RIGHT]);
    await shot('fermer-onglets');
    await page.keyboard.press('Escape');
    // Rien à gauche du premier, ni à droite du dernier.
    expect(await menu('main.go')).toEqual(['Fermer', ALL, OTHERS, RIGHT]);
    await page.keyboard.press('Escape');
    expect(await menu('Calc.pm')).toEqual(['Fermer', ALL, OTHERS, LEFT]);
    await page.keyboard.press('Escape');

    // L'onglet affiché se ferme : celui du clic prend sa place.
    await close('app.py', RIGHT);
    await ctx.expect.poll(names, { timeout: patience(10_000) }).toBe('main.go,app.py');
    await page.waitForSelector('.tab.active:has-text("app.py")');
    await open();
    await close('main.pl', LEFT);
    await ctx.expect.poll(names, { timeout: patience(10_000) }).toBe('main.pl,Calc.pm');
    await page.waitForSelector('.tab.active:has-text("Calc.pm")');
    await close('main.pl', OTHERS);
    await ctx.expect.poll(names, { timeout: patience(10_000) }).toBe('main.pl');
    await page.waitForSelector('.tab.active:has-text("main.pl")');
    expect(await menu('main.pl')).toEqual(['Fermer']);
    await page.keyboard.press('Escape');

    // Deux fichiers modifiés : une question, et Annuler garde tout.
    for (const f of ['main.go', 'app.py']) {
      await openFile(page, f);
      await page.evaluate(() => (window as any).__triskell.editors.editor.focus());
      await page.keyboard.press('Control+Home');
      await page.keyboard.type('X');
    }
    await ctx.expect.poll(() => page.locator('.tab.dirty').count(), { timeout: patience(10_000) }).toBe(2);
    await answer(2);
    await close('main.pl', ALL);
    await ctx.expect.poll(questions, { timeout: patience(10_000) }).toEqual(['Enregistrer 2 fichiers ?']);
    expect(await names()).toBe('main.pl,main.go,app.py');
    // Un seul concerné : la question le nomme. Sans enregistrer, le disque ne change pas.
    await answer(1);
    await close('main.go', RIGHT);
    await ctx.expect.poll(names, { timeout: patience(10_000) }).toBe('main.pl,main.go');
    expect(await questions()).toEqual(['Enregistrer « app.py » ?']);
    expect(readFileSync(join(root, 'app.py'), 'utf8')).toBe(FILES['app.py']);

    // Tout enregistrer, nouveau fichier compris ; renoncer à le nommer ne ferme rien.
    await page.keyboard.press('Control+n');
    await page.keyboard.type('neuf');
    await answer(0);
    await close('main.pl', ALL);
    await page.waitForSelector('.pick input');
    await page.keyboard.press('Escape');
    await page.waitForSelector('.pick input', { state: 'detached' });
    expect(await names()).toBe('main.pl,main.go,Nouveau fichier');
    await close('main.pl', ALL);
    await page.waitForSelector('.pick input');
    await page.fill('.pick input', 'neuf.txt');
    await page.keyboard.press('Enter');
    await ctx.expect.poll(names, { timeout: patience(10_000) }).toBe('');
    expect(readFileSync(join(root, 'neuf.txt'), 'utf8')).toBe('neuf');
    expect(readFileSync(join(root, 'main.go'), 'utf8')).toMatch(/^X/);

    // Éditeur partagé : l'autre côté n'est pas touché, et un fichier encore visible en face ne demande rien.
    await openFile(page, 'main.pl');
    await openFile(page, 'app.py');
    await page.keyboard.press('Control+\\');
    await page.waitForSelector('.editor-group >> nth=1');
    await page.keyboard.type('Y');
    await ctx.expect.poll(() => page.locator('.tab.dirty').count(), { timeout: patience(10_000) }).toBe(2);
    await answer(2);
    await page.locator('.editor-group').first().locator('.tab:has-text("main.pl")').click({ button: 'right' });
    await page.click(`.context-menu button:text-is("${ALL}")`);
    await ctx.expect.poll(names, { timeout: patience(10_000) }).toBe('app.py');
    expect(await questions()).toEqual([]);
    expect(await page.locator('.tab.dirty').count()).toBe(1);
    expect(errors).toEqual([]);
  });

  test('éditeur partagé : même fichier des deux côtés, déplacements, fermeture, session', async (ctx) => {
    const root = project();
    const first = await launch(ctx, root);
    let { page } = first;
    const side = (i: number) => page.locator('.editor-group').nth(i);
    const tabs = async () => {
      const out: string[] = [];
      for (const g of await page.locator('.editor-group').all()) out.push((await g.locator('.tab').allInnerTexts()).map((t) => t.trim()).join(','));
      return out;
    };
    const text = (i: number) => page.evaluate((n) => (window as any).__triskell.editors.groups[n].editor.getValue() as string, i);
    const focused = () => page.evaluate(() => { const e = (window as any).__triskell.editors; return e.groups.indexOf(e.focused) as number; });
    await openFile(page, 'main.go');
    await ready(page, has('gopls') ? 'gopls' : 'triskell-go');
    await cursor(page, 7);
    await page.keyboard.press('F9');
    await page.keyboard.press('Control+\\');
    await until(async () => (await tabs()).length === 2, 'partage');
    expect([await tabs(), await focused()]).toEqual([['main.go', 'main.go'], 1]);
    // Frappe à droite : texte, état et points d'arrêt suivent à gauche.
    await cursor(page, 1);
    await page.keyboard.type('// partagé\n');
    expect(await text(0)).toBe(await text(1));
    expect(await text(0)).toMatch(/^\/\/ partagé\n/);
    expect(await page.locator('.tab.dirty').count()).toBe(2);
    expect(await page.evaluate(() => [...(window as any).__triskell.editors.breakpoints.values()].flat().map((b: any) => b.line))).toEqual([8]);
    // Sans le repère pâle, présent si la souris survole la marge.
    for (const i of [0, 1]) await side(i).locator('.bp:not(.bp-hint)').waitFor();

    // Le côté utilisé reçoit les fichiers ; l'autre ne bouge pas.
    await openFile(page, 'main_test.go');
    expect(await tabs()).toEqual(['main.go', 'main.go,main_test.go']);
    await first.shot('partage');
    // Fermer un des deux onglets d'un fichier modifié ne demande rien et garde le texte.
    await first.app.evaluate(({ dialog }) => { dialog.showMessageBox = (() => { throw new Error('question inattendue'); }) as any; });
    await side(1).locator('.tab:has-text("main.go") [title="Fermer"]').first().click();
    await until(async () => (await tabs()).join('|') === 'main.go|main_test.go', 'onglet de droite fermé');
    expect(await text(0)).toMatch(/^\/\/ partagé\n/);
    // Définition depuis le côté droit : elle s'ouvre à droite, dans le même document.
    await cursor(page, 6, 6);
    await page.keyboard.press('F12');
    await until(async () => (await tabs()).join('|') === 'main.go|main_test.go,main.go', 'définition à droite');
    expect(await page.evaluate(() => (window as any).__triskell.editors.editor.getPosition().lineNumber)).toBe(6);
    await page.keyboard.press('Control+1');
    expect(await focused()).toBe(0);
    await page.keyboard.press('Control+2');
    expect(await focused()).toBe(1);

    // Glisser : d'un côté à l'autre, puis réordonner.
    await side(1).locator('.tab:has-text("main_test.go")').dragTo(side(0).locator('.tab').first(), { targetPosition: { x: 5, y: 10 } });
    await until(async () => (await tabs()).join('|') === 'main_test.go,main.go|main.go', 'onglet déplacé');
    await side(0).locator('.tab:has-text("main_test.go")').dragTo(side(0).locator('.tab-row > .icon-button'));
    await until(async () => (await tabs()).join('|') === 'main.go,main_test.go|main.go', 'onglets réordonnés');
    // Le dernier onglet parti, le côté se referme ; la moitié droite de l'éditeur le rouvre.
    await side(1).locator('.tab').dragTo(side(0).locator('.editor-host:not([hidden])'));
    await until(async () => (await tabs()).join('|') === 'main.go,main_test.go', 'côté refermé');
    const box = (await side(0).locator('.editor-host:not([hidden])').boundingBox())!;
    await side(0).locator('.tab:has-text("main_test.go")').dragTo(side(0).locator('.editor-host:not([hidden])'), { targetPosition: { x: box.width * 0.8, y: box.height / 2 } });
    await until(async () => (await tabs()).join('|') === 'main.go|main_test.go', 'partage par glisser');
    expect(await text(0)).toMatch(/^\/\/ partagé\n/);
    expect(await text(1)).toBe(FILES['main_test.go']);
    await page.keyboard.press('Control+1');
    await page.click('.tree .row:has-text("app.py")', { button: 'right' });
    await page.click('.context-menu >> text=Ouvrir de l’autre côté');
    await until(async () => (await tabs()).join('|') === 'main.go|main_test.go,app.py', 'ouvert depuis l’explorateur');

    // La largeur se règle, et tout revient après un arrêt brutal.
    const handle = (await page.locator('.editor-area > .handle').boundingBox())!;
    await page.mouse.move(handle.x, handle.y + 60);
    await page.mouse.down();
    await page.mouse.move(handle.x - 60, handle.y + 60, { steps: 3 });
    await page.mouse.up();
    const width = (await side(0).boundingBox())!.width;
    expect(Math.abs(width - (handle.x - 60 - (await side(0).boundingBox())!.x))).toBeLessThan(3);
    await page.waitForTimeout(1200);
    expect(first.errors).toEqual([]);
    await crash(first.app);
    const second = await launch(ctx, root, { home: first.home });
    page = second.page;
    await until(async () => (await tabs()).join('|') === 'main.go|main_test.go,app.py', 'deux côtés rétablis');
    await page.waitForSelector('.tab.dirty');
    expect([await focused(), await page.locator('.tab.dirty').count(), await text(1)]).toEqual([1, 1, FILES['app.py']]);
    expect(await text(0)).toMatch(/^\/\/ partagé\n/);
    expect(Math.abs((await side(0).boundingBox())!.width - width)).toBeLessThan(3);

    // Un fichier renommé garde sa place des deux côtés.
    await page.keyboard.press('Control+1');
    await page.keyboard.press('Control+\\');
    await until(async () => (await tabs()).join('|') === 'main.go|main_test.go,app.py,main.go', 'même fichier à droite');
    await page.evaluate(([a, b]) => (window as any).triskell.call('renameEntry', [a, b]).then(() => (window as any).__triskell.editors.renamed(a, b)), [join(root, 'main.go'), join(root, 'autre.go')]);
    await until(async () => (await tabs()).join('|') === 'autre.go|main_test.go,app.py,autre.go', 'renommé des deux côtés');
    expect(await text(1)).toMatch(/^\/\/ partagé\n/);
    expect(second.errors).toEqual([]);
  });

  test('aperçu Markdown : rendu, frappe, images, liens, thème, côtés et session', async (ctx) => {
    // Avec « / » même sous Windows : le dossier est ainsi reconnu comme approuvé.
    const root = slash(project());
    mkdirSync(join(root, 'docs'));
    const svg = (color: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><rect width="40" height="20" fill="${color}"/></svg>`;
    writeFileSync(join(root, 'docs', 'logo.svg'), svg('red'));
    writeFileSync(join(root, 'docs', 'suite.md'), `# Suite\n\n${'Ligne\n\n'.repeat(80)}## Détail\n\n[retour](../LISEZMOI.md)\n`);
    const text = [
      '<p align="center"><img src="docs/logo.svg" alt="Logo" width="80"></p>', '', '# Titre *un*', '', '- [x] fait', '- [ ] à faire', '  - sous-liste', '',
      '| Nom | Prix |', '|---|--:|', '| a | 1 |', '', '> citation **forte**', '', '```go', 'func main() {', '\tprintln("a  b")', '}', '```', '', '~~barré~~ et `code`', '',
      '![absente](absente.png) ![web](https://exemple.invalid/badge.svg)', '',
      '[site](https://exemple.invalid/page) [ancre](#titre-un) [suite](docs/suite.md#détail) [code](main.go) [dehors](../../x.md) [dossier](docs)', '',
    ].join('\n');
    writeFileSync(join(root, 'LISEZMOI.md'), text);
    const { app, page, errors, shot, home } = await launch(ctx, root);
    const groups = (p = page) => p.evaluate(() => (window as any).__triskell.editors.groups.map((g: any) => g.tabs.map((t: any) => `${t.preview ? '~' : ''}${t.path.split('/').pop()}${t === g.active ? '*' : ''}`).join(' ')) as string[]);
    const focused = () => page.evaluate(() => { const e = (window as any).__triskell.editors; return e.groups.indexOf(e.focused) as number; });
    const preview = page.locator('.markdown:not([hidden])');

    // Un fichier d'un autre langage n'a ni bouton ni aperçu.
    await openFile(page, 'main.go');
    expect(await page.locator('.tab-row .codicon-open-preview').count()).toBe(0);
    await page.keyboard.press('Control+Shift+M');
    await page.waitForSelector('.toast:has-text("fichier Markdown")');
    await openFile(page, 'LISEZMOI.md');
    await page.keyboard.press('Control+Shift+M');
    await preview.locator('h1').waitFor();
    // On continue à écrire à gauche.
    expect([await groups(), await focused()]).toEqual([['main.go LISEZMOI.md*', '~LISEZMOI.md*'], 0]);
    expect(await page.evaluate(() => (window as any).__triskell.editors.editor.hasTextFocus())).toBe(true);

    expect(await preview.locator('h1').innerHTML()).toBe('Titre <em>un</em>');
    expect(await preview.locator('input[type=checkbox]').evaluateAll((l) => l.map((i: any) => [i.checked, i.disabled]))).toEqual([[true, true], [false, true]]);
    expect(await preview.locator('li li').innerText()).toBe('sous-liste');
    expect(await preview.locator('td').allInnerTexts()).toEqual(['a', '1']);
    expect(await preview.locator('td').last().evaluate((e) => getComputedStyle(e).textAlign)).toContain('right');
    expect(await preview.locator('blockquote strong').innerText()).toBe('forte');
    expect(await preview.locator('del').innerText()).toBe('barré');
    // Le code est coloré, et se copie tel quel : tabulation et espaces ordinaires.
    expect(await preview.locator('pre code').evaluate((e) => e.textContent)).toBe('func main() {\n\tprintln("a  b")\n}');
    const keyword = preview.locator('pre code span span', { hasText: 'func' }).first();
    const color = () => keyword.evaluate((e) => getComputedStyle(e).color);
    const plain = () => preview.evaluate((e) => [getComputedStyle(e).color, getComputedStyle(e).backgroundColor]);
    expect(await color()).not.toBe((await plain())[0]);

    // Images : celle du projet s'affiche et suit le disque ; les autres disent pourquoi elles manquent.
    const logo = preview.locator('img');
    await ctx.expect.poll(() => logo.evaluate((i: any) => [i.naturalWidth, i.width])).toEqual([40, 80]);
    const source = await logo.getAttribute('src');
    writeFileSync(join(root, 'docs', 'logo.svg'), svg('blue'));
    await until(async () => { const now = await logo.getAttribute('src'); return now && now !== source; }, 'image relue');
    await ctx.expect.poll(() => preview.locator('.md-missing').evaluateAll((l) => l.map((e: any) => `${e.textContent} ${e.title}`))).toEqual(
      ['absente Image introuvable : absente.png', 'web Image du web, non chargée\nhttps://exemple.invalid/badge.svg']);
    await shot('markdown-sombre');

    // Le texte non enregistré suit, comme les réglages de taille et de thème.
    await cursor(page, 3, 3);
    await page.keyboard.type('Nouveau ');
    await preview.locator('h1:has-text("Nouveau Titre")').waitFor();
    expect(await page.locator('.tab.dirty').count()).toBe(1);
    const dark = [await color(), ...(await plain())];
    const size = () => preview.evaluate((e) => parseFloat(getComputedStyle(e).fontSize));
    const before = await size();
    await page.keyboard.press('Control+=');
    expect(await size()).toBe(before + 1);
    await page.keyboard.press('Control+0');
    mkdirSync(join(root, '.triskell'));
    writeFileSync(join(root, '.triskell', 'settings.json'), '{"theme": "light"}');
    await page.waitForSelector(':root[data-theme="light"]');
    const light = [await color(), ...(await plain())];
    light.forEach((c, i) => expect(c).not.toBe(dark[i]));
    await shot('markdown-clair');

    // Liens : le web s'ouvre dans le navigateur, le reste dans l'éditeur, jamais à la place de la page.
    await app.evaluate(({ shell }) => { (globalThis as any).opened = []; shell.openExternal = (async (url: string) => void (globalThis as any).opened.push(url)) as any; });
    const link = (name: string) => preview.locator('a', { hasText: new RegExp(`^${name}$`) });
    await link('site').click();
    await preview.locator('a.md-missing').click();
    await until(() => app.evaluate(() => (globalThis as any).opened.length === 2), 'navigateur');
    expect(await app.evaluate(() => (globalThis as any).opened)).toEqual(['https://exemple.invalid/page', 'https://exemple.invalid/badge.svg']);
    await link('dehors').click();
    await page.waitForSelector('.toast:has-text("hors du projet")');
    await link('dossier').click();
    await page.waitForSelector('.toast.error:has-text("pas un fichier")');
    await link('ancre').click();
    expect(page.url()).toBe('triskell://app/index.html');
    await link('code').click();
    await until(async () => (await groups())[0] === 'main.go* LISEZMOI.md', 'fichier ouvert à gauche');
    await link('suite').click();
    await preview.locator('h1:has-text("Suite")').waitFor();
    expect(await groups()).toEqual(['main.go* LISEZMOI.md', '~LISEZMOI.md ~suite.md*']);
    const scroll = () => preview.evaluate((e) => e.scrollTop);
    await until(async () => (await scroll()) > 500, 'ancre d’un autre fichier');

    // Le défilement revient avec l'onglet ; depuis l'aperçu, le raccourci ouvre le texte.
    const top = await scroll();
    await page.click('.tab:has-text("Aperçu : LISEZMOI.md")');
    await preview.locator('h1:has-text("Titre")').waitFor();
    await page.click('.tab:has-text("Aperçu : suite.md")');
    await until(async () => (await scroll()) === top, 'défilement retrouvé');
    await page.keyboard.press('Control+Shift+M');
    await until(async () => (await groups()).join('|') === 'main.go* LISEZMOI.md|~LISEZMOI.md suite.md*', 'texte de la suite');

    // La session retrouve l'aperçu, et le texte non enregistré.
    await page.click('.tab:has-text("Aperçu : LISEZMOI.md")');
    await page.waitForTimeout(1200);
    expect(errors).toEqual([]);
    const dead = new Promise((r) => app.process().once('exit', r));
    await app.evaluate(({ app }) => app.exit(0)).catch(() => {});
    await dead;
    const second = await launch(ctx, root, { home });
    const again = second.page.locator('.markdown:not([hidden])');
    await again.locator('h1:has-text("Nouveau Titre")').waitFor();
    expect(await groups(second.page)).toEqual(['main.go* LISEZMOI.md', '~LISEZMOI.md* suite.md']);
    // Fermé sans enregistrer, le texte abandonné quitte aussi l'aperçu, qui reste seul.
    await second.app.evaluate(({ dialog }) => { dialog.showMessageBox = (async () => ({ response: 1, checkboxChecked: false })) as any; });
    await second.page.locator('.tab:has-text("LISEZMOI.md"):not(:has-text("Aperçu")) [title="Fermer"]').click();
    await ctx.expect.poll(() => again.locator('h1').innerText()).toBe('Titre un');
    expect(await groups(second.page)).toEqual(['main.go*', '~LISEZMOI.md* suite.md']);
    // Un fichier renommé garde son aperçu.
    await second.page.evaluate(() => { const e = (window as any).__triskell; const [a, b] = ['LISEZMOI.md', 'autre.md'].map((n) => `${e.workspace.root}/${n}`); return (window as any).triskell.call('renameEntry', [a, b]).then(() => e.editors.renamed(a, b)); });
    await until(async () => (await groups(second.page))[1] === '~autre.md* suite.md', 'aperçu renommé');
    await again.locator('h1').waitFor();
    expect(second.errors).toEqual([]);
  });

  test('requêtes HTTP : envoi, réponse à côté, en-têtes, erreur, annulation, nouveau fichier', async (ctx) => {
    const seen: string[] = [];
    let hung = 0;
    const server = createServer((req, res) => {
      let body = '';
      req.on('data', (d) => (body += d)).on('end', () => {
        seen.push(`${req.method} ${req.url} ${body}`);
        if (req.url === '/lent') return void (hung++, res.on('close', () => hung--));
        res.writeHead(req.url === '/absent' ? 404 : 200, { 'Content-Type': 'application/json', 'X-Essai': 'oui' });
        res.end(req.method === 'HEAD' ? undefined : `{"id":12345678901234567890,"recu":${body || 'null'}}`);
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    ctx.onTestFinished(() => void (server.closeAllConnections(), server.close()));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const text = [`@base = ${base}`, '', '### Créer', 'POST {{base}}/articles', 'Content-Type: application/json', '', '{"titre": "Été"}', '', '### Absent', 'GET {{base}}/absent', '', '### Lent', 'GET {{base}}/lent', '', '### Faux', 'GET {{inconnue}}/x', ''].join('\n');
    const root = slash(small({ 'api.http': text, 'main.go': 'package main\n' }));
    const { page, errors, shot } = await launch(ctx, root);
    const groups = () => page.evaluate(() => (window as any).__triskell.editors.groups.map((g: any) => g.tabs.map((t: any) => `${t.response ? '~' : ''}${t.path.split('/').pop()}${t === g.active ? '*' : ''}`).join(' ')) as string[]);
    const pane = page.locator('.http:not([hidden])');
    const answer = () => page.evaluate(() => (window as any).__triskell.editors.groups.map((g: any) => g.active?.response).find(Boolean)?.shown.model?.getValue() as string | undefined);
    /** Revient au fichier : cliquer dans la réponse donne la main à son côté. */
    const at = async (line: number, column?: number) => {
      await page.evaluate(() => (window as any).__triskell.editors.focusSide(0));
      await cursor(page, line, column);
    };
    const send = (n: number) => page.locator('.codelens-decoration a', { hasText: 'Envoyer' }).nth(n).click();

    // Un autre langage n'a pas de bouton, et la commande dit quoi faire.
    await openFile(page, 'main.go');
    await page.evaluate(() => (window as any).__triskell.runCommand('http.send'));
    await page.waitForSelector('.toast:has-text("fichier .http ou .hurl")');
    await openFile(page, 'api.http');
    await ctx.expect.poll(() => page.locator('.codelens-decoration a', { hasText: 'Envoyer' }).count()).toBe(4);

    // Réponse à droite, JSON aligné et nombre intact ; on continue à écrire à gauche.
    await send(0);
    await pane.locator('.http-status:has-text("200 OK")').waitFor();
    expect(await answer()).toBe('{\n  "id": 12345678901234567890,\n  "recu": {\n    "titre": "Été"\n  }\n}');
    expect(await groups()).toEqual(['main.go api.http*', '~api.http*']);
    expect(await page.evaluate(() => (window as any).__triskell.editors.groups.indexOf((window as any).__triskell.editors.focused))).toBe(0);
    await pane.locator('.view-lines:has-text("id")').waitFor();
    // Couleurs : méthode, en-tête et JSON du contenu.
    const kinds = await page.evaluate(() => {
      const { monaco, editors } = (window as any).__triskell;
      const lines = monaco.editor.tokenize(editors.editor.getValue(), 'http');
      return [lines[3][0].type, lines[4][0].type, lines[8][0].type, lines[9][0].type];
    });
    expect(kinds).toEqual(['keyword.http', 'type.http', 'keyword.http', 'keyword.http']);
    await shot('http-sombre');
    await pane.locator('button:has-text("En-têtes")').click();
    expect(await pane.locator('.http-details').innerText()).toMatch(/X-Essai\s+oui[\s\S]*Requête envoyée[\s\S]*Content-Type\s+application\/json/);
    await shot('http-en-tetes');

    // Ctrl+Entrée envoie la requête du curseur, texte non enregistré compris, dans le même onglet.
    await at(10, 26);
    await page.keyboard.type('?a=1');
    await page.keyboard.press('Control+Enter');
    await until(() => seen.some((s) => s.startsWith('GET /absent')), 'requête du curseur');
    expect(seen.at(-1)).toBe('GET /absent?a=1 ');
    await pane.locator('.http-url:has-text("/absent?a=1")').waitFor();
    expect(await groups()).toEqual(['main.go api.http*', '~api.http*']);
    expect(await page.evaluate(() => (window as any).__triskell.editors.editor.getValue().split('\n').length)).toBe(text.split('\n').length);

    // Annuler coupe la connexion ; fermer l'onglet aussi.
    await at(13);
    await page.keyboard.press('Control+Enter');
    await until(() => hung === 1, 'requête en attente');
    await pane.locator('button:has-text("Annuler")').click();
    await pane.locator('.error-text:has-text("annulée")').waitFor();
    await until(() => hung === 0, 'connexion coupée');
    await at(13);
    await page.keyboard.press('Control+Enter');
    await until(() => hung === 1, 'seconde attente');
    await page.click('.tab:has-text("Réponse : api.http") [title="Fermer"]');
    await until(() => hung === 0, 'connexion coupée par la fermeture');
    expect(await groups()).toEqual(['main.go api.http*']);

    // Une erreur s'affiche dans le volet.
    await at(16);
    await page.keyboard.press('Control+Enter');
    await pane.locator('.error-text:has-text("Variable inconnue : « inconnue »")').waitFor();

    // Nouveau fichier : le langage choisi suffit.
    await page.keyboard.press('Control+n');
    await page.waitForSelector('.tab.active:has-text("Nouveau fichier")');
    await page.keyboard.type(`${base}/neuf`);
    await page.evaluate(() => (window as any).__triskell.editors.setLanguage('http'));
    await page.keyboard.press('Control+Enter');
    await until(() => seen.includes('GET /neuf '), 'requête d’un nouveau fichier');
    await page.waitForSelector('.tab.active:has-text("Réponse : Nouveau fichier")');
    expect(errors).toEqual([]);
  });

  test('fichier .hurl : appels enchaînés, étapes, vérifications, arrêt au premier échec, annulation', async (ctx) => {
    const seen: string[] = [];
    let hung = 0;
    const server = createServer((req, res) => {
      seen.push(`${req.method} ${req.url} ${req.headers.authorization ?? ''}`.trim());
      if (req.url === '/lent') return void (hung++, res.on('close', () => hung--));
      res.writeHead(req.url === '/connexion' || req.headers.authorization === 'Bearer j-1' ? 200 : 401, { 'Content-Type': 'application/json' });
      res.end(req.url === '/connexion' ? '{"jeton":"j-1"}' : '{"articles":[1,2]}');
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    ctx.onTestFinished(() => void (server.closeAllConnections(), server.close()));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const text = [
      '# Connexion', 'POST {{base}}/connexion', '{"nom": "moi"}', 'HTTP 200', '[Captures]', 'jeton: jsonpath "$.jeton"', '',
      '# Articles', 'GET {{base}}/articles', 'Authorization: Bearer {{jeton}}', 'HTTP 200', '[Asserts]', 'jsonpath "$.articles" count == 2', 'jsonpath "$.articles" contains 3', '',
      '# Fin', 'GET {{base}}/lent', '',
    ].join('\n');
    const root = slash(small({ 'api.hurl': text }));
    mkdirSync(join(root, '.triskell'));
    writeFileSync(join(root, '.triskell/settings.json'), JSON.stringify({ httpVariables: { base } }));
    const { page, errors, shot } = await launch(ctx, root);
    const pane = page.locator('.http:not([hidden])');
    const steps = () => pane.locator('.http-steps .row').evaluateAll((rows) => rows.map((r) => `${/codicon-(pass|error|loading|circle-large-outline)/.exec(r.innerHTML)?.[1]} ${r.querySelector('span:not(.codicon)')!.textContent!.replace(/http:\/\/[\d.:]+/, '')}${r.classList.contains('selected') ? '*' : ''}`));
    const lens = (label: string) => page.locator('.codelens-decoration a', { hasText: label });

    await openFile(page, 'api.hurl');
    await ctx.expect.poll(() => lens('Lancer').count()).toBe(4);
    // Tout lancer s'arrête à la vérification fausse, montrée d'elle-même.
    await lens('Tout lancer').click();
    await pane.locator('button:has-text("Vérifications 2/3")').waitFor();
    expect(await steps()).toEqual(['pass POST /connexion', 'error GET /articles*', 'circle-large-outline GET {{base}}/lent']);
    expect(seen).toEqual(['POST /connexion', 'GET /articles Bearer j-1']);
    expect(await pane.locator('.check').allInnerTexts()).toEqual([expect.stringContaining('statut 200'), expect.stringContaining('count == 2'), expect.stringMatching(/contains 3\s*reçu : \[1,2\]/)]);
    await shot('hurl-sombre');
    // Une vérification mène à sa ligne.
    await pane.locator('.check', { hasText: 'contains 3' }).click();
    await ctx.expect.poll(() => page.evaluate(() => (window as any).__triskell.editors.editor.getPosition()?.lineNumber)).toBe(14);
    // Une autre étape : sa réponse, puis les valeurs retenues.
    await pane.locator('.http-steps .row').first().click();
    await pane.locator('.view-lines:has-text("j-1")').waitFor();
    await pane.locator('button:has-text("Vérifications 1/1")').click();
    expect(await pane.locator('.http-details').innerText()).toMatch(/Valeurs retenues\s+jeton\s+j-1/);
    const kinds = await page.evaluate(() => {
      const { monaco, editors } = (window as any).__triskell;
      const lines = monaco.editor.tokenize(editors.groups[0].editor.getValue(), 'hurl');
      return [lines[0][0].type, lines[1][0].type, lines[3][0].type, lines[4][0].type, lines[5][0].type, lines[9][0].type];
    });
    expect(kinds).toEqual(['comment.hurl', 'keyword.hurl', 'keyword.hurl', 'keyword.hurl', 'type.hurl', 'type.hurl']);

    // Corrigé sans enregistrer : la suite part, et s'annule.
    await page.evaluate(() => {
      const { editors } = (window as any).__triskell;
      editors.focusSide(0);
      editors.editor.setValue(editors.editor.getValue().replace('contains 3', 'contains 1'));
    });
    await cursor(page, 17);
    await page.keyboard.press('Control+Enter');
    await until(() => hung === 1, 'dernier appel en attente');
    await ctx.expect.poll(steps).toEqual(['pass POST /connexion', 'pass GET /articles', 'loading GET /lent*']);
    await pane.locator('button:has-text("Annuler")').click();
    await pane.locator('.error-text:has-text("annulée")').waitFor();
    await until(() => hung === 0, 'connexion coupée');

    // Le curseur dans le premier appel ne lance que lui ; une erreur de lecture le dit sans rien envoyer.
    seen.length = 0;
    await page.evaluate(() => (window as any).__triskell.editors.focusSide(0));
    await cursor(page, 3);
    await page.keyboard.press('Control+Enter');
    await ctx.expect.poll(steps).toEqual(['pass POST /connexion*']);
    await page.evaluate(() => (window as any).__triskell.editors.editor.setValue('GET http://127.0.0.1/\n[Rien]\n'));
    await cursor(page, 1);
    await page.keyboard.press('Control+Enter');
    await pane.locator('.error-text:has-text("Ligne 2 : section inconnue")').waitFor();
    expect(seen).toEqual(['POST /connexion']);
    expect(errors).toEqual([]);
  });

  test('aperçu Markdown : un fichier hostile n’exécute rien, ne charge rien et ne déguise pas l’interface', async (ctx) => {
    const run = (n: number) => `window.pirate=${n}`;
    const hostile = [
      `<script>${run(1)}</script>`, `<img src="x" onerror="${run(2)}">`, `<svg onload="${run(3)}"><script>${run(4)}</script><a xlink:href="javascript:${run(5)}"><text>s</text></a></svg>`,
      `<iframe src="javascript:parent.pirate=6" srcdoc="<script>parent.pirate=7</script>"></iframe>`, `<details open ontoggle="${run(8)}"><summary>d</summary></details>`,
      `[js](javascript:${run(9)}) <a href="java&#10;script:${run(10)}">js2</a> <a href="JaVaScRiPt:${run(11)}" onclick="${run(12)}">js3</a> [data](data:text/html,<script>1</script>) [fichier](file:///etc/passwd)`,
      `<math><mtext><table><mglyph><style><!--</style><img title="--&gt;&lt;img src=1 onerror=${run(13)}&gt;"></mglyph></table></mtext></math>`, `<form action="https://exemple.invalid"><input name="mdp" type="password"><button formaction="javascript:${run(14)}">ok</button></form>`,
      '<div class="overlay toast" style="position:fixed;inset:0;z-index:999" id="app">couvre</div>', '<style>body { display: none }</style><link rel="stylesheet" href="https://exemple.invalid/x.css"><meta http-equiv="refresh" content="0;url=https://exemple.invalid/"><base href="https://exemple.invalid/">',
      '<img src="https://exemple.invalid/pixel.png"><img src="//exemple.invalid/p2.png" srcset="https://exemple.invalid/p3.png 2x"><video src="https://exemple.invalid/v.mp4" autoplay></video><img src="file://exemple.invalid/partage/x.png"><img src="../dehors.png">',
      '<a name="body" id="__triskell">clobber</a>', `\`\`\`html\n<img src=x onerror=${run(15)}>\n\`\`\``, `\`\`\`"><img src=x onerror=${run(16)}>\ncode\n\`\`\``, `![" onerror="${run(17)}](x.png)`, '# app', '# Fin',
    ].join('\n\n');
    const { app, page, errors } = await launch(ctx, slash(small({ 'hostile.md': hostile, 'a.md': 'a' })));
    const asked: string[] = [];
    page.on('request', (r) => asked.push(r.url()));
    await app.evaluate(({ shell }) => { (globalThis as any).opened = []; shell.openExternal = (async (url: string) => void (globalThis as any).opened.push(url)) as any; });
    await openFile(page, 'hostile.md');
    await page.click('.tab-row [title^="Aperçu Markdown"]');
    const preview = page.locator('.markdown:not([hidden])');
    await preview.locator('h1:has-text("Fin")').waitFor();
    // Aucune de ses images n'existe : chacune finit par un repère.
    await until(async () => !(await preview.locator('img').count()), 'images écartées');
    const seen = await preview.evaluate((root) => {
      const all = [...root.querySelectorAll('article *')];
      return {
        tags: [...new Set(all.map((e) => e.localName))].filter((t) => /^(script|style|iframe|svg|math|form|button|video|link|meta|base|object|embed|input|template)$/.test(t)),
        attributes: [...new Set(all.flatMap((e) => e.getAttributeNames()))].filter((n) => /^on|^style$|^srcset$|^form/.test(n)),
        classes: all.flatMap((e) => [...e.classList]).filter((c) => /^(overlay|toast)$/.test(c)),
        links: all.filter((e) => e.localName === 'a' && e.hasAttribute('href')).map((e) => e.getAttribute('href')),
        ids: all.map((e) => e.id || e.getAttribute('name')).filter((i) => i && !i.startsWith('user-content-')),
        images: all.filter((e) => e.localName === 'img').map((e) => e.getAttribute('src')),
      };
    });
    expect(seen).toEqual({ tags: [], attributes: [], classes: [], links: ['https://exemple.invalid/pixel.png', 'https://exemple.invalid/p2.png'], ids: [], images: [] });
    // Cliquer partout où c'est possible ne change rien non plus.
    for (const name of ['js', 'js2', 'js3', 'data', 'fichier']) await preview.locator('a', { hasText: new RegExp(`^${name}$`) }).click();
    await page.waitForTimeout(500);
    expect(await page.evaluate(() => [(window as any).pirate, document.querySelectorAll('#app').length, !!(window as any).__triskell.editors, location.href])).toEqual([undefined, 1, true, 'triskell://app/index.html']);
    expect(await app.evaluate(() => (globalThis as any).opened)).toEqual([]);
    expect(asked.filter((u) => !/^(triskell:|data:|blob:)/.test(u))).toEqual([]);
    expect(await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content')).toBe("default-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data:; worker-src 'self' blob:");
    // Chromium annonce le refus des « onerror » dès la lecture du texte dans un document inerte, avant l'assainissement : seul message attendu.
    expect(errors.filter((e) => !e.startsWith('Executing inline event handler violates'))).toEqual([]);
  });

  test('éditeur partagé et Git : comparaison à gauche, frappe à droite, auteurs des deux côtés', async (ctx) => {
    const root = tempDir('triskell-partage-git-');
    const git = (...args: string[]) => sh(root, 'git', ...args).trim();
    for (const args of [['init', '-q'], ['config', 'user.email', 't@example.com'], ['config', 'user.name', 'Camille'], ['config', 'commit.gpgsign', 'false']]) git(...args);
    const lines = Array.from({ length: 20 }, (_, i) => `ligne ${i + 1}`);
    writeFileSync(join(root, 'a.txt'), `${lines.join('\n')}\n`);
    git('add', '-A');
    git('commit', '-qm', 'départ');
    writeFileSync(join(root, 'a.txt'), `${lines.with(1, 'deux').join('\n')}\n`);
    const { page, errors, shot } = await launch(ctx, root);
    const side = (i: number) => page.locator('.editor-group').nth(i);
    await page.click('.activity [title="Git"]');
    await page.locator('.git-changes .row:has-text("a.txt")').click();
    await side(0).locator('.diff-tools:has-text("Bloc 1 sur 1")').waitFor();
    await page.click('.activity [title="Explorateur"]');
    await page.click('.tree .row:has-text("a.txt")', { button: 'right' });
    await page.click('.context-menu >> text=Ouvrir de l’autre côté');
    await side(1).locator('.git-mark').first().waitFor();
    await cursor(page, 18);
    await page.keyboard.press('End');
    await page.keyboard.type(' bis');
    await page.keyboard.press('Control+s');
    await side(0).locator('.diff-tools:has-text("sur 2")').waitFor();
    // La main reste à droite, et la frappe y continue.
    await page.keyboard.type(' ter');
    expect(await value(page)).toContain('ligne 18 bis ter');
    expect(await page.locator('.editor-group.focused .tab').innerText().then((t) => t.trim())).toBe('a.txt');
    await shot('partage-git');
    // Les outils de gauche agissent sur la comparaison de gauche.
    await page.keyboard.press('Control+s');
    await until(async () => (await compared(page)).includes('ligne 18 bis ter'), 'comparaison à jour');
    await side(0).locator('[title="Bloc suivant"]').click();
    await side(0).locator('text=Indexer ce bloc').click();
    await until(() => git('diff', '--cached') !== '', 'bloc indexé');
    await page.keyboard.press('Control+2');
    await page.keyboard.press('Control+\\');
    await until(async () => (await side(0).locator('.tab').count()) === 2, 'même fichier à gauche');
    for (const i of [0, 1]) await until(async () => (await side(i).locator('.blame-inline').count()) > 0, `auteur, côté ${i}`);
    expect(errors).toEqual([]);
  });

  test('comparaison Git : fichier modifié pendant qu’elle se recharge', async (ctx) => {
    const root = tempDir('triskell-comparaison-');
    const git = (...args: string[]) => sh(root, 'git', ...args).trim();
    for (const args of [['init', '-q'], ['config', 'user.email', 't@example.com'], ['config', 'user.name', 'Camille'], ['config', 'commit.gpgsign', 'false']]) git(...args);
    const file = join(root, 'a.txt');
    writeFileSync(file, 'départ\n');
    git('add', '-A');
    git('commit', '-qm', 'départ');
    writeFileSync(file, 'un\n');
    const { app, page, errors } = await launch(ctx, root);
    await page.click('.activity [title="Git"]');
    await page.locator('.git-changes .row:has-text("a.txt")').click();
    await page.locator('.diff-tools:has-text("Bloc 1 sur 1")').waitFor();
    // « trois » est écrit juste après la lecture de « deux », et les blocs demandés en même temps ne sont lus qu'ensuite.
    await app.evaluate(({ ipcMain }, path) => {
      const { readFileSync, writeFileSync } = process.getBuiltinModule('node:fs');
      const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
      const call = (ipcMain as any)._invokeHandlers.get('call');
      let written = 0;
      ipcMain.removeHandler('call');
      ipcMain.handle('call', async (event, method, args) => {
        if (method === 'gitHunks') await wait(200);
        // L'actualisation suivante ne commence qu'une fois celle-ci affichée.
        if (method === 'gitStatus' && written) await wait(Math.max(0, written + 1500 - Date.now()));
        const result = await call(event, method, args);
        if (method === 'readFile' && !written && result.text === 'deux\n') {
          writeFileSync(path, 'trois\n');
          written = Date.now();
        }
        // L'inverse : écrit entre la lecture des blocs et celle du texte.
        if (method === 'gitHunks' && readFileSync(path, 'utf8') === 'quatre\n') {
          writeFileSync(path, 'cinq\n');
          written = Date.now();
        }
        return result;
      });
    }, file);
    writeFileSync(file, 'deux\n');
    await until(() => readFileSync(file, 'utf8') === 'trois\n', 'fichier modifié pendant la lecture');
    await until(async () => (await compared(page)) === 'trois\n', 'comparaison à jour');
    await page.click('text=Indexer ce bloc');
    await until(() => git('show', ':a.txt') === 'trois', 'bloc indexé');
    writeFileSync(file, 'quatre\n');
    await page.locator('.git-changes .row:has-text("a.txt")').click();
    await until(async () => (await compared(page)) === 'cinq\n', 'texte écrit après les blocs');
    // Aussitôt : l'actualisation suivante n'est pas encore passée.
    await page.click('text=Indexer ce bloc');
    await until(() => git('show', ':a.txt') === 'cinq', 'bloc du texte affiché');
    expect(errors).toEqual([]);
  });

  test('comparaison Git : à jour quand son onglet revient', async (ctx) => {
    const root = tempDir('triskell-comparaison-');
    const git = (...args: string[]) => sh(root, 'git', ...args).trim();
    for (const args of [['init', '-q'], ['config', 'user.email', 't@example.com'], ['config', 'user.name', 'Camille'], ['config', 'commit.gpgsign', 'false']]) git(...args);
    const write = (text: string) => ['a.txt', 'b.txt'].forEach((name) => writeFileSync(join(root, name), text));
    write('départ\n');
    git('add', '-A');
    git('commit', '-qm', 'départ');
    write('un\n');
    const { page, errors } = await launch(ctx, root);
    const tab = (name: string) => page.locator(`.tab:has-text("${name} (modifications)")`);
    await page.click('.activity [title="Git"]');
    for (const name of ['a.txt', 'b.txt']) {
      await page.locator(`.git-changes .row:has-text("${name}")`).click();
      await until(async () => (await tab(name).getAttribute('class'))?.includes('active') && (await compared(page)) === 'un\n', `comparaison de ${name}`);
    }
    // Les deux comparaisons sont masquées quand leurs fichiers changent, et Git a fini de relire son état.
    await openFile(page, 'a.txt');
    write('deux\nlignes\n');
    await page.locator('.git-changes .row:has-text("b.txt"):has-text("+2")').waitFor();
    await page.waitForTimeout(1000);
    for (const name of ['a.txt', 'b.txt']) {
      await tab(name).click();
      await until(async () => (await compared(page)) === 'deux\nlignes\n', `${name} à jour`);
    }
    // Seule la dernière ouverte garde ses outils, qui agissent sur elle.
    await page.click('text=Indexer ce bloc');
    await until(() => git('diff', '--cached', '--name-only') === 'b.txt', 'bloc indexé');
    // Le fichier n'a plus de modification : la comparaison masquée se ferme à son retour.
    writeFileSync(join(root, 'a.txt'), 'départ\n');
    await page.locator('.git-changes .row:has-text("a.txt")').waitFor({ state: 'detached' });
    await tab('a.txt').click();
    await tab('a.txt').waitFor({ state: 'detached' });
    expect(errors).toEqual([]);
  });

  test('Go : définition, références, renommage, survol, symboles et mise en forme', async (ctx) => {
    const root = project();
    mkdirSync(join(root, 'calc'));
    writeFileSync(join(root, 'calc', 'calc.go'), 'package calc\n\n// Double multiplie par deux.\nfunc Double(n int) int { return 2 * n }\n');
    writeFileSync(join(root, 'main.go'), 'package main\n\nimport (\n\t"fmt"\n\n\t"exemple/calc"\n)\n\nfunc Add(a, b int) int { return a + b }\n\nfunc main() {\n\tfmt.Println(calc.Double(2), calc.Double(Add(1, 2)))\n}\n');
    const { page, errors, shot } = await launch(ctx, root);
    // Monaco ignore F2 tant que l'éditeur défile vers le curseur.
    const openRename = () => until(async () => {
      await page.keyboard.press('F2');
      return page.waitForSelector('.rename-box input:focus', { timeout: 1000 }).catch(() => null);
    }, 'champ de renommage');
    await openFile(page, 'main.go');
    await ready(page, has('gopls') ? 'gopls' : 'triskell-go');
    await cursor(page, 12, 21);
    await page.keyboard.press('F12');
    await page.waitForSelector('.tab.active:has-text("calc.go")');
    expect(await page.evaluate(() => (window as any).__triskell.editors.editor.getPosition())).toMatchObject({ lineNumber: 4, column: 6 });
    await page.keyboard.press('Shift+F12');
    await page.waitForSelector('.reference-zone-widget .monaco-list-row');
    await shot('go-references');
    await page.keyboard.press('Escape');
    await cursor(page, 4, 8);
    await openRename();
    await page.keyboard.press('Control+a');
    await page.keyboard.type('Doubler');
    await page.keyboard.press('Enter');
    await until(async () => (await value(page)).includes('func Doubler('), 'déclaration renommée');
    await page.click('.tab:has-text("main.go")');
    expect(await value(page)).toContain('calc.Doubler(2), calc.Doubler(Add(1, 2))');
    // Un renommage qui casserait le code est refusé, avec la raison.
    await cursor(page, 12, 21);
    await openRename();
    await page.keyboard.press('Control+a');
    await page.keyboard.type('doubler');
    await page.keyboard.press('Enter');
    if (!has('gopls')) await page.waitForSelector('text=ne compilerait plus');
    await shot('go-renommage-refuse');
    expect(await value(page)).toContain('calc.Doubler(2)');
    await page.keyboard.press('Escape');

    await cursor(page, 12, 21);
    await page.evaluate(() => (window as any).__triskell.editors.editor.getAction('editor.action.showHover').run());
    // gopls renomme aussi le nom dans le commentaire.
    await page.waitForSelector(`.monaco-hover:has-text("${has('gopls') ? 'Doubler' : 'Double'} multiplie par deux")`);
    await shot('go-survol');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Control+Shift+o');
    await page.waitForSelector('.quick-input-widget .monaco-list-row:has-text("Add")');
    await page.keyboard.press('Escape');
    await page.waitForSelector('.quick-input-widget', { state: 'hidden' });
    await page.waitForTimeout(300);

    // La mise en forme se fait sans déplacer le curseur.
    await cursor(page, 9, 40);
    await page.keyboard.press('End');
    await page.keyboard.type('\nvar   x=1');
    await page.keyboard.press('Control+Shift+I');
    await until(async () => (await value(page)).includes('\nvar x = 1\n'), 'mise en forme');
    expect(await page.evaluate(() => (window as any).__triskell.editors.editor.getPosition().lineNumber)).toBe(11);
    expect(errors).toEqual([]);
  });

  test('mettre en forme la sélection : Go, Python, et gq de Neovim', async (ctx) => {
    const old = 'package main\n\nimport (\n  "os"\n  "fmt"\n)\n\nfunc a() {\n  x:=1\n  fmt.Println(x)\n}\n\nfunc main() {\n  y:=2\n  fmt.Println(y, os.Args)\n  a()\n}\n';
    const root = small({ 'go.mod': 'module exemple\n\ngo 1.22\n', 'main.go': old, 'app.py': 'a=1\nb=2\nc=3\n' });
    const { page, errors, shot } = await launch(ctx, root);
    const select = (from: number, to: number, column = 1) => page.evaluate(([a, b, c]) => {
      const e = (window as any).__triskell.editors.editor;
      e.setSelection({ startLineNumber: a, startColumn: 1, endLineNumber: b, endColumn: c });
      // La fenêtre peut être trop petite pour tout le fichier.
      e.revealLineInCenter(a, 1);
      e.focus();
    }, [from, to, column]);
    await openFile(page, 'main.go');
    await ready(page, has('gopls') ? 'gopls' : 'triskell-go');
    // La ligne 11, où la sélection s'arrête sans rien en prendre, n'en fait pas partie.
    await select(9, 10);
    await page.keyboard.press('Control+k');
    await page.keyboard.press('Control+f');
    let now = old.replace('  x:=1', '\tx := 1');
    await until(async () => (await value(page)) === now, 'une seule ligne mise en forme');
    // Le tri des imports va d'un bloc.
    await select(4, 4, 7);
    await page.click('.view-line:has-text("os"):not(:has-text("Args"))', { button: 'right', position: { x: 30, y: 8 } });
    await page.waitForSelector('.monaco-menu :text-is("Format Selection")');
    await shot('selection-menu');
    await page.keyboard.press('Escape');
    await select(4, 4, 7);
    await page.evaluate(() => (window as any).__triskell.editors.editor.getAction('editor.action.formatSelection').run());
    now = now.replace('  "os"\n  "fmt"\n', '\t"fmt"\n\t"os"\n');
    await until(async () => (await value(page)) === now, 'imports triés ensemble');
    // Une seule annulation suffit.
    await page.keyboard.press('Control+z');
    expect(await value(page)).toContain('  "os"\n  "fmt"\n');
    await page.keyboard.press('Control+y');

    await page.keyboard.press('Control+Shift+p');
    await page.fill('.pick input', 'neovim');
    await page.keyboard.press('Enter');
    await page.click('.pick-item:has-text("Neovim")');
    await page.waitForSelector('.editor-group.focused .mode-name:text-is("NORMAL")');
    await cursor(page, 14);
    await page.keyboard.type('Vj');
    await page.waitForSelector('.editor-group.focused .mode-name:text-is("VISUEL LIGNE")');
    await page.keyboard.type('gq');
    now = now.replace('  y:=2\n  fmt', '\ty := 2\n\tfmt');
    await until(async () => (await value(page)) === now, 'gq');
    await page.waitForSelector('.editor-group.focused .mode-name:text-is("NORMAL")');
    expect(await page.evaluate(() => (window as any).__triskell.editors.editor.getPosition())).toMatchObject({ lineNumber: 14, column: 1 });

    if (has('ruff')) {
      await openFile(page, 'app.py');
      await ready(page, 'ruff');
      await select(2, 2, 4);
      await page.evaluate(() => (window as any).__triskell.editors.editor.getAction('editor.action.formatSelection').run());
      await until(async () => (await value(page)) === 'a=1\nb = 2\nc=3\n', 'ruff');
    }
    expect(errors).toEqual([]);
  });

  test('repères : plan et chemin dans le code, marque-pages, TODO du projet', async (ctx) => {
    const python = 'import os\n\n\nclass Compte:\n    def __init__(self):\n        self.solde = 0\n\n    def verser(self, montant):\n        # TODO: refuser un montant négatif\n        total = self.solde + montant\n        self.solde = total\n\n\ndef ouvrir():\n    return Compte()\n';
    const root = small({ 'src/compte.py': python, 'notes.md': '# Notes\n\n## Idées\n\nFIXME tout relire\n\n## Suite\n', 'vendor/lib.go': 'package lib\n\n// TODO pas le nôtre\n', 'a.txt': 'rien, TODOS non plus\n' });
    const { app, page, errors, shot, home } = await launch(ctx, root);
    const run = (id: string) => page.evaluate((i) => (window as any).__triskell.runCommand(i), id);
    const outline = () => page.locator('.landmarks [data-section="outline"] + .tree .row').allInnerTexts().then((all) => all.map((t) => t.trim()));
    const crumbs = () => page.locator('.editor-group .crumbs:visible').first().locator('button').allInnerTexts().then((all) => all.map((t) => t.trim()));
    const marked = () => page.locator('.landmarks [data-section="bookmarks"] + .tree .row').allInnerTexts().then((all) => all.map((t) => t.replace(/\s+/g, ' ').trim()));

    // Plan : les variables des fonctions n'y sont pas, le curseur y est montré.
    await run('view.landmarks');
    await openFile(page, 'compte.py');
    await ready(page, 'basedpyright');
    await until(async () => (await outline()).filter((n) => n !== 'solde').join() === 'Compte,__init__,verser,ouvrir', 'plan du fichier Python');
    await cursor(page, 10, 9);
    await until(async () => (await crumbs()).join(' / ') === 'src › compte.py / Compte / verser', 'chemin dans le code');
    expect((await page.innerText('.landmarks [data-section="outline"] + .tree .row.chosen')).trim()).toBe('verser');
    await page.locator('.landmarks .row', { hasText: 'ouvrir' }).first().click();
    await until(async () => (await crumbs()).at(-1) === 'ouvrir', 'aller à une fonction');
    await page.locator('.landmarks .row', { hasText: 'Compte' }).first().locator('.twist').click();
    expect(await outline()).toEqual(['Compte', 'ouvrir']);
    await page.locator('.landmarks .row', { hasText: 'Compte' }).first().locator('.twist').click();

    // Le second côté a son propre plan, et la fonction reste lisible dans un volet étroit.
    await cursor(page, 10, 9);
    await run('editor.split');
    const aside = page.locator('.editor-group .crumbs:visible').nth(1);
    await until(async () => (await aside.innerText()).replace(/\s+/g, ' ').includes('verser'), 'chemin du second côté');
    await until(async () => (await outline()).includes('verser'), 'plan du second côté');
    expect(await aside.evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true);
    await run('file.close');
    await until(async () => (await page.locator('.editor-group .crumbs:visible').count()) === 1, 'un seul côté');

    // TODO : ni les dépendances, ni un mot qui lui ressemble.
    const todos = () => page.locator('.landmarks [data-section="todo"] + .tree .row').allInnerTexts().then((all) => all.map((t) => t.replace(/\s+/g, ' ').trim()));
    await until(async () => (await todos()).join(' | ') === 'notes.md 1 | 5 FIXME tout relire | src/compte.py 1 | 9 TODO refuser un montant négatif', 'TODO du projet');

    // Marque-pages : ils suivent leur ligne, d'un fichier à l'autre.
    await cursor(page, 10);
    await page.keyboard.press('Control+F9');
    await until(async () => (await marked()).join() === 'total = self.solde + montant compte.py:10', 'marque-page ajouté');
    await page.waitForSelector('.line-numbers.bookmark:text-is("10")');
    await page.evaluate(() => (window as any).__triskell.editors.editor.executeEdits('test', [{ range: { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 1 }, text: '# un\n# deux\n' }]));
    await until(async () => (await marked()).join() === 'total = self.solde + montant compte.py:12', 'marque-page déplacé avec sa ligne');
    await page.waitForSelector('.line-numbers.bookmark:text-is("12")');
    await page.keyboard.press('Control+s');
    await openFile(page, 'notes.md');
    await until(async () => (await outline()).join() === 'Notes,Idées,Suite', 'plan du Markdown');
    await cursor(page, 5);
    await run('bookmark.toggle');
    const at = () => page.evaluate(() => `${(window as any).__triskell.editors.path.split('/').pop()}:${(window as any).__triskell.editors.editor.getPosition().lineNumber}`);
    await page.keyboard.press('Control+F11');
    await until(async () => (await at()) === 'compte.py:12', 'marque-page suivant');
    await page.keyboard.press('Control+F11');
    await until(async () => (await at()) === 'notes.md:5', 'retour au premier');
    await shot('reperes');
    await openFile(page, 'a.txt');
    await page.waitForSelector('.landmarks >> text=Pas de plan pour ce langage');

    // Une ligne ajoutée au-dessus pendant que Triskell est fermé.
    await page.waitForTimeout(1500);
    await app.evaluate(({ app }) => app.exit(0)).catch(() => {});
    writeFileSync(join(root, 'notes.md'), `avant\n${readFileSync(join(root, 'notes.md'), 'utf8')}`);
    const again = await launch(ctx, root, { home });
    await again.page.evaluate(() => (window as any).__triskell.runCommand('view.landmarks'));
    const kept = () => again.page.locator('.landmarks [data-section="bookmarks"] + .tree .row').allInnerTexts().then((all) => all.map((t) => t.replace(/\s+/g, ' ').trim()));
    await until(async () => (await kept()).join(' | ') === 'FIXME tout relire notes.md:6 | total = self.solde + montant compte.py:12', 'marque-pages gardés');
    await again.page.locator('.landmarks .row', { hasText: 'notes.md:6' }).hover();
    await again.page.click('.landmarks .row:has-text("notes.md:6") [title="Retirer ce marque-page"]');
    await until(async () => (await kept()).length === 1, 'marque-page retiré');
    expect([...errors, ...again.errors]).toEqual([]);
  });

  test('indications dans le code : paramètres et types, à la demande', async (ctx) => {
    const root = small({
      'go.mod': 'module a\n\ngo 1.21\n',
      'a.py': 'def aire(largeur, hauteur):\n    return largeur * hauteur\n\n\ntotal = aire(2, 3)\n',
      'main.go': 'package main\n\nfunc aire(largeur, hauteur int) int { return largeur * hauteur }\n\nfunc main() {\n\ttotal := aire(2, 3)\n\tprintln(total)\n}\n',
      'b.pl': 'print 1;\n',
    });
    const { page, errors, shot } = await launch(ctx, root);
    const run = (id: string) => page.evaluate((i) => (window as any).__triskell.runCommand(i), id);
    const code = () => page.locator('.editor-group .view-lines').first().innerText().then((t) => t.replace(/\u00a0/g, ' '));
    await openFile(page, 'a.py');
    await ready(page, 'basedpyright');
    expect(await code()).not.toContain('largeur=');
    await run('editor.hints');
    await until(async () => /aire\(largeur= ?2, hauteur= ?3\)/.test(await code()), 'noms des paramètres en Python');
    await shot('indications-python');
    await openFile(page, 'main.go');
    if (has('gopls')) {
      await ready(page, 'gopls');
      await until(async () => /total ?int\s*:= aire\(largeur: ?2, hauteur: ?3\)/.test(await code()), 'types et paramètres en Go');
      await shot('indications-go');
    }
    await run('editor.hints');
    await until(async () => !(await code()).includes('largeur:'), 'indications masquées');
    await openFile(page, 'b.pl');
    await run('editor.hints');
    await page.waitForSelector('.toast:has-text("Indisponible pour ce langage")');
    expect(errors).toEqual([]);
  });

  test('aller à l’implémentation et au type : gopls, Python, et message sans gopls', async (ctx) => {
    const files = {
      'go.mod': 'module exemple\n\ngo 1.22\n',
      'formes.go': 'package main\n\ntype Forme interface{ Aire() int }\n\ntype Carre struct{ c int }\n\nfunc (c Carre) Aire() int { return c.c * c.c }\n',
      'main.go': 'package main\n\nfunc main() {\n\tvar f Forme = Carre{2}\n\tprintln(f.Aire())\n}\n',
      'app.py': 'from formes import Carre, Forme\n\ncarre = Carre()\n\n\ndef f(forme: Forme) -> int:\n    return forme.aire() + carre.aire()\n',
      'formes.py': 'class Forme:\n    def aire(self) -> int:\n        raise NotImplementedError\n\n\nclass Carre(Forme):\n    def aire(self) -> int:\n        return 4\n',
      'main.pl': 'use strict;\nprint 1;\n',
    };
    const at = (page: Page) => page.evaluate(() => (window as any).__triskell.editors.editor.getPosition().lineNumber as number);
    const arrived = async (page: Page, file: string, line: number) => {
      await page.waitForSelector(`.tab.active:has-text("${file}")`);
      await until(async () => (await at(page)) === line, `${file}:${line}`);
    };
    const palette = async (page: Page, label: string) => {
      await page.keyboard.press('Control+Shift+p');
      await page.fill('.pick input', label);
      await page.click(`.pick-item:has(:text-is("${label}"))`);
    };

    // Un faux gopls : ce qui est demandé, et où mène la réponse.
    const bin = tempDir('triskell-gopls-');
    fakeProgram(bin, 'gopls', `const { appendFileSync } = require('node:fs');
let input = Buffer.alloc(0);
const send = (m) => { const s = JSON.stringify({ jsonrpc: '2.0', ...m }); process.stdout.write('Content-Length: ' + Buffer.byteLength(s) + '\\r\\n\\r\\n' + s); };
const place = (params, line, character) => [{ uri: params.textDocument.uri.replace('main.go', 'formes.go'), range: { start: { line, character }, end: { line, character: character + 4 } } }];
const answers = {
  initialize: () => ({ capabilities: { textDocumentSync: 2, implementationProvider: true, typeDefinitionProvider: true } }),
  'textDocument/implementation': (p) => place(p, 6, 15),
  'textDocument/typeDefinition': (p) => place(p, 2, 5),
};
process.stdin.on('data', (d) => {
  input = Buffer.concat([input, d]);
  for (;;) {
    const head = input.indexOf('\\r\\n\\r\\n');
    if (head < 0) return;
    const size = Number(/Content-Length: (\\d+)/i.exec(input.subarray(0, head).toString())[1]);
    if (input.length < head + 4 + size) return;
    const m = JSON.parse(input.subarray(head + 4, head + 4 + size).toString());
    input = input.subarray(head + 4 + size);
    if (m.method?.startsWith('textDocument/') && m.params.position) appendFileSync(${JSON.stringify(join(bin, 'demandes'))}, m.method + ' ' + m.params.position.line + ':' + m.params.position.character + '\\n');
    if (m.id !== undefined && m.method) send({ id: m.id, result: answers[m.method]?.(m.params) ?? null });
  }
});
`);
    await Promise.all([
      (async () => {
        const { page, errors } = await launch(ctx, small(files), { env: { PATH: `${bin}${delimiter}${process.env.PATH}`, TRISKELL_TOOLS: tempDir('triskell-outils-') } });
        await openFile(page, 'main.go');
        await ready(page, 'gopls');
        await cursor(page, 5, 13);
        await page.keyboard.press('Control+F12');
        await arrived(page, 'formes.go', 7);
        await openFile(page, 'main.go');
        await cursor(page, 5, 10);
        await palette(page, 'Aller à la définition du type');
        await arrived(page, 'formes.go', 3);
        expect(readFileSync(join(bin, 'demandes'), 'utf8')).toMatch(/implementation 4:12\n[^]*typeDefinition 4:9\n/);
        expect(errors).toEqual([]);
      })(),
      (async () => {
        const { page, errors, shot } = await launch(ctx, small(files));
        await openFile(page, 'app.py');
        await ready(page, 'basedpyright');
        await cursor(page, 7, 29);
        await palette(page, 'Aller à la définition du type');
        await arrived(page, 'formes.py', 6);
        await cursor(page, 2, 10);
        await page.keyboard.press('Control+F12');
        // Deux réponses, la méthode elle-même et celle de Carre : Monaco les montre au lieu de choisir.
        await until(async () => (await page.locator('.reference-zone-widget .monaco-list-row').count()) >= 2, 'les deux implémentations');
        await page.keyboard.press('Escape');
        await page.waitForSelector('.reference-zone-widget', { state: 'detached' });
        // Définition et références, aussi depuis la palette.
        await openFile(page, 'app.py');
        await cursor(page, 3, 10);
        await palette(page, 'Aller à la définition');
        await arrived(page, 'formes.py', 6);
        await palette(page, 'Trouver les références');
        await page.waitForSelector('.reference-zone-widget .monaco-list-row');
        await page.keyboard.press('Escape');
        await openFile(page, 'main.pl');
        await palette(page, 'Aller à l’implémentation');
        await page.waitForSelector('text=Indisponible pour ce langage');
        if (!has('gopls')) {
          await openFile(page, 'main.go');
          await ready(page, 'triskell-go');
          await cursor(page, 5, 13);
          await page.keyboard.press('Control+F12');
          await page.waitForSelector('text=demande gopls');
          await shot('go-sans-gopls-implementation');
        }
        expect(errors).toEqual([]);
      })(),
    ]);
  });

  const calls = (page: Page) => page.locator('.calls .row').evaluateAll((rows) => rows.map((r) => [...r.children].map((c) => (c as HTMLElement).innerText.trim()).filter(Boolean).join(' ')));
  const callRow = (page: Page, name: string) => page.locator('.calls .row', { has: page.locator(`span:text-is("${name}")`) });
  const position = (page: Page) => page.evaluate(() => {
    const { lineNumber, column } = (window as any).__triskell.editors.editor.getPosition();
    return `${lineNumber}:${column}`;
  });

  test('hiérarchie des appels en Python : arbre, clavier, texte modifié, sens, langages sans', async (ctx) => {
    const root = small({
      'calc.py': 'def double(n):\n    return 2 * n\n\n\ndef fact(n):\n    return 1 if n < 2 else n * fact(n - 1)\n\n\ndef somme():\n    a = double(1)\n    return a + double(2) + fact(3)\n',
      'app.py': 'from calc import somme\n\n\ndef main():\n    return somme()\n',
      'main.pl': 'use strict;\nprint 1;\n',
    });
    const { page, errors, shot } = await launch(ctx, root);
    await openFile(page, 'calc.py');
    await ready(page, 'basedpyright');
    expect(await page.locator('.panel-tabs button:text-is("Appels")').count()).toBe(0);
    await cursor(page, 1, 6);
    await page.keyboard.press('Shift+Alt+h');
    await until(async () => (await calls(page)).join('\n') === 'double calc.py:1\nsomme calc.py 10 11', 'appelants de double');
    await callRow(page, 'somme').locator('.codicon-chevron-right').click();
    await until(async () => (await calls(page)).includes('main app.py 5'), 'appelants de somme');
    await shot('appels');

    // Un clic mène à l'appel ; un numéro, à l'un d'eux.
    await callRow(page, 'somme').locator('.call-site:text-is("11")').click();
    await until(async () => (await position(page)) === '11:16', 'second appel');
    await callRow(page, 'main').click();
    await page.waitForSelector('.tab.active:has-text("app.py")');
    await until(async () => (await position(page)) === '5:12', 'appel dans l’autre fichier');

    // Le texte change, sans être enregistré : l'arbre suit, et garde ce qui est ouvert.
    await openFile(page, 'calc.py');
    await cursor(page, 1, 1);
    await page.keyboard.type('# un\n# deux\n');
    await page.click('[title="Actualiser les appels"]');
    await until(async () => (await calls(page)).join('\n') === 'double calc.py:3\nsomme calc.py 12 13\nmain app.py 5', 'positions suivies');
    await cursor(page, 1, 1);
    await page.keyboard.type('# trois\n');
    await callRow(page, 'somme').locator('span:text-is("somme")').click();
    await until(async () => (await position(page)) === '13:9', 'arbre actualisé avant d’y aller');

    // Au clavier.
    await callRow(page, 'double').focus();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowLeft');
    await until(async () => (await calls(page)).length === 2, 'replié');
    await page.keyboard.press('ArrowRight');
    await until(async () => (await calls(page)).length === 3, 'rouvert');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.tab.active:has-text("app.py")');

    // Ce que la fonction appelle, le curseur étant dans son corps ; une fonction récursive ne s'ouvre pas sans fin.
    await openFile(page, 'calc.py');
    await cursor(page, 13, 5);
    await page.keyboard.press('Shift+Alt+h');
    await until(async () => (await calls(page))[0]?.startsWith('somme calc.py:12'), 'fonction qui entoure le curseur');
    await page.click('.panel-tabs button:has-text("Appelle")');
    await until(async () => (await calls(page)).join('\n') === 'somme calc.py:12\ndouble calc.py:4\nfact calc.py:8', 'fonctions appelées');
    await callRow(page, 'fact').locator('.codicon-chevron-right').click();
    await until(async () => (await calls(page)).includes('fact (récursif) calc.py:8'), 'récursif');
    await callRow(page, 'double').locator('.codicon-chevron-right').click();
    await page.waitForSelector('.calls .hint:text-is("N’appelle aucune fonction")');
    await callRow(page, 'double').click();
    await until(async () => (await position(page)) === '4:5', 'fonction appelée');

    await cursor(page, 1, 1);
    await page.keyboard.press('Shift+Alt+h');
    await page.waitForSelector('text=Placez le curseur sur une fonction');
    await page.click('[title="Fermer la hiérarchie des appels"]');
    expect(await page.locator('.panel-tabs button:text-is("Appels")').count()).toBe(0);
    await openFile(page, 'main.pl');
    await page.keyboard.press('Shift+Alt+h');
    await page.waitForSelector('text=Indisponible pour ce langage');
    expect(errors).toEqual([]);
  });

  test('hiérarchie des appels en Go : interfaces, tests, bibliothèque standard, ou message sans gopls', async (ctx) => {
    const root = small({
      'go.mod': 'module exemple\n\ngo 1.22\n',
      'calc/calc.go': 'package calc\n\nimport "strings"\n\ntype Forme interface{ Aire() int }\n\ntype Carre struct{ C int }\n\nfunc (c *Carre) Aire() int { return Double(c.C) }\n\nfunc Double(n int) int { return 2 * n }\n\nvar Quatre = Double(2)\n\nfunc Somme(f Forme) int {\n\t_ = strings.ToUpper("a")\n\treturn f.Aire() + Double(1)\n}\n',
      'main.go': 'package main\n\nimport "exemple/calc"\n\nfunc main() { println(calc.Somme(&calc.Carre{C: 2})) }\n',
      'main_test.go': 'package main\n\nimport "testing"\n\nfunc TestTout(t *testing.T) { main() }\n',
    });
    const { page, errors, shot } = await launch(ctx, root);
    await openFile(page, 'calc.go');
    await ready(page, has('gopls') ? 'gopls' : 'triskell-go');
    await cursor(page, 11, 7);
    await page.keyboard.press('Shift+Alt+h');
    if (!has('gopls')) {
      await page.waitForSelector('text=La hiérarchie des appels demande gopls');
      expect(await page.locator('.panel-tabs button:text-is("Appels")').count()).toBe(0);
      return;
    }
    await until(async () => (await calls(page)).join('\n') === 'Double calc/calc.go:11\nAire calc/calc.go 9\ninit calc/calc.go 13\nSomme calc/calc.go 17', 'appelants');
    // L'appel passe par l'interface.
    await callRow(page, 'Aire').locator('.codicon-chevron-right').click();
    await until(async () => (await calls(page)).filter((r) => r === 'Somme calc/calc.go 17').length === 2, 'appel par l’interface');
    await callRow(page, 'Somme').last().locator('.codicon-chevron-right').click();
    await callRow(page, 'main').locator('.codicon-chevron-right').click();
    await until(async () => (await calls(page)).includes('TestTout main_test.go 5'), 'jusqu’au test');
    // Une variable du paquet appelle au chargement ; rien ne l'appelle.
    await callRow(page, 'init').locator('.codicon-chevron-right').click();
    await page.waitForSelector('.calls .hint:text-is("Aucun appel trouvé")');
    await shot('appels-go');

    await cursor(page, 17, 3);
    await page.keyboard.press('Shift+Alt+h');
    await until(async () => (await calls(page))[0]?.startsWith('Somme'), 'fonction qui entoure le curseur');
    await page.click('.panel-tabs button:has-text("Appelle")');
    await until(async () => (await calls(page)).map((r) => r.split(' ')[0]).join() === 'Somme,ToUpper,Aire,Double', 'dans l’ordre du code');
    await shot('appels-go-sortants');
    await callRow(page, 'ToUpper').click();
    await page.waitForSelector('.tab.active:has-text("strings.go")');
    expect(errors).toEqual([]);
  });

  test('remplacer dans le projet : aperçu, choix, texte non enregistré, fichier changé, annulation', async (ctx) => {
    const root = tempDir('triskell-remplacer-');
    const write = (name: string, text: string) => writeFileSync(join(root, name), text);
    const read = (name: string) => readFileSync(join(root, name), 'utf8');
    const start: Record<string, string> = { 'a.txt': 'vieux vieux\nvieux\n', 'b.txt': 'un vieux\r\nfin\r\n', 'c.txt': 'vieux c\n', 'd.txt': 'vieux d\n', 'ignore.log': 'vieux\n', '.gitignore': '*.log\n' };
    for (const [n, t] of Object.entries(start)) write(n, t);
    sh(root, 'git', 'init', '-q');
    const { app, page, errors, shot } = await launch(ctx, root);
    const view = page.locator('.view:not([hidden])');
    const summary = (text: string) => view.locator(`.hint:has-text("${text}")`).waitFor();
    await openFile(page, 'a.txt');
    // c.txt est ouvert avec un texte non enregistré : il doit être modifié dans l'éditeur seulement.
    await openFile(page, 'c.txt');
    await cursor(page, 1);
    await page.keyboard.type('vieux brouillon ');
    await page.keyboard.press('Control+Shift+h');
    await page.waitForSelector('input[type=search]:focus');
    await page.keyboard.type('vieux');
    await page.keyboard.press('Enter');
    await summary('7 occurrence(s) dans 4 fichier(s)');
    await page.fill('[aria-label="Remplacer par"]', 'neuf');
    expect(await view.locator('.search-hit').first().locator('ins').innerText()).toBe('neuf');
    await shot('remplacer');

    // Une occurrence au milieu d'une ligne, puis une autre écartée.
    await view.locator('.search-hit').nth(1).hover();
    await view.locator('.search-hit').nth(1).locator('[title="Remplacer"]').click();
    await summary('1 remplacement(s)');
    expect(read('a.txt')).toBe('vieux neuf\nvieux\n');
    await view.locator('.search-hit').first().hover();
    await view.locator('.search-hit').first().locator('[title="Écarter"]').click();

    // d.txt change après la recherche : il est laissé tel quel, et signalé.
    write('d.txt', 'autre, vieux d\n');
    await app.evaluate(({ dialog }) => {
      const show = dialog.showMessageBox as any;
      dialog.showMessageBox = ((...a: any[]) => ((globalThis as any).question = a[1].message, show(...a))) as any;
    });
    await view.locator('button:has-text("Tout remplacer (5)")').click();
    await page.waitForSelector('.toast.error:has-text("d.txt : modifié depuis la recherche")');
    expect(await app.evaluate(() => (globalThis as any).question)).toBe('Remplacer 5 occurrence(s) dans 4 fichier(s) ?');
    expect([read('a.txt'), read('b.txt'), read('c.txt'), read('d.txt'), read('ignore.log')]).toEqual(['vieux neuf\nneuf\n', 'un neuf\r\nfin\r\n', 'vieux c\n', 'autre, vieux d\n', 'vieux\n']);
    expect(await value(page)).toBe('neuf brouillon neuf c\n');
    expect(await page.locator('.tab.dirty').allInnerTexts().then((t) => t.map((x) => x.trim()))).toEqual(['c.txt']);
    // L'onglet intact suit le disque.
    await page.click('.tab:has-text("a.txt")');
    await until(async () => (await value(page)) === 'vieux neuf\nneuf\n', 'onglet rechargé');

    // Annuler : b.txt a encore changé, il n'est pas écrasé.
    write('b.txt', 'réécrit\n');
    await view.locator('button:has-text("Annuler le dernier")').click();
    await page.waitForSelector('.toast.error:has-text("b.txt : modifié depuis le remplacement")');
    expect([read('a.txt'), read('b.txt')]).toEqual(['vieux neuf\nvieux\n', 'réécrit\n']);
    await page.click('.tab:has-text("c.txt")');
    expect(await value(page)).toBe('vieux brouillon vieux c\n');
    await view.locator('button:has-text("Annuler le dernier")').click();
    await until(() => read('a.txt') === start['a.txt'], 'premier remplacement annulé');

    // Expression régulière, filtre, fichiers ignorés.
    await view.locator('label:has-text("Expression régulière")').click();
    await view.locator('label:has-text("Fichiers ignorés")').click();
    await page.fill('[aria-label="Fichiers à inclure ou à exclure"]', '*.log');
    await page.fill('input[type=search]', '(vi)(eux)');
    await page.fill('[aria-label="Remplacer par"]', '$2-$1');
    await page.press('[aria-label="Remplacer par"]', 'Enter');
    await summary('1 occurrence(s) dans 1 fichier(s)');
    expect(await view.locator('ins').innerText()).toBe('eux-vi');
    expect(read('ignore.log')).toBe('vieux\n');
    await view.locator('button:has-text("Tout remplacer (1)")').click();
    await until(() => read('ignore.log') === 'eux-vi\n', 'groupes');
    expect(errors).toEqual([]);
  });

  test('Git : blocs, historique, branches, conflit, remises et envoi', async (ctx) => {
    const root = project();
    const remote = tempDir('triskell-distant-');
    sh(remote, 'git', 'init', '-q', '--bare');
    const git = (...args: string[]) => sh(root, 'git', ...args).trim();
    // Lecture pendant que l'application travaille : sans verrou, et un état intermédiaire illisible ne compte pas.
    const settled = (check: () => boolean, what: string) => until(() => {
      try {
        return check();
      } catch {
        return false;
      }
    }, what);
    let view: ReturnType<Page['locator']>;
    /** Bouton visible au survol ; la ligne peut se décaler si la liste s'actualise entre-temps. */
    const rowAction = (row: string, title: string) => until(async () => {
      await view.locator(row).hover();
      return view.locator(`${row} [title="${title}"]`).click({ timeout: 1000 }).then(() => true, () => false);
    }, title);
    for (const args of [['init', '-q', '-b', 'master'], ['config', 'user.email', 't@example.com'], ['config', 'user.name', 'T'], ['config', 'commit.gpgsign', 'false']]) git(...args);
    const lines = (change: Record<number, string> = {}) => Array.from({ length: 30 }, (_, i) => change[i + 1] ?? `ligne ${i + 1}`).join('\n') + '\n';
    const write = (text: string) => writeFileSync(join(root, 'texte.txt'), text);
    write(lines());
    git('add', '-A');
    git('commit', '-qm', 'départ');
    git('switch', '-qc', 'autre');
    write(lines({ 15: 'version autre' }));
    git('commit', '-qam', 'côté autre');
    git('switch', '-q', 'master');
    write(lines({ 3: 'début', 28: 'fin' }));
    const { page, errors, shot } = await launch(ctx, root);
    view = page.locator('.view:not([hidden])');
    await page.click('.activity [title="Git"]');

    // Un seul des deux blocs est indexé.
    await view.locator('.git-changes .row:has-text("texte.txt")').click();
    await page.click('.diff-tools [title="Bloc suivant"]');
    await page.waitForSelector('.diff-tools:has-text("Bloc 2 sur 2")');
    await shot('git-blocs');
    await page.click('text=Indexer ce bloc');
    await view.locator('text=Indexé (1)').waitFor();
    expect(git('diff', '--cached')).toContain('+fin');
    expect(git('diff', '--cached')).not.toContain('+début');
    await page.waitForSelector('.diff-tools:has-text("Bloc 1 sur 1")');
    await page.fill('textarea[placeholder^="Message"]', 'fin seulement');
    await view.locator('text=Valider 1 fichier(s)').click();
    await settled(() => git('log', '-1', '--format=%s') === 'fin seulement', 'commit du bloc');

    // Correction du dernier commit : le message revient dans la zone de saisie.
    await view.locator('.commit:has-text("fin seulement")').waitFor();
    await view.locator('text=Corriger le dernier commit').click();
    await until(async () => (await page.inputValue('textarea[placeholder^="Message"]')) === 'fin seulement', 'message repris');
    await page.fill('textarea[placeholder^="Message"]', 'fin corrigée');
    await view.locator('button:has-text("Corriger le commit")').click();
    await settled(() => git('log', '-1', '--format=%s') === 'fin corrigée' && git('rev-list', '--count', 'HEAD') === '2', 'commit corrigé');

    // Remise puis reprise.
    await view.locator('[title="Remiser les modifications"]').click();
    await page.fill('.pick input', 'de côté');
    await page.keyboard.press('Enter');
    await view.locator('.git-stashes .row:has-text("de côté")').waitFor();
    expect(git('--no-optional-locks', 'status', '--porcelain')).toBe('');
    await rowAction('.git-stashes .row', 'Reprendre et retirer de la liste');
    await settled(() => git('--no-optional-locks', 'status', '--porcelain') === 'M texte.txt' && git('stash', 'list') === '', 'remise reprise');
    await view.locator('button:has-text("Tout valider (1)")').waitFor();
    await page.fill('textarea[placeholder^="Message"]', 'début');
    await view.locator('button:has-text("Tout valider (1)")').click();
    await settled(() => git('log', '-1', '--format=%s') === 'début', 'tout valider');

    // Fusion, puis graphe et détail d'un commit.
    await view.locator('button.group:has-text("Branches")').click();
    await rowAction('.git-branches .row:has-text("autre")', 'Fusionner dans la branche actuelle');
    await settled(() => git('log', '-1', '--format=%p').split(' ').length === 2, 'fusion');
    await view.locator('.commit:has-text("côté autre")').click();
    await view.locator('.commit-detail .row:has-text("texte.txt")').click();
    await page.waitForSelector('.tab.active:has-text("texte.txt (")');
    expect(await view.locator('.commit .graph').count()).toBe(5);
    await shot('git-historique');

    // Conflit réglé depuis la vue.
    git('switch', '-qc', 'conflit', 'HEAD~1');
    write(lines({ 3: 'début', 15: 'version conflit', 28: 'fin' }));
    git('commit', '-qam', 'côté conflit');
    git('switch', '-q', 'master');
    await view.locator('[title="Actualiser"]').click();
    await rowAction('.git-branches .row:has-text("conflit")', 'Fusionner dans la branche actuelle');
    await view.locator('.notice:has-text("Fusion en cours")').waitFor();
    await shot('git-conflit');
    await rowAction('.git-conflicts .row', 'Prendre la version entrante');
    await view.locator('.notice:has-text("Tous les conflits sont réglés")').waitFor();
    await view.locator('.notice >> text=Continuer').click();
    await settled(() => git('--no-optional-locks', 'status', '--porcelain') === '' && git('log', '-1', '--format=%p').split(' ').length === 2, 'fusion terminée');
    expect(readFileSync(join(root, 'texte.txt'), 'utf8')).toBe(lines({ 3: 'début', 15: 'version conflit', 28: 'fin' }));

    // Premier envoi : l'adresse du dépôt distant est demandée.
    await view.locator('[title="Envoyer (push)"]').click();
    await page.fill('.pick input', remote);
    await page.keyboard.press('Enter');
    await until(() => sh(remote, 'git', 'for-each-ref', '--format=%(refname:short)').trim() === 'master', 'envoi');

    // Historique d'un fichier depuis l'explorateur.
    await page.click('.activity [title="Explorateur"]');
    await page.click('.view:not([hidden]) .row:has-text("app.py")', { button: 'right' });
    await page.click('.context-menu >> text=Historique Git');
    await view.locator('text=Historique : app.py').waitFor();
    await until(async () => (await view.locator('.commit').count()) === 1, 'historique du fichier');
    expect(await page.locator('.toast.error').allInnerTexts()).toEqual(['Des fichiers sont en conflit : réglez-les dans la section « Conflits ».'].slice(0, await page.locator('.toast.error').count()));
    expect(errors).toEqual([]);
  });

  test('menu Fichier : dossiers et fichiers récents', async (ctx) => {
    const [root, other] = [project(), project()];
    writeFileSync(join(other, 'a & b.txt'), 'autre dossier\n');
    const home = tempDir('triskell-home-');
    writeFileSync(join(home, 'state.json'), JSON.stringify({ trusted: [root, other], recent: [other, '/dossier/disparu'] }));
    const { app, page, errors } = await launch(ctx, root, { home });
    const list = (label: string) => app.evaluate(({ Menu }, l) => {
      const item = Menu.getApplicationMenu()!.items[0].submenu!.items.find((i) => i.label === l)!;
      return item.enabled ? item.submenu!.items.map((i) => i.label).filter(Boolean) : [];
    }, label);
    const click = (label: string, entry: string) => app.evaluate(({ Menu }, [l, e]) => Menu.getApplicationMenu()!.items[0].submenu!.items.find((i) => i.label === l)!.submenu!.items.find((i) => i.label === e)!.click(), [label, entry]);
    const CLEAR = 'Effacer cette liste';
    const short = (path: string) => path.replace(`${homedir()}/`, '~/');
    expect(await list('Dossiers récents')).toEqual([short(other), CLEAR]);
    expect(await list('Fichiers récents')).toEqual([]);
    await openFile(page, 'app.py');
    await openFile(page, 'main.go');
    await until(async () => (await list('Fichiers récents')).join() === `main.go,app.py,${CLEAR}`, 'fichiers récents');

    await click('Fichiers récents', 'app.py');
    await page.waitForSelector('.tab.active:has-text("app.py")');
    await page.evaluate(() => (window as any).__triskell.editors.editor.getModel().setValue('pas enregistré\n'));
    await click('Dossiers récents', short(other));
    await until(async () => (await list('Dossiers récents')).join() === `${short(root)},${CLEAR}`, 'autre dossier');
    await openFile(page, 'a & b.txt');
    await until(async () => (await list('Fichiers récents'))[0] === 'a && b.txt', 'nom avec &');
    // Un fichier de l'autre dossier : on y retourne, texte non enregistré compris.
    await click('Fichiers récents', `app.py — ${root.split('/').pop()}`);
    await page.waitForSelector('.tab.active.dirty:has-text("app.py")');
    expect(await value(page)).toBe('pas enregistré\n');
    expect(await list('Fichiers récents')).toContain(`a && b.txt — ${other.split('/').pop()}`);

    // Le retour dans le dossier finit par rouvrir le fichier, qui se réinscrit : effacer alors de nouveau.
    await until(async () => {
      for (const l of ['Fichiers récents', 'Dossiers récents']) if ((await list(l)).length) await click(l, CLEAR);
      const { recent, recentFiles } = JSON.parse(readFileSync(join(home, 'state.json'), 'utf8'));
      return !(await list('Fichiers récents')).length && !(await list('Dossiers récents')).length && recent.join() === root && !recentFiles.length;
    }, 'listes effacées');
    expect(errors).toEqual([]);
  });

  // Sous Windows, le faux git passerait par cmd, qui abîme les formats comme « %H » : l'historique ne se lirait plus.
  test.skipIf(WINDOWS)('Git : conflit annoncé même si la vue s’actualisait déjà', async (ctx) => {
    const root = project();
    const git = (...args: string[]) => sh(root, 'git', ...args).trim();
    const commit = (text: string, message: string) => (writeFileSync(join(root, 'texte.txt'), text), git('add', '-A'), git('commit', '-qm', message));
    for (const args of [['init', '-q', '-b', 'master'], ['config', 'user.email', 't@example.com'], ['config', 'user.name', 'T'], ['config', 'commit.gpgsign', 'false']]) git(...args);
    commit('départ\n', 'départ');
    git('switch', '-qc', 'autre');
    commit('droite\n', 'côté droit');
    git('switch', '-q', 'master');
    commit('gauche\n', 'côté gauche');
    // « git status » lit l'état, puis tarde à répondre : la fusion se termine pendant ce temps.
    const bin = tempDir('triskell-git-');
    script(join(bin, 'git'), `PATH=\${PATH#*:}\ncase " $* " in *' status '*) git "$@"; code=$?; sleep 1.5; exit $code ;; esac\nexec git "$@"`);
    const { page, errors } = await launch(ctx, root, { env: { PATH: `${bin}${delimiter}${process.env.PATH}` } });
    await page.click('.activity [title="Git"]');
    const view = page.locator('.view:not([hidden])');
    await view.locator('button.group:has-text("Branches")').click();
    const row = view.locator('.git-branches .row:has-text("autre")');
    await row.waitFor();
    await view.locator('[title="Actualiser"]').click();
    await row.hover();
    await row.locator('[title="Fusionner dans la branche actuelle"]').click();
    await page.waitForSelector('.toast.error');
    expect(await page.locator('.toast.error').allInnerTexts()).toEqual(['Des fichiers sont en conflit : réglez-les dans la section « Conflits ».']);
    await view.locator('.notice:has-text("Fusion en cours")').waitFor();
    expect(errors).toEqual([]);
  });

  test('Git : modifications en cours et envoi refusé, sans passer par un terminal', async (ctx) => {
    const root = small({ 'texte.txt': 'un\n', 'b.txt': 'b\n' });
    const [remote, other] = [tempDir('triskell-distant-'), join(tempDir('triskell-collegue-'), 'depot')];
    const git = (...args: string[]) => sh(root, 'git', ...args).trim();
    const them = (...args: string[]) => sh(other, 'git', ...args).trim();
    sh(remote, 'git', 'init', '-q', '--bare', '-b', 'master');
    const identity = [['config', 'user.email', 't@example.com'], ['config', 'user.name', 'T'], ['config', 'commit.gpgsign', 'false']];
    for (const args of [['init', '-q', '-b', 'master'], ...identity]) git(...args);
    git('add', '-A');
    git('commit', '-qm', 'départ');
    git('remote', 'add', 'origin', remote);
    git('push', '-qu', 'origin', 'master');
    git('switch', '-qc', 'autre');
    writeFileSync(join(root, 'texte.txt'), 'autre\n');
    git('commit', '-qam', 'autre');
    git('switch', '-q', 'master');
    sh(root, 'git', 'clone', '-q', remote, other);
    for (const args of identity) them(...args);
    writeFileSync(join(other, 'c.txt'), 'c\n');
    them('add', '-A');
    them('commit', '-qm', 'collègue');
    them('push', '-q');
    writeFileSync(join(root, 'texte.txt'), 'à moi\n');

    const { app, page, errors, shot } = await launch(ctx, root);
    const answer = (response: number) => app.evaluate(({ dialog }, r) => {
      dialog.showMessageBox = (async (...a: any[]) => ((globalThis as any).question = a.at(-1).message, { response: r, checkboxChecked: false })) as any;
    }, response);
    const question = () => app.evaluate(() => (globalThis as any).question as string | undefined);
    const branch = () => git('branch', '--show-current');
    await page.click('.activity [title="Git"]');
    const view = page.locator('.view:not([hidden])');
    await view.locator('button.group:has-text("Branches")').click();
    const row = view.locator('.git-branches .row:has-text("autre")');

    // Un simple clic ne change rien ; un refus non plus.
    await answer(1);
    await row.click();
    await row.dblclick();
    await until(async () => (await question())?.includes('empêchent de changer de branche'), 'question');
    expect([branch(), readFileSync(join(root, 'texte.txt'), 'utf8'), git('stash', 'list')]).toEqual(['master', 'à moi\n', '']);
    // Accepté : la même ligne change là-bas, le conflit est annoncé et la remise gardée.
    await answer(0);
    await row.hover();
    await shot('git-branches');
    await row.locator('[title="Passer sur cette branche"]').click();
    await page.waitForSelector('.toast.error:has-text("en conflit avec les nouveaux fichiers")');
    expect(branch()).toBe('autre');
    await view.locator('.git-conflicts .row:has-text("texte.txt")').waitFor();
    await view.locator('.git-stashes .row:has-text("Avant de passer sur autre")').waitFor();

    git('reset', '-q', '--hard');
    git('stash', 'drop', '-q');
    await view.locator('[title="Actualiser"]').click();
    await view.locator('.git-conflicts').waitFor({ state: 'detached' });
    writeFileSync(join(root, 'b.txt'), 'en cours\n');
    await view.locator('.git-branches .row:has-text("master")').first().focus();
    await page.keyboard.press('Enter');
    await until(() => branch() === 'master', 'retour au clavier, modification sans gêne gardée');

    // Le collègue a envoyé avant : rebaser, avec une modification en cours, puis envoyer.
    writeFileSync(join(root, 'texte.txt'), 'validé\n');
    git('commit', '-qm', 'à envoyer', 'texte.txt');
    await answer(2);
    await view.locator('[title="Envoyer (push)"]').click();
    await until(async () => (await question())?.includes('des commits que vous n’avez pas'), 'envoi refusé');
    expect(them('ls-remote', 'origin', 'master').split(/\s/)[0]).toBe(them('rev-parse', 'HEAD'));
    await app.evaluate(({ dialog }) => {
      dialog.showMessageBox = (async (...a: any[]) => ({ response: a.at(-1).message.includes('des commits que vous') ? 1 : 0, checkboxChecked: false })) as any;
    });
    await view.locator('[title="Envoyer (push)"]').click();
    await page.waitForSelector('.toast:has-text("Commits envoyés")');
    expect(git('log', '--format=%s', 'origin/master')).toBe('à envoyer\ncollègue\ndépart');
    expect([git('stash', 'list'), readFileSync(join(root, 'b.txt'), 'utf8')]).toEqual(['', 'en cours\n']);
    expect(errors).toEqual([]);
  });

  test('Git : arbre, lignes, ligne choisie, synchronisation en un bouton', async (ctx) => {
    const root = small({ 'a.txt': 'un\ndeux\n' });
    for (const d of ['src/main', 'docs/guide']) mkdirSync(join(root, d), { recursive: true });
    for (const f of ['src/main/x.txt', 'src/main/y.txt', 'docs/guide/lire.txt']) writeFileSync(join(root, f), 'un\n');
    const [remote, other] = [tempDir('triskell-distant-'), join(tempDir('triskell-collegue-'), 'depot')];
    const run = (at: string) => (...args: string[]) => sh(at, 'git', ...args).trim();
    const [git, them] = [run(root), run(other)];
    sh(remote, 'git', 'init', '-q', '--bare', '-b', 'master');
    const identity = [['config', 'user.email', 't@example.com'], ['config', 'user.name', 'T'], ['config', 'commit.gpgsign', 'false']];
    for (const args of [['init', '-q', '-b', 'master'], ...identity]) git(...args);
    git('add', '-A');
    git('commit', '-qm', 'départ');
    git('remote', 'add', 'origin', remote);
    for (const f of ['src/main/x.txt', 'src/main/y.txt']) writeFileSync(join(root, f), 'un\ndeux\ntrois\n');
    writeFileSync(join(root, 'a.txt'), 'un\n');

    const { page, errors, shot } = await launch(ctx, root);
    await page.click('.activity [title="Git"]');
    const view = page.locator('.view:not([hidden])');
    const sync = view.locator('button.sync');
    await sync.filter({ hasText: 'Publier la branche' }).click();
    await sync.filter({ hasText: /^Synchroniser$/ }).waitFor();
    expect(sh(remote, 'git', 'log', '--format=%s', 'master').trim()).toBe('départ');

    // En liste : lignes de chaque fichier, et boutons gardés sur la ligne choisie quand la souris est ailleurs.
    const changes = view.locator('.git-changes');
    const x = changes.locator('.row:has-text("x.txt")');
    await x.locator('.git-lines:has-text("+2")').waitFor();
    expect(await changes.locator('.row:has-text("a.txt") .git-lines').innerText()).toBe('−1');
    await x.click();
    await page.waitForSelector('.tab.active:has-text("x.txt")');
    await page.hover('.activity [title="Git"]');
    expect(await changes.locator('.row-actions:visible').count()).toBe(1);
    await x.locator('[title="Indexer"]').waitFor();

    // En arbre : replier, indexer un dossier. La relecture garde la ligne du clavier.
    await changes.locator('[title="Afficher en arbre"]').click();
    const dir = changes.locator('.row[title="src/main"]');
    expect(await changes.locator('.row').evaluateAll((rows) => rows.map((r) => (r as HTMLElement).dataset.key))).toEqual(['changes/src/main', 'changes:src/main/x.txt', 'changes:src/main/y.txt', 'changes:a.txt']);
    await shot('git-arbre');
    await dir.focus();
    await page.keyboard.press('Enter');
    await x.waitFor({ state: 'detached' });
    expect(await page.evaluate(() => (document.activeElement as HTMLElement).dataset.key)).toBe('changes/src/main');
    await page.keyboard.press('Enter');
    await x.waitFor();
    await dir.locator('[title="Indexer ce dossier"]').click();
    await view.locator('.git-staged .row[title="src/main"]').waitFor();
    expect(git('diff', '--cached', '--name-only')).toBe('src/main/x.txt\nsrc/main/y.txt');
    await page.reload();
    await page.waitForSelector('.workbench:not([hidden]) .tree .row');
    await page.click('.activity [title="Git"]');
    await view.locator('.git-staged [title="Afficher en liste"]').click();
    await view.locator('.git-staged .row:has-text("y.txt"):has-text("src/main")').waitFor();

    // Les deux côtés ont avancé : un clic récupère, puis envoie.
    sh(root, 'git', 'clone', '-q', remote, other);
    for (const args of identity) them(...args);
    writeFileSync(join(other, 'c.txt'), 'c\n');
    them('add', '-A');
    them('commit', '-qm', 'collègue');
    them('push', '-q');
    git('commit', '-qm', 'à moi');
    git('fetch', '-q');
    await view.locator('[title="Actualiser"]').click();
    await sync.filter({ hasText: 'Synchroniser ↓1 ↑1' }).waitFor();
    await shot('git-synchroniser');
    await sync.click();
    await page.waitForSelector('.toast:has-text("Commits envoyés")');
    await sync.filter({ hasText: /^Synchroniser$/ }).waitFor();
    expect(git('rev-parse', 'HEAD')).toBe(sh(remote, 'git', 'rev-parse', 'master').trim());
    expect(git('log', '--format=%s').split('\n')).toEqual(expect.arrayContaining(['à moi', 'collègue']));
    await sync.click();
    await page.waitForSelector('.toast:has-text("Branche à jour")');
    expect(errors).toEqual([]);
  });

  test('Git : lignes choisies, plusieurs fichiers, fichier suivant', async (ctx) => {
    const names = ['a.txt', 'b.txt', 'c.txt', 'd.txt'];
    const before = Array.from({ length: 6 }, (_, i) => `ligne ${i + 1}`);
    const root = small(Object.fromEntries(names.map((n) => [n, `${before.join('\n')}\n`])));
    const git = (...args: string[]) => sh(root, 'git', ...args).trim();
    for (const args of [['init', '-q', '-b', 'master'], ['config', 'user.email', 't@example.com'], ['config', 'user.name', 'T'], ['config', 'commit.gpgsign', 'false'], ['add', '-A'], ['commit', '-qm', 'départ']]) git(...args);
    for (const n of names) writeFileSync(join(root, n), 'ligne 1\nUN\nDEUX\nTROIS\nligne 5\nligne 6\n');
    writeFileSync(join(root, 'neuf.txt'), 'neuf\n');
    const { page, errors, shot } = await launch(ctx, root);
    await page.click('.activity [title="Git"]');
    const view = page.locator('.view:not([hidden])');
    const row = (name: string, part = 'changes') => view.locator(`.git-${part} .row:has-text("${name}")`);
    const tools = page.locator('.diff-tools');
    const active = (name: string) => page.waitForSelector(`.tab.active:has-text("${name}")`);
    const staged = () => git('diff', '--cached', '--name-only').split('\n').filter(Boolean).join(' ');
    const choose = (side: 'original' | 'modified', from: number, to: number) => page.evaluate(([side, from, to]) => {
      const { editors, monaco } = (window as any).__triskell;
      const editor = editors.focused.diffEditorAt(side);
      editor.focus();
      editor.setSelection(new monaco.Range(from, 1, to, editor.getModel().getLineMaxColumn(to)));
    }, [side, from, to] as const);

    // Une ligne sur trois, puis une autre depuis le côté d'origine, au clavier.
    await row('a.txt').click();
    await tools.locator('text=Bloc 1 sur 1').waitFor();
    await choose('modified', 3, 3);
    await shot('git-lignes');
    await tools.locator('button:has-text("Indexer les lignes choisies")').click();
    await until(() => git('show', ':a.txt') === 'ligne 1\nligne 2\nDEUX\nligne 4\nligne 5\nligne 6', 'une ligne indexée');
    await tools.locator('text=Bloc 1 sur 2').waitFor();
    await choose('original', 2, 2);
    await tools.locator('button:has-text("Indexer les lignes choisies")').waitFor();
    await page.keyboard.press('Control+F8');
    await until(() => git('show', ':a.txt') === 'ligne 1\nUN\nDEUX\nligne 4\nligne 5\nligne 6', 'ligne du côté d’origine indexée');
    await tools.locator('text=Bloc 1 sur 1').waitFor();
    // Sans ligne choisie, le bloc : plus rien à comparer, l'onglet se ferme.
    await page.keyboard.press('Control+F8');
    await until(() => staged() === 'a.txt' && git('diff', '--name-only') === 'b.txt\nc.txt\nd.txt', 'fichier entièrement indexé');
    await row('a.txt').waitFor({ state: 'detached' });

    // Le suivant part de celui qui vient d'être indexé ; l'onglet quitté se ferme.
    await page.keyboard.press('Control+F7');
    await active('b.txt');
    await page.keyboard.press('Control+F7');
    await active('c.txt');
    await until(async () => (await page.locator('.tab').count()) === 1, 'onglet quitté fermé');
    expect(await row('c.txt').getAttribute('class')).toContain('chosen');
    await page.keyboard.press('Control+Shift+F7');
    await active('b.txt');
    await page.keyboard.press('Control+Shift+F7');
    await active('neuf.txt');
    await tools.waitFor({ state: 'hidden' });

    // Plusieurs fichiers : Maj et Ctrl n'ouvrent rien, et le bouton d'une ligne vaut pour toutes.
    await row('b.txt').click();
    await active('b.txt');
    // Annuler des lignes réécrit le fichier, et la comparaison le suit.
    await choose('modified', 4, 4);
    await tools.locator('button:has-text("Annuler les lignes choisies")').click();
    await until(() => readFileSync(join(root, 'b.txt'), 'utf8') === 'ligne 1\nUN\nDEUX\nligne 4\nligne 5\nligne 6\n', 'ligne annulée dans le fichier');
    await until(async () => (await compared(page)).includes('DEUX\nligne 4'), 'ligne annulée à l’écran');
    await row('d.txt').click({ modifiers: ['Shift'] });
    await row('c.txt').click({ modifiers: ['Control'] });
    expect(await view.locator('.git-changes .row.chosen').evaluateAll((rows) => rows.map((r) => (r as HTMLElement).dataset.key))).toEqual(['changes:b.txt', 'changes:d.txt']);
    await active('b.txt');
    await shot('git-plusieurs');
    await row('d.txt').locator('[title="Indexer 2 fichier(s)"]').click();
    await until(() => staged() === 'a.txt b.txt d.txt', 'deux fichiers indexés');
    // Au clavier, puis par le menu : des fichiers des deux parties.
    await row('c.txt').focus();
    await page.keyboard.press('Space');
    await row('b.txt', 'staged').click({ modifiers: ['Control'] });
    await row('c.txt').click({ button: 'right' });
    await page.click('text=Désindexer 1 fichier(s)');
    await until(() => staged() === 'a.txt d.txt', 'fichier désindexé par le menu');
    await row('b.txt').click();
    await row('neuf.txt').click({ modifiers: ['Shift'] });
    await row('c.txt').click({ button: 'right' });
    await page.click('text=Annuler les modifications de 3 fichier(s)…');
    await until(() => git('status', '--porcelain') === 'M  a.txt\nM  d.txt', 'modifications annulées, fichier non suivi à la corbeille');
    expect(errors).toEqual([]);
  });

  test('Git : modifier dans la comparaison', async (ctx) => {
    const root = small({ 'a.txt': 'un\ndeux\ntrois\nquatre\ncinq\n' });
    const git = (...args: string[]) => sh(root, 'git', ...args).trim();
    for (const args of [['init', '-q', '-b', 'master'], ['config', 'user.email', 't@example.com'], ['config', 'user.name', 'T'], ['config', 'commit.gpgsign', 'false'], ['add', '-A'], ['commit', '-qm', 'départ']]) git(...args);
    const file = join(root, 'a.txt');
    const disk = () => readFileSync(file, 'utf8');
    writeFileSync(file, 'un\nDEUX\ntrois\nquatre\ncinq\n');
    const { page, errors, shot } = await launch(ctx, root);
    await page.click('.activity [title="Git"]');
    const row = (part: string) => page.locator(`.git-${part} .row:has-text("a.txt")`);
    const tools = page.locator('.diff-tools');
    const tab = page.locator('.tab:has-text("a.txt (modifications)")');
    const write = async (line: number, text: string) => {
      await page.evaluate((line) => {
        const editor = (window as any).__triskell.editors.focused.diffEditorAt('modified');
        editor.focus();
        editor.setPosition({ lineNumber: line, column: 1 });
      }, line);
      await page.keyboard.type(text);
    };
    await row('changes').click();
    await tools.locator('text=Bloc 1 sur 1').waitFor();
    await write(4, 'et ');
    await tools.locator('text=Modifications non enregistrées').waitFor();
    await page.waitForSelector('.tab.dirty:has-text("a.txt (modifications)")');
    await shot('git-modifier');
    // Rien ne s'indexe tant que Git ne voit pas le texte affiché.
    await page.keyboard.press('Control+F8');
    await page.waitForSelector('.toast:has-text("Enregistrez d’abord le fichier")');
    expect(git('diff', '--cached')).toBe('');
    await page.keyboard.press('Control+s');
    await until(() => disk() === 'un\nDEUX\ntrois\net quatre\ncinq\n', 'enregistré depuis la comparaison');
    await tools.locator('text=Bloc 2 sur 2').waitFor();
    // Le curseur n'a pas bougé : la frappe continue où elle était, et Ctrl+Z remonte avant l'enregistrement.
    await page.keyboard.type('puis ');
    expect(await compared(page)).toBe('un\nDEUX\ntrois\net puis quatre\ncinq\n');
    await tools.locator('button:has-text("Enregistrer pour indexer")').click();
    await tools.locator('button:has-text("Indexer ce bloc")').click();
    await until(() => git('show', ':a.txt') === 'un\ndeux\ntrois\net puis quatre\ncinq', 'bloc écrit sur place indexé');
    await tools.locator('text=Bloc 1 sur 1').waitFor();

    // Le même fichier dans son onglet : un seul texte, et fermer l'un ne demande rien tant que l'autre reste.
    await openFile(page, 'a.txt');
    await cursor(page, 5);
    await page.keyboard.type('et ');
    await tab.click();
    expect(await compared(page)).toBe('un\nDEUX\ntrois\net puis quatre\net cinq\n');
    await page.locator('.tab:has-text("a.txt"):not(:has-text("modifications")) [title="Fermer"]').click();
    await until(async () => (await page.locator('.tab').count()) === 1, 'onglet du fichier fermé');
    expect(disk()).not.toContain('et cinq');
    // Modifié ailleurs pendant ce temps : le texte écrit ici reste, même si Git n'a plus rien à comparer.
    git('add', '-A');
    await row('changes').waitFor({ state: 'detached' });
    await page.waitForTimeout(500);
    expect(await compared(page)).toContain('et cinq');

    // Texte non enregistré repris au lancement suivant, dans l'onglet du fichier.
    await page.waitForTimeout(1500);
    await page.reload();
    await page.waitForSelector('.tab.dirty:has-text("a.txt")');
    await until(async () => (await value(page)).includes('et cinq'), 'texte repris');
    await page.keyboard.press('Control+s');
    await until(() => disk().includes('et cinq'), 'texte repris enregistré');

    // Fermer la comparaison d'un texte non enregistré pose la question ; le premier bouton enregistre.
    await page.click('.activity [title="Git"]');
    await page.keyboard.press('Control+w');
    await row('changes').click();
    await tools.locator('text=Bloc 1 sur 1').waitFor();
    await write(1, 'zéro ');
    await tab.locator('[title="Fermer"]').click();
    await until(() => disk().startsWith('zéro un'), 'enregistré à la fermeture');
    await tab.waitFor({ state: 'detached' });
    // Ce qui est indexé se lit seulement.
    await row('staged').click();
    await page.waitForSelector('.tab.active:has-text("indexé")');
    await write(1, 'x');
    expect(await compared(page)).toBe('un\nDEUX\ntrois\net puis quatre\ncinq\n');
    expect(errors).toEqual([]);
  });

  test('explorateur : état Git des fichiers et des dossiers', async (ctx) => {
    const root = small({ 'a.txt': 'a\n', 'b.txt': 'b\n', 'parti.txt': 'x\n' });
    for (const d of ['src/main', 'propre']) mkdirSync(join(root, d), { recursive: true });
    for (const f of ['src/main/x.txt', 'propre/y.txt']) writeFileSync(join(root, f), 'un\n');
    const git = (...args: string[]) => sh(root, 'git', ...args).trim();
    for (const args of [['init', '-q', '-b', 'master'], ['config', 'user.email', 't@example.com'], ['config', 'user.name', 'T'], ['config', 'commit.gpgsign', 'false']]) git(...args);
    git('add', '-A');
    git('commit', '-qm', 'départ');
    writeFileSync(join(root, 'src/main/x.txt'), 'deux\n');
    writeFileSync(join(root, 'neuf.txt'), 'n\n');
    writeFileSync(join(root, 'b.txt'), 'indexé\n');
    git('add', 'b.txt');

    const { page, errors, shot } = await launch(ctx, root);
    const marks = () => page.evaluate(() => Object.fromEntries([...document.querySelectorAll<HTMLElement>('.tree .row')].map((r) => [r.dataset.title, r.dataset.mark ?? ''])));
    const shows = (expected: Record<string, string>, what: string) => until(async () => JSON.stringify(await marks()) === JSON.stringify(expected), what).catch(async (e) => {
      throw new Error(`${e.message} : ${JSON.stringify(await marks())}`);
    });
    await shows({ propre: '', src: '●', 'a.txt': '', 'b.txt': 'M', 'neuf.txt': '?', 'parti.txt': '' }, 'premier état');
    // Sans clic, ni déplacement du clavier.
    await page.locator('.tree .row[data-title="a.txt"]').focus();
    writeFileSync(join(root, 'a.txt'), 'changé\n');
    await shows({ propre: '', src: '●', 'a.txt': 'M', 'b.txt': 'M', 'neuf.txt': '?', 'parti.txt': '' }, 'fichier modifié');
    expect(await page.evaluate(() => (document.activeElement as HTMLElement).dataset.title)).toBe('a.txt');
    await page.click('.tree .row[data-title="src"]');
    await page.click('.tree .row[data-title="src/main"]');
    await shows({ propre: '', src: '●', 'src/main': '●', 'src/main/x.txt': 'M', 'a.txt': 'M', 'b.txt': 'M', 'neuf.txt': '?', 'parti.txt': '' }, 'dossiers ouverts');
    expect(await page.getAttribute('.tree .row[data-title="neuf.txt"]', 'title')).toBe('neuf.txt\nNon suivi');
    await shot('explorateur-git');

    // Seul un fichier retouché depuis l'index a une comparaison.
    await page.click('.tree .row[data-title="b.txt"]', { button: 'right' });
    await page.waitForSelector('.context-menu:has-text("Historique Git")');
    expect(await page.locator('.context-menu >> text=Voir les modifications').count()).toBe(0);
    await page.keyboard.press('Escape');
    await page.click('.tree .row[data-title="src/main/x.txt"]', { button: 'right' });
    await page.click('.context-menu >> text=Voir les modifications');
    await page.waitForSelector('.tab.active:has-text("x.txt (modifications)")');

    // Ignorés : en gris, contenu compris ; un nouveau .gitignore compte aussitôt.
    const grey = () => page.locator('.tree .row.ignored').evaluateAll((rows) => rows.map((r) => (r as HTMLElement).dataset.title));
    expect(await grey()).toEqual([]);
    mkdirSync(join(root, 'zone', 'sub'), { recursive: true });
    writeFileSync(join(root, 'zone', 'sub', 'z.txt'), '');
    writeFileSync(join(root, '.gitignore'), 'zone/\n*.txt\n');
    await until(async () => (await grey()).join() === 'zone,neuf.txt', 'dossier et fichier non suivi ignorés, pas les fichiers suivis');
    await page.click('.tree .row[data-title="zone"]');
    await page.click('.tree .row[data-title="zone/sub"]');
    await until(async () => (await grey()).join() === 'zone,zone/sub,zone/sub/z.txt,neuf.txt', 'contenu ignoré');
    expect(await page.getAttribute('.tree .row[data-title="zone"]', 'title')).toBe('zone\nIgnoré par Git');
    await shot('explorateur-ignores');
    rmSync(join(root, '.gitignore'));
    rmSync(join(root, 'zone'), { recursive: true });
    await until(async () => (await grey()).length === 0 && !('zone' in (await marks())), 'plus rien d’ignoré');

    // Indexé, puis validé plus tard dans un terminal : l'index ne change plus au moment du commit.
    git('add', '-A');
    await shows({ propre: '', src: '●', 'src/main': '●', 'src/main/x.txt': 'M', 'a.txt': 'M', 'b.txt': 'M', 'neuf.txt': 'A', 'parti.txt': '' }, 'tout indexé');
    await page.waitForTimeout(600);
    git('commit', '-qm', 'tout');
    await shows({ propre: '', src: '', 'src/main': '', 'src/main/x.txt': '', 'a.txt': '', 'b.txt': '', 'neuf.txt': '', 'parti.txt': '' }, 'tout validé');
    rmSync(join(root, 'src/main/x.txt'));
    await until(async () => (await marks())['src/main'] === '●', 'suppression visible sur le dossier');
    expect(errors).toEqual([]);
  });

  test('Git : conflit en trois volets', async (ctx) => {
    const root = project();
    const git = (...args: string[]) => sh(root, 'git', ...args).trim();
    const file = join(root, 'texte.txt');
    const lines = (change: Record<number, string | null> = {}) => Array.from({ length: 200 }, (_, i) => (i + 1 in change ? change[i + 1] : `ligne ${i + 1}`)).filter((l) => l !== null).join('\n') + '\n';
    const commit = (text: string, message: string) => (writeFileSync(file, text), git('add', '-A'), git('commit', '-qm', message));
    for (const args of [['init', '-q', '-b', 'master'], ['config', 'user.email', 't@example.com'], ['config', 'user.name', 'T'], ['config', 'commit.gpgsign', 'false']]) git(...args);
    commit(lines(), 'départ');
    git('switch', '-qc', 'autre');
    // Un ajout sans conflit en tête décale les lignes de droite.
    commit(`neuf 1\nneuf 2\n${lines({ 20: 'droite 20', 100: 'droite 100', 180: null })}`, 'côté droit');
    git('switch', '-q', 'master');
    commit(lines({ 20: 'gauche 20', 100: 'gauche 100', 180: 'gauche 180' }), 'côté gauche');
    expect(() => git('merge', 'autre')).toThrow();

    const { app, page, errors, shot } = await launch(ctx, root);
    await page.click('.activity [title="Git"]');
    await page.click('.git-conflicts .row:has-text("texte.txt")');
    const bar = page.locator('.merge-tools');
    const panes = page.locator('.merging .merge-pane');
    await bar.locator('text=Conflit 1 sur 3').waitFor();
    expect(await page.locator('.merge-title').allInnerTexts()).toEqual([expect.stringMatching(/^Votre version\s*HEAD$/), 'Résultat', expect.stringMatching(/^Version fusionnée\s*autre$/)]);
    for (const [i, text] of ['gauche 20', 'gauche 20', 'droite 20'].entries()) await panes.nth(i).locator(`.view-line:has-text("${text.replace(' ', '\u00a0')}")`).waitFor();
    await shot('conflit-trois-volets');

    // Bouton de la marge droite, puis barre d'outils ; les volets suivent le conflit suivant.
    await panes.nth(2).locator('.merge-take').first().click();
    await bar.locator('text=Conflit 1 sur 2').waitFor();
    for (const [i, text] of ['gauche 100', 'gauche 100', 'droite 100'].entries()) await panes.nth(i).locator(`.view-line:has-text("${text.replace(' ', '\u00a0')}")`).waitFor();
    const tops = await Promise.all([0, 2].map((i) => panes.nth(i).locator(`.view-line:has-text("${i ? 'droite' : 'gauche'}\u00a0100")`).boundingBox()));
    expect(Math.abs(tops[0]!.y - tops[1]!.y)).toBeLessThan(80);
    // Le texte et les numéros de ligne de chaque volet restent alignés.
    for (const i of [0, 1, 2]) {
      const [text, margin] = await panes.nth(i).evaluate((p) => ['.lines-content', '.margin'].map((q) => p.querySelector(q)!.getBoundingClientRect().top));
      expect(text).toBe(margin);
    }
    await shot('conflit-suivant');
    await bar.locator('text=Garder les deux').click();
    await bar.locator('text=Conflit 1 sur 1').waitFor();
    // Ctrl+Z rend le conflit.
    await page.evaluate(() => (window as any).__triskell.editors.editor.focus());
    await page.keyboard.press('Control+z');
    await bar.locator('text=sur 2').waitFor();
    await page.keyboard.press('Control+Shift+z');
    await bar.locator('text=Conflit 1 sur 1').waitFor();
    await bar.locator('text=Garder la droite').click();
    await bar.locator('text=Aucun conflit restant').waitFor();
    await shot('conflit-regle');
    await bar.locator('text=Marquer comme résolu').click();

    // Le fichier est enregistré, indexé, et reste ouvert seul.
    await page.waitForSelector('.notice:has-text("Tous les conflits sont réglés")');
    await page.waitForSelector('.merging', { state: 'detached' });
    await page.waitForSelector('.tab.active span:text-is("texte.txt")');
    const expected = `neuf 1\nneuf 2\n${lines({ 20: 'droite 20', 100: 'gauche 100\ndroite 100', 180: null })}`;
    expect(readFileSync(file, 'utf8')).toBe(expected);
    expect(git('--no-optional-locks', 'diff', '--name-only')).toBe('');

    // Autre conflit, réglé en dehors de Triskell puis abandonné : les volets suivent Git.
    git('commit', '-qm', 'fusion');
    git('switch', '-qc', 'encore', 'HEAD~1');
    commit(lines({ 20: 'encore 20' }), 'encore');
    expect(() => git('rebase', 'master')).toThrow();
    await page.click('.view:not([hidden]) [title="Actualiser"]');
    await page.click('.git-conflicts .row:has-text("texte.txt")');
    await page.locator('.merge-title:has-text("Branche d’arrivée")').waitFor();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1400, 800));
    await until(() => page.evaluate(() => innerWidth > 1300), 'fenêtre agrandie');
    await page.waitForTimeout(300);
    await shot('conflit-large');
    await bar.locator('text=Garder la gauche').click();
    git('rebase', '--abort');
    await page.click('.view:not([hidden]) [title="Actualiser"]');
    await page.waitForSelector('.merging', { state: 'detached' });
    // La retouche pas encore enregistrée n'est pas perdue.
    expect(await page.locator('.tab.dirty').count()).toBe(1);
    expect(errors).toEqual([]);
  });

  test('Git dans l’éditeur : marques de la marge, blame, commit d’une ligne', async (ctx) => {
    const root = project();
    const git = (...args: string[]) => sh(root, 'git', ...args).trim();
    for (const args of [['init', '-q'], ['config', 'user.email', 't@example.com'], ['config', 'user.name', 'Camille Auteur'], ['config', 'commit.gpgsign', 'false'], ['add', '-A'], ['commit', '-qm', 'départ']]) git(...args);
    writeFileSync(join(root, 'app.py'), FILES['app.py'].replace('import os', 'import sys'));
    git('commit', '-qam', 'change <b>import</b>');
    const { page, errors, shot } = await launch(ctx, root);
    await openFile(page, 'app.py');
    const marks = () => page.evaluate(() => ((window as any).__triskell.editors.editor.getModel().getAllDecorations() as any[])
      .flatMap((d) => /git-(added|modified|deleted)/.exec(d.options.linesDecorationsClassName ?? '')?.[1] ?? []).sort() as string[]);
    const edit = (text: string) => page.evaluate((t) => {
      const { editor } = (window as any).__triskell.editors;
      editor.getModel().pushEditOperations([], [{ range: editor.getModel().getFullModelRange(), text: t }], () => null);
    }, text);
    const saved = await value(page);

    // Auteur de la ligne courante, sans toucher au texte.
    await cursor(page, 1);
    const inline = async () => (await page.locator('.blame-inline').allTextContents()).join('').replaceAll('\u00a0', ' ').trim();
    await until(async () => (await inline()) === 'Camille Auteur, à l’instant · change <b>import</b>', 'auteur de la ligne 1');
    await cursor(page, 4);
    await until(async () => (await inline()) === 'Camille Auteur, à l’instant · départ', 'auteur de la ligne 4');
    expect(await value(page)).toBe(saved);
    expect(await marks()).toEqual([]);

    // Les marques suivent la frappe, avant tout enregistrement.
    const lines = saved.split('\n');
    const next = [...lines];
    next[0] = 'import json';
    next.splice(6, 1); // une ligne vide supprimée
    next.push('neuf = 1');
    await edit(next.join('\n'));
    await until(async () => (await marks()).join() === 'added,deleted,modified', 'trois sortes de marques').catch(async (e) => {
      throw new Error(`${e.message} : ${await marks()}`);
    });
    await cursor(page, 1);
    await until(async () => (await inline()) === 'Pas encore validé', 'ligne modifiée');
    await page.keyboard.press('Alt+F5');
    expect(await page.evaluate(() => (window as any).__triskell.editors.editor.getPosition().lineNumber)).toBe(7);
    await page.evaluate(() => (window as any).__triskell.runCommand('git.blameColumn'));
    await page.waitForSelector('.blame-column:has-text("Camille")');
    await shot('git-marge');
    // Une colonne à part : rien dans le texte affiché, ni par-dessus.
    expect((await page.locator('.view-line:not(:has(.blame-inline))').allTextContents()).join()).not.toContain('Camille');
    const [column, code] = [(await page.locator('.blame').first().boundingBox())!, (await page.locator('.editor-host').first().boundingBox())!];
    expect(column.width).toBeGreaterThan(100);
    expect(column.x + column.width).toBeLessThanOrEqual(code.x + 1);
    // Une ligne ajoutée pousse les auteurs avec le code, sans attendre Git. Un repli aussi.
    const at = (line: number) => page.evaluate((l) => {
      const { editor } = (window as any).__triskell.editors;
      const y = editor.getDomNode().getBoundingClientRect().top + editor.getTopForLineNumber(l) - editor.getScrollTop() + 5;
      const cell = [...document.querySelectorAll('.blame-column')].find((c) => c.getBoundingClientRect().top <= y && c.getBoundingClientRect().bottom > y);
      return cell?.querySelector('.blame-author')?.textContent ?? '';
    }, line);
    await page.evaluate(() => (window as any).__triskell.editors.editor.setScrollTop(0));
    await until(async () => (await at(1)) === 'Non validé' && (await at(2)) === 'Camille Auteur', 'auteurs en face de leurs lignes');
    expect(await page.evaluate(() => {
      const { editor } = (window as any).__triskell.editors;
      editor.pushUndoStop();
      editor.executeEdits('test', [{ range: { startLineNumber: 2, startColumn: 1, endLineNumber: 2, endColumn: 1 }, text: '# a\n# b\n' }]);
      const top = (l: number) => editor.getTopForLineNumber(l) - editor.getTopForLineNumber(1);
      const from = document.querySelector('.blame')!.getBoundingClientRect().top;
      const camille = [...document.querySelectorAll('.blame-column')].find((c) => c.textContent!.includes('Camille'))!;
      return Math.round(camille.getBoundingClientRect().top - from) - top(4);
    })).toBe(0);
    // L'annulation ramène le curseur à l'écran : dans une petite fenêtre, la ligne 1 en sort.
    await page.evaluate(() => {
      const { editor } = (window as any).__triskell.editors;
      editor.trigger('test', 'undo', null);
      editor.setScrollTop(0, 1);
    });
    await until(async () => (await at(1)) === 'Non validé' && (await at(2)) === 'Camille Auteur', 'ajout annulé');
    // Partie repliée : toujours en face, sans répéter l'auteur.
    await page.evaluate(() => (window as any).__triskell.editors.editor.trigger('test', 'editor.foldAll', null));
    await until(() => page.evaluate(() => {
      const { editor } = (window as any).__triskell.editors;
      const last = [...document.querySelectorAll('.blame-column')].at(-1)!.getBoundingClientRect();
      return editor.getVisibleRanges().length > 1 && Math.abs(last.top - document.querySelector('.blame')!.getBoundingClientRect().top + editor.getScrollTop() - editor.getTopForLineNumber(10)) < 1;
    }), 'auteurs et partie repliée');
    expect(await page.locator('.blame-column:has-text("Camille")').count()).toBe(1);
    await page.evaluate(() => (window as any).__triskell.editors.editor.trigger('test', 'editor.unfoldAll', null));
    // L'identifiant ouvre le commit et ce qu'il a changé dans ce fichier, à la ligne d'origine ; la ligne modifiée n'en a pas.
    const first = git('rev-list', '--max-parents=0', 'HEAD').slice(0, 7);
    await until(async () => [...new Set(await page.locator('.blame-commit').allTextContents())].join() === first, 'identifiants');
    // Petite fenêtre, comme sous Linux : la première ligne marquée peut être à moitié sortie par le haut.
    await page.evaluate(() => (window as any).__triskell.editors.editor.setScrollTop(0));
    await page.locator('.blame-commit').first().click();
    await page.waitForSelector(`.tab.active:has-text("app.py (${first})")`);
    await page.locator('.git-pinned .commit-detail:has-text("départ")').waitFor();
    expect(await compared(page)).toBe(FILES['app.py']);
    expect(await page.evaluate(() => {
      const { editors } = (window as any).__triskell;
      return editors.diffLine(editors.focused.active.key);
    })).toBe(2);
    await shot('git-commit-ligne');
    await page.locator('.tab', { hasText: /^\s*app\.py\s*$/ }).click();
    await page.evaluate(() => (window as any).__triskell.runCommand('git.blameColumn'));
    await until(async () => (await page.locator('.blame-column').count()) === 0, 'colonne masquée');

    // Un clic sur la marque ouvre la comparaison ; indexer efface les marques.
    await page.keyboard.press('Control+s');
    await page.evaluate(() => (window as any).__triskell.editors.editor.revealLine(1));
    await page.locator('.git-mark.git-modified').click();
    await page.waitForSelector('.diff-tools:has-text("Bloc 1 sur 3")');
    git('add', '-A');
    await openFile(page, 'app.py');
    await until(async () => (await marks()).length === 0, 'marques effacées');

    await cursor(page, 4);
    await page.waitForSelector('.blame-inline');
    await page.evaluate(() => (window as any).__triskell.runCommand('git.lineCommit'));
    await page.locator('.git-pinned .commit-detail:has-text("départ")').waitFor();
    expect(await page.locator('.git-pinned .commit-detail .row').count()).toBe(Object.keys(FILES).length);

    // Un fichier non suivi n'a ni marque ni auteur.
    writeFileSync(join(root, 'neuf.py'), 'x = 1\n');
    await page.evaluate((p) => (window as any).__triskell.editors.open(p), join(root, 'neuf.py'));
    await page.waitForSelector('.tab.active:has-text("neuf.py")');
    await page.waitForTimeout(500);
    expect([await marks(), await page.locator('.blame-inline').count()]).toEqual([[], 0]);
    expect(errors).toEqual([]);
  });

  test('Git, tests, recherche et outils', async (ctx) => {
    const root = project();
    for (const args of [['init', '-q'], ['config', 'user.email', 't@example.com'], ['config', 'user.name', 'T'], ['config', 'commit.gpgsign', 'false'], ['add', '-A'], ['commit', '-qm', 'départ']]) sh(root, 'git', ...args);
    const { page, errors, shot } = await launch(ctx, root, { theme: 'light' });
    writeFileSync(join(root, 'main.go'), `${readFileSync(join(root, 'main.go'), 'utf8')}// fin\n`);
    await page.click('.activity [title="Git"]');
    await page.click('.view:not([hidden]) .row:has-text("main.go")');
    await page.waitForSelector('.tab.active:has-text("modifications")');
    await shot('git-diff-clair');
    await page.hover('.view:not([hidden]) .row:has-text("main.go")');
    await page.click('.view:not([hidden]) .row:has-text("main.go") [title="Indexer"]');
    await page.waitForSelector('text=Indexé (1)');
    await page.fill('textarea[placeholder^="Message"]', 'ajoute un commentaire');
    await page.click('text=Valider 1 fichier(s)');
    await until(() => sh(root, 'git', 'log', '-1', '--format=%s').trim() === 'ajoute un commentaire', 'commit');
    await page.click('.activity [title="Tests"]');
    await page.waitForSelector('.test:has-text("TestAdd")');
    if (DEBUG_PYTHON === '/usr/bin/python3') await page.waitForSelector('.hint:has-text("pytest")');
    await page.hover('.test:has-text("TestAdd")');
    await page.click('.test:has-text("TestAdd") [title="Lancer"]');
    await page.waitForSelector('.test:has-text("TestAdd") .t-passed');
    if (PERL) {
      await page.hover('.test:has-text("bad.t")');
      await page.click('.test:has-text("bad.t") [title="Lancer"]');
      await page.waitForSelector('.test:has-text("bad.t") .t-failed');
      await page.click('.test:has-text("bad.t")');
      await page.waitForSelector('.output:has-text("faux")');
    }
    await shot('tests-clair');
    await page.click('.activity [title^="Recherche"]');
    await page.fill('input[type=search]', 'package');
    await page.press('input[type=search]', 'Enter');
    await page.waitForSelector('.search-file:has-text("Late.pm")');
    await page.click('.activity [title="Outils de langage"]');
    await page.waitForSelector('.tool:has-text("Delve")');
    await shot('outils-clair');
    expect(errors).toEqual([]);
  });

  test('boutons au-dessus des tests : là même si l’éditeur perd le focus dès l’ouverture', async (ctx) => {
    const root = project();
    const { page, errors } = await launch(ctx, root);
    await openFile(page, 'main.go');
    // Ouvrir puis cliquer ailleurs aussitôt : Monaco abandonne alors les boutons qu'il allait demander.
    await page.evaluate(async (p) => {
      await (window as any).__triskell.editors.open(p);
      (document.activeElement as HTMLElement).blur();
    }, join(root, 'main_test.go'));
    await until(async () => (await page.locator('.codelens-decoration a').filter({ hasText: 'Déboguer' }).count()) === 4, 'boutons');
    expect(errors).toEqual([]);
  });

  test('boutons au-dessus des tests : fichiers désignés par la configuration de pytest', async (ctx) => {
    const root = project();
    mkdirSync(join(root, 'tests', 'api'), { recursive: true });
    writeFileSync(join(root, 'setup.cfg'), '[tool:pytest]\npython_files = tests/*/*.py\n');
    writeFileSync(join(root, 'tests', 'api', 'admin.py'), 'class TestPorte:\n    def test_ferme(self):\n        assert True\n');
    const { page, errors } = await launch(ctx, root);
    const count = () => page.locator('.codelens-decoration a').filter({ hasText: 'Déboguer' }).count();
    await openFile(page, 'admin.py');
    // La classe est en première ligne, comme le fichier : leurs boutons se suivent.
    await until(async () => (await count()) === 3, 'boutons');
    // Le réglage change : les boutons suivent, sans rouvrir le fichier.
    writeFileSync(join(root, 'setup.cfg'), '[tool:pytest]\npython_files = autre_*.py\n');
    await until(async () => (await count()) === 0, 'boutons retirés');
    writeFileSync(join(root, 'setup.cfg'), '[tool:pytest]\npython_files = admin.py\n');
    await until(async () => (await count()) === 3, 'boutons revenus');
    // Le fichier de pytest 9 passe avant setup.cfg.
    writeFileSync(join(root, 'pytest.toml'), '[pytest]\npython_files = ["autre_*.py"]\n');
    await until(async () => (await count()) === 0, 'pytest.toml suivi');
    rmSync(join(root, 'pytest.toml'));
    await until(async () => (await count()) === 3, 'retour à setup.cfg');
    expect(errors).toEqual([]);
  });

  test('boutons au-dessus des tests : lancer, échec, test récent, débogage, couverture', async (ctx) => {
    const root = project();
    const { page, errors, shot } = await launch(ctx, root);
    const lens = (text: string) => page.locator('.codelens-decoration a').filter({ hasText: text });
    await openFile(page, 'main.go');
    expect(await lens('Lancer').count()).toBe(0);
    await openFile(page, 'main_test.go');
    await page.waitForSelector('.codelens-decoration a:has-text("Lancer le paquet")');
    await until(async () => (await lens('Déboguer').count()) === 4, 'boutons');
    const reveal = (line: number) => page.evaluate((l) => (window as any).__triskell.editors.editor.revealLineInCenter(l, 1), line);
    // Du haut en bas : paquet, TestAdd, TestBad, TestSkip.
    await lens('Lancer').nth(1).click();
    await lens('Réussi').waitFor();
    expect(await page.locator('.output').isVisible()).toBe(false);
    await reveal(11);
    await lens('Lancer').nth(2).click();
    await lens('En échec').waitFor();
    await page.waitForSelector('.output:has-text("échec voulu")');
    await shot('boutons-tests');
    // Un test pas encore enregistré, lancé au clavier.
    await page.evaluate(() => {
      const m = (window as any).__triskell.editors.editor.getModel();
      m.pushEditOperations([], [{ range: { startLineNumber: 4, startColumn: 1, endLineNumber: 4, endColumn: 1 }, text: 'func TestNeuf(t *testing.T) {\n\tt.Log("tout neuf")\n}\n\n' }], () => null);
    });
    await cursor(page, 5);
    await reveal(6);
    await page.keyboard.press('Control+F10');
    await until(async () => (await lens('Réussi').count()) === 2, 'test récent');
    expect(readFileSync(join(root, 'main_test.go'), 'utf8')).toContain('TestNeuf');
    // L'ordre des boutons dans la page n'est pas celui du texte : le plus haut est celui du nouveau test.
    const boxes = await Promise.all((await lens('Réussi').all()).map(async (l) => ({ l, y: (await l.boundingBox())?.y ?? Infinity })));
    await boxes.sort((a, b) => a.y - b.y)[0].l.click();
    await page.waitForSelector('.output:has-text("tout neuf")');
    // Débogage d'un fichier Perl jusqu'à un point d'arrêt, puis couverture.
    if (PERL) {
      await openFile(page, 'calc.t');
      await cursor(page, 5);
      await page.keyboard.press('F9');
      await lens('Déboguer').click();
      await page.waitForSelector('.debug-line');
      await page.keyboard.press('F5');
      await page.waitForFunction(() => !document.body.classList.contains('debugging'));
      await lens('Couverture').click();
      await page.waitForSelector('.codelens-decoration a:has-text("Réussi")');
    }
    await page.click('.activity [title="Tests"]');
    if (PERL) await page.waitForSelector('.coverage .row:has-text("Calc.pm")');
    await page.waitForSelector('.test:has-text("TestNeuf")');
    expect(errors).toEqual([]);
  });

  test('symboles du projet : saisie, texte non enregistré, aucun résultat, dossier non approuvé', async (ctx) => {
    const root = project();
    const { page, errors, shot } = await launch(ctx, root, { trusted: false });
    const search = async (text: string) => {
      await page.keyboard.press('Control+t');
      // Saisie sans attendre la liste : rien ne doit aller dans l'éditeur.
      await page.keyboard.type(text);
    };
    const at = () => page.evaluate(() => {
      const { editors } = (window as any).__triskell;
      const p = editors.editor.getPosition();
      return `${editors.path.split('/').pop()} ${p.lineNumber}:${p.column}`;
    });
    await openFile(page, 'main.go');
    await search('calc.add');
    await page.waitForSelector('.pick-item.active:has-text("Calc.pm:5")');
    await shot('symboles');
    await page.keyboard.press('Enter');
    await until(async () => (await at()) === 'Calc.pm 5:5', 'fonction Perl');
    await search('Calc::add');
    await page.waitForSelector('.pick-item.active:has-text("Calc.pm:5")');
    await page.keyboard.press('Escape');
    // Le nom exact passe devant, même en Go ; la liste suit le texte affiché.
    await openFile(page, 'main.go');
    await page.evaluate(() => (window as any).__triskell.editors.editor.getModel().setValue('package main\n\n\nfunc ServeurHttp() {}\n'));
    await search('sh');
    await page.waitForSelector('.pick-item:has-text("ServeurHttp")');
    await page.keyboard.press('Escape');
    await search('serveurhttp');
    await page.waitForSelector('.pick-item.active:has-text("main.go:4")');
    await page.keyboard.press('Enter');
    await until(async () => (await at()) === 'main.go 4:6', 'fonction pas encore enregistrée');
    await search('zzzz');
    await page.waitForSelector('.pick :text("Aucun résultat")');
    await page.keyboard.press('Enter');
    expect(await page.locator('.overlay').count()).toBe(0);
    expect(await value(page)).toBe('package main\n\n\nfunc ServeurHttp() {}\n');
    expect(errors).toEqual([]);
  });

  test('commande de test des réglages : un test, tous, arrêt, sortie inconnue', async (ctx) => {
    const root = project();
    mkdirSync(join(root, '.triskell'));
    // Comme un script d'équipe : d'autres étapes, un terminal, et refus de tout sauf un dossier.
    writeFileSync(join(root, 'outil.sh'), `#!/bin/sh
echo "$@" >> appels
[ -t 0 ] && echo "Préparation"
[ -e lent ] && { touch pret; sleep 60; }
[ -e refus ] && { echo "usage: outil"; exit 0; }
exec go test -v "$@"
`, { mode: 0o755 });
    writeFileSync(join(root, '.triskell', 'settings.json'), JSON.stringify({ testCommands: { go: { command: "./outil.sh -run='^{TestName}$' ./{Dir}", all: './outil.sh ./...' } } }));
    const { page, errors, shot } = await launch(ctx, root);
    const lens = (text: string) => page.locator('.codelens-decoration a').filter({ hasText: text });
    const calls = () => readFileSync(join(root, 'appels'), 'utf8').trim().split('\n');
    await openFile(page, 'main_test.go');
    await until(async () => (await lens('Déboguer').count()) === 4, 'boutons');
    await cursor(page, 5);
    await page.keyboard.press('Control+F10');
    await lens('Réussi').waitFor();
    expect(calls()).toEqual(['-run=^TestAdd$ ./.']);
    await page.waitForSelector('.term .xterm-rows:has-text("Préparation")');
    // Le clavier reste à l'éditeur.
    expect(await page.evaluate(() => !!document.activeElement?.closest('.editor-area'))).toBe(true);
    await shot('commande-test');

    await page.click('.activity [title="Tests"]');
    await page.waitForSelector('.test:has-text("TestBad")');
    await page.evaluate(() => (window as any).__triskell.runCommand('test.all'));
    for (const [name, icon] of [['TestAdd', 'pass'], ['TestBad', 'error'], ['TestSkip', 'debug-step-over'], ...(PERL ? [['calc.t', 'pass']] : [])]) await page.waitForSelector(`.test:has-text("${name}") .codicon-${icon}`, { timeout: patience(20_000) });
    expect(calls().slice(1)).toEqual(['./...']);
    await page.click('.test:has-text("TestBad")');
    await page.waitForSelector('.output:has-text("échec voulu")');

    writeFileSync(join(root, 'lent'), '');
    await cursor(page, 5);
    await page.keyboard.press('Control+F10');
    await until(() => existsSync(join(root, 'pret')), 'commande lancée');
    await page.waitForSelector('.test:has-text("TestAdd") .codicon-loading');
    await page.click('.view:not([hidden]) [title="Arrêter"]');
    await page.waitForSelector('.test:has-text("TestAdd") .codicon-circle-outline');
    await page.waitForSelector('.xterm-rows:has-text("Arrêtée après")');
    rmSync(join(root, 'lent'));

    writeFileSync(join(root, 'refus'), '');
    await page.click('[title="Relancer la tâche"]');
    await page.waitForSelector('.toast.error:has-text("Aucun résultat de test reconnu")');
    await page.waitForSelector('.test:has-text("TestAdd") .codicon-circle-outline');
    expect(errors).toEqual([]);
  });
  test.skipIf(!has('dlv'))('commande de test : débogage dans un « conteneur », points d’arrêt ajoutés en route, couverture', async (ctx) => {
    const root = project();
    mkdirSync(join(root, '.triskell'));
    const code = 'package main\n\nimport (\n\t"fmt"\n\t"time"\n)\n\nfunc Add(a, b int) int {\n\tsum := a + b\n\treturn sum\n}\n\nvar tours int\n\nfunc tour() {\n\ttours++\n\ttime.Sleep(20 * time.Millisecond)\n}\n\nfunc main() { fmt.Println(Add(2, 3)) }\n';
    writeFileSync(join(root, 'main.go'), code);
    writeFileSync(join(root, 'long_test.go'), 'package main\n\nimport "testing"\n\nfunc TestLong(t *testing.T) {\n\tAdd(1, 2)\n\tfor tours < 1000 {\n\t\ttour()\n\t}\n}\n');
    // Comme dans un conteneur : le projet y a un autre chemin.
    const inside = join(tempDir('triskell-conteneur-'), 'go', 'src', 'exemple');
    const dlv = resolveTool('dlv', DEFAULTS, null);
    writeFileSync(join(root, 'deboguer.sh'), `#!/bin/sh
echo "Préparation"
[ -e refus ] && { echo "image absente"; exit 3; }
[ -e lent ] && { touch pret; sleep 60; }
rm -rf ${inside}; mkdir -p ${inside}; cp -r go.mod *.go ${inside}; cd ${inside}
exec ${dlv} test --headless --listen=127.0.0.1:$1 --api-version=2 "./$2" -- -test.v -test.run="$3"
`, { mode: 0o755 });
    writeFileSync(join(root, '.triskell', 'settings.json'), JSON.stringify({ testCommands: { go: { command: 'exit 9', debug: "./deboguer.sh {Port} {Dir} '^{TestName}$'", coverage: "go test -v -coverprofile={Profile} -run '^{TestName}$' ./{Dir}" } } }));
    const { page, errors, shot } = await launch(ctx, root);
    const lens = (text: string) => page.locator('.codelens-decoration a').filter({ hasText: text });
    const stopLine = () => page.evaluate(() => {
      const { editors } = (window as any).__triskell;
      return `${editors.path.split('/').pop()}:${editors.editor.getPosition().lineNumber}`;
    });
    const debugging = (on: boolean) => page.waitForSelector(on ? 'body.debugging' : 'body:not(.debugging)', { timeout: patience(20_000) });
    await openFile(page, 'main.go');
    await cursor(page, 9);
    await page.keyboard.press('F9');
    await openFile(page, 'long_test.go');
    await lens('Déboguer').last().click();
    await page.waitForSelector('.debug-line', { timeout: patience(40_000) });
    // Le fichier ouvert est celui du projet, pas celui du conteneur.
    expect(await stopLine()).toBe('main.go:9');
    expect(await page.evaluate(() => (window as any).__triskell.editors.path)).toBe(join(root, 'main.go'));
    await page.waitForSelector('.variable:has-text("a"):has-text("1")');
    await shot('commande-debug');
    // Ajouté pendant que le test tourne.
    await page.keyboard.press('F5');
    await page.waitForSelector('.debug-line', { state: 'detached' });
    await cursor(page, 16);
    await page.keyboard.press('F9');
    await page.waitForSelector('.debug-line', { timeout: patience(15_000) });
    expect(await stopLine()).toBe('main.go:16');
    // Retiré, le test va au bout ; ou bien on arrête : la commande finit avec la session.
    await page.keyboard.press('Shift+F5');
    await debugging(false);
    await page.waitForFunction(() => /Terminée|Échec|Arrêtée/.test([...document.querySelectorAll('.term .xterm-rows')].map((e) => e.textContent).join('')), null, { timeout: patience(10_000) });

    // Annulé avant que Delve soit prêt.
    writeFileSync(join(root, 'lent'), '');
    await openFile(page, 'long_test.go');
    await lens('Déboguer').last().click();
    await until(() => existsSync(join(root, 'pret')), 'commande lancée');
    await page.keyboard.press('Shift+F5');
    await debugging(false);
    rmSync(join(root, 'lent'));
    // La commande échoue avant Delve.
    writeFileSync(join(root, 'refus'), '');
    await lens('Déboguer').last().click();
    await page.waitForSelector('.toast.error:has-text("sans que Delve attende")', { timeout: patience(15_000) });
    await debugging(false);

    await openFile(page, 'main_test.go');
    await cursor(page, 5);
    await lens('Couverture').nth(1).click();
    await page.click('.activity [title="Tests"]');
    await page.waitForSelector('.coverage .row:has-text("main.go")', { timeout: patience(20_000) });
    await page.waitForSelector('.term .xterm-rows:has-text("-coverprofile")', { state: 'attached' });
    expect(errors).toEqual([]);
  });

  test('assistant des commandes de test : propositions, réglages écrits, lanceur annoncé', async (ctx) => {
    const root = project();
    const bin = tempDir('triskell-scripts-');
    // Script d'équipe ; « go test » fait le travail.
    writeFileSync(join(bin, 'mes_tests.sh'), '#!/bin/sh\nfor a; do case $a in --run=*) r=${a#--run=};; esac; done\necho "SCRIPT $RAPIDE $*"\nexec go test -v -run "$r" "./$a"\n', { mode: 0o755 });
    mkdirSync(join(root, '.triskell'));
    const file = join(root, '.triskell', 'settings.json');
    writeFileSync(file, JSON.stringify({ tabSize: 2, testTemplates: { Equipe: { go: { command: 'mes_tests.sh {Dir}', debug: 'mes_tests.sh {Port}' } } }, testCommands: { go: { command: 'exit 7 # {Dir}', remote: true } } }));
    const { page, errors, shot, home } = await launch(ctx, root, { env: { PATH: `${bin}${delimiter}${process.env.PATH}` } });
    const runner = page.locator('.runners button', { hasText: 'Go' });
    await page.click('.activity [title="Tests"]');
    await runner.waitFor();
    expect(await runner.innerText()).toBe('Go : exit ; débogage : lanceur intégré ; couverture : lanceur intégré');
    await runner.click();
    const dialog = page.locator('.test-setup');
    const area = (label: string) => dialog.locator('label', { hasText: label }).locator('textarea');
    expect(await area('Lancer un test').inputValue()).toBe('exit 7 # {Dir}');
    // Une commande incomplète ne s'enregistre pas.
    await area('Déboguer').fill('dlv test');
    await dialog.locator('text=Il manque {Port}').waitFor();
    expect(await dialog.locator('button[type=submit]').isDisabled()).toBe(true);
    await area('Déboguer').fill('');
    // Seules les cases vides sont remplies.
    const fill = dialog.locator('button:has-text("Remplir les cases vides")');
    await fill.click();
    expect(await area('Lancer un test').inputValue()).toBe('exit 7 # {Dir}');
    expect(await area('Déboguer').inputValue()).toBe('mes_tests.sh {Port}');
    expect(await area('Lancer tous').inputValue()).toBe('');
    await area('Déboguer').fill('');
    await dialog.locator('select[aria-label="Modèle de commandes"]').selectOption({ label: 'Commandes habituelles' });
    await fill.click();
    expect(await area('Déboguer').inputValue()).toContain('dlv test ./{Dir} --headless --listen=127.0.0.1:{Port}');
    expect(await area('Couverture d’un test').inputValue()).toContain('{Profile}');
    await shot('assistant-tests');
    await area('Lancer un test').fill("RAPIDE=yes mes_tests.sh\n --run='^{TestName}$' {Dir}");
    await dialog.locator('button[type=submit]').click();
    await dialog.waitFor({ state: 'detached' });
    await until(async () => (await runner.innerText()) === 'Go : mes_tests.sh ; débogage : dlv ; couverture : go', 'lanceur annoncé');
    const saved = JSON.parse(readFileSync(file, 'utf8'));
    expect(saved).toMatchObject({ tabSize: 2, testCommands: { go: { command: "RAPIDE=yes mes_tests.sh --run='^{TestName}$' {Dir}", remote: true } } });
    await shot('assistant-lanceurs');

    // Le réglage sert aussitôt.
    await openFile(page, 'main_test.go');
    await cursor(page, 5);
    await page.keyboard.press('Control+F10');
    await page.locator('.codelens-decoration a').filter({ hasText: 'Réussi' }).waitFor({ timeout: patience(30_000) });
    expect((await page.locator('.term:not([hidden]) .xterm-rows').innerText()).replace(/\s+/g, ' ')).toContain('SCRIPT yes --run=^TestAdd$ .');

    // Tout vider : lanceur intégré.
    await page.evaluate(() => (window as any).__triskell.runCommand('test.configure'));
    await dialog.waitFor();
    for (const a of await dialog.locator('textarea').all()) await a.fill('');
    await dialog.locator('button[type=submit]').click();
    await until(async () => (await runner.innerText()) === 'Go : lanceur intégré', 'lanceur intégré');
    expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ tabSize: 2, testCommands: {} });
    expect(JSON.parse(readFileSync(file, 'utf8')).testCommands).toEqual({});

    // Pour tous les projets : le projet les suit, les redéfinit, puis les reprend.
    const scope = dialog.locator('select[aria-label="Portée"]');
    const submit = async () => (await dialog.locator('button[type=submit]').click(), await dialog.waitFor({ state: 'detached' }));
    const globalFile = join(home, 'config', 'triskell', 'settings.json');
    await runner.click();
    expect(await scope.inputValue()).toBe('project');
    await scope.selectOption('global');
    await area('Lancer un test').fill('partout.sh {Dir}');
    await submit();
    await until(async () => (await runner.innerText()).startsWith('Go : partout.sh'), 'commande globale');
    expect(JSON.parse(readFileSync(globalFile, 'utf8'))).toMatchObject({ theme: 'dark', testCommands: { go: { command: 'partout.sh {Dir}' } } });
    expect(JSON.parse(readFileSync(file, 'utf8')).testCommands).toEqual({});
    await runner.click();
    expect(await scope.inputValue()).toBe('global');
    await scope.selectOption('project');
    await dialog.locator('text=ne changera que ce projet').waitFor();
    expect(await area('Lancer un test').inputValue()).toBe('partout.sh {Dir}');
    await area('Lancer un test').fill('ici.sh {Dir}');
    await submit();
    await until(async () => (await runner.innerText()).startsWith('Go : ici.sh'), 'commande du projet');
    await runner.click();
    expect(await scope.inputValue()).toBe('project');
    await scope.selectOption('global');
    await dialog.locator('text=restent prioritaires').waitFor();
    expect(await area('Lancer un test').inputValue()).toBe('partout.sh {Dir}');
    await scope.selectOption('project');
    await shot('assistant-portee');
    await dialog.locator('button:has-text("Reprendre les commandes globales")').click();
    await dialog.waitFor({ state: 'detached' });
    await until(async () => (await runner.innerText()).startsWith('Go : partout.sh'), 'retour aux globales');
    expect(JSON.parse(readFileSync(file, 'utf8')).testCommands).toEqual({});
    await runner.click();
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    expect(errors).toEqual([]);
  });

  test('golangci-lint dans Problèmes : projet entier, correction, enregistrement, outil trop ancien', async (ctx) => {
    const root = project();
    const bin = tempDir('triskell-lint-');
    // Une remarque par « recieve » trouvé, comme misspell.
    fakeProgram(bin, 'golangci-lint', `const { readFileSync, readdirSync, existsSync } = require('node:fs');
const Issues = [];
while (existsSync('${bin}/lent')) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
if (existsSync('${bin}/ancien')) Issues.push({ FromLinter: 'typecheck', Text: 'export data version 5 is greater than maximum supported version 4', Pos: { Filename: 'main.go', Line: 1, Column: 0 } });
else for (const f of readdirSync('.').filter((f) => f.endsWith('.go'))) readFileSync(f, 'utf8').split('\\n').reduce((offset, l, i) => {
  const at = l.indexOf('recieve');
  if (at >= 0) Issues.push({ FromLinter: 'misspell', Text: 'recieve is a misspelling', Pos: { Filename: process.cwd() + '/' + f, Line: i + 1, Column: at + 1 }, SuggestedFixes: [{ Message: '', TextEdits: [{ Pos: offset + at, End: offset + at + 7, NewText: 'cmVjZWl2ZQ==' }] }] });
  if (l.includes('pasLa')) Issues.push({ FromLinter: 'govet', Text: 'types: undefined: pasLa', Pos: { Filename: process.cwd() + '/' + f, Line: i + 1, Column: 1 } });
  return offset + l.length + 1;
}, 0);
console.log(JSON.stringify({ Issues }));
`);
    writeFileSync(join(root, 'main.go'), `// recieve\n${FILES['main.go']}`);
    writeFileSync(join(root, 'autre.go'), 'package main\n\n// recieve\n');
    const { page, errors, shot } = await launch(ctx, root, { lint: true, env: { PATH: `${bin}${delimiter}${process.env.PATH}`, TRISKELL_TOOLS: tempDir('triskell-outils-') } });
    await ready(page, 'golangci-lint');
    await page.click('.status button[title="Problèmes"]');
    // Fichiers fermés compris.
    const rows = page.locator('.row', { hasText: 'golangci-lint misspell' });
    await until(async () => (await rows.count()) === 2, 'deux remarques');
    await openFile(page, 'main.go');
    await until(async () => (await markers(page, 'main.go')).length === 1, 'remarque dans l’éditeur');
    await cursor(page, 1, 5);
    await page.keyboard.press('Control+.');
    await page.locator('.action-widget').locator('text=Corriger (misspell)').waitFor();
    await shot('golangci-lint');
    await page.keyboard.press('Enter');
    await until(async () => (await value(page)).startsWith('// receive\n'), 'correction appliquée');
    // L'analyse en cours se voit, puis sa durée.
    writeFileSync(join(bin, 'lent'), '');
    await page.keyboard.press('Control+s');
    const server = page.locator('.server', { hasText: 'golangci-lint' });
    await page.locator('.server.busy', { hasText: 'golangci-lint' }).waitFor();
    expect(await server.getAttribute('title')).toBe('golangci-lint : en cours… (Vérification du projet)\nCliquer pour le redémarrer');
    await shot('golangci-lint-en-cours');
    rmSync(join(bin, 'lent'));
    await ready(page, 'golangci-lint');
    expect(await server.getAttribute('title')).toMatch(/prêt \(terminé à .*, en \d+ s\)/);
    await until(async () => (await rows.count()) === 1, 'remarque effacée');

    // Déjà signalé par le serveur Go : montré une seule fois, fichier fermé ou ouvert.
    writeFileSync(join(root, 'double.go'), 'package main\n\nvar x = pasLa // recieve\n');
    const same = page.locator('.row', { hasText: 'undefined: pasLa' });
    await until(async () => (await rows.count()) === 2 && (await same.count()) === 1, 'une seule remarque');
    await openFile(page, 'double.go');
    await until(async () => (await markers(page, 'double.go')).length === 2, 'marques du fichier ouvert');
    expect(await same.count()).toBe(1);
    rmSync(join(root, 'double.go'));
    await until(async () => (await rows.count()) === 1, 'fichier supprimé');
    await openFile(page, 'main.go');

    // Un outil trop ancien le dit, et garde les remarques précédentes.
    writeFileSync(join(bin, 'ancien'), '');
    await page.keyboard.type('// x\n');
    await page.keyboard.press('Control+s');
    await page.locator('.toast', { hasText: 'golangci-lint : trop ancien pour votre version de Go' }).waitFor();
    expect(await rows.count()).toBe(1);
    expect(errors).toEqual([]);
  });

  test('actions rapides : le menu s’ouvre même si le serveur tarde, pas si le curseur est reparti', async (ctx) => {
    const { page, errors } = await launch(ctx, small({ 'note.txt': 'un\ndeux\n' }));
    await openFile(page, 'note.txt');
    await page.evaluate(() => {
      (window as any).__triskell.monaco.languages.registerCodeActionProvider('plaintext', {
        provideCodeActions: async (_model: unknown, range: { startLineNumber: number }) => {
          await new Promise((r) => setTimeout(r, 2500));
          return { actions: [{ title: `Action tardive ${range.startLineNumber}`, kind: 'quickfix' }], dispose() {} };
        },
      });
    });
    const menu = page.locator('.action-widget').locator('text=Action tardive');
    // Juste après un déplacement du curseur : Monaco cherche alors aussi pour son ampoule.
    await cursor(page, 2, 3);
    await page.keyboard.press('Control+.');
    await menu.filter({ hasText: 'Action tardive 2' }).waitFor();
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'detached' });
    await cursor(page, 1, 2);
    await page.keyboard.press('Control+.');
    await page.keyboard.type('x');
    await page.waitForTimeout(4000);
    expect(await menu.count()).toBe(0);
    // « Canceled » : Monaco renonce à la demande quand le curseur repart.
    expect(errors.filter((e) => e !== 'Canceled')).toEqual([]);
  });

  test('générer du Go : test d’une fonction, méthodes d’une interface, depuis une erreur', async (ctx) => {
    const root = project();
    writeFileSync(join(root, 'depot.go'), 'package main\n\nimport "io"\n\ntype Depot struct{}\n\n// Chercher é.\nfunc (d *Depot) Chercher(id int) (string, error) { return "", nil }\n\nvar lecteur io.Reader = &Depot{}\n');
    const { page, errors, shot } = await launch(ctx, root);
    const run = (id: string) => page.evaluate((i) => (window as any).__triskell.runCommand(i), id);
    await openFile(page, 'depot.go');
    // Nouveau fichier de test, par l'ampoule.
    await cursor(page, 8, 20);
    await page.keyboard.press('Control+.');
    await page.locator('.action-widget').locator('text=Générer un test de Chercher').waitFor();
    await shot('generer-menu');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await run('generate.test');
    await page.waitForSelector('.tab.active:has-text("depot_test.go")', { timeout: patience(30_000) });
    expect(readFileSync(join(root, 'depot_test.go'), 'utf8')).toContain('func TestDepot_Chercher(t *testing.T) {');
    await shot('generer-test');
    // Fichier de test existant : modifié dans l'éditeur, pas sur le disque.
    await openFile(page, 'main.go');
    await cursor(page, 6);
    const before = readFileSync(join(root, 'main_test.go'), 'utf8');
    await run('generate.test');
    await page.locator('.toast', { hasText: '« TestAdd » existe déjà' }).waitFor();
    await page.waitForSelector('.tab.active:has-text("main_test.go")');
    expect(readFileSync(join(root, 'main_test.go'), 'utf8')).toBe(before);

    // L'interface se choisit dans une liste ; Ctrl+Z annule.
    await openFile(page, 'depot.go');
    const start = await value(page);
    await cursor(page, 5, 8);
    await run('generate.implement');
    await page.fill('.pick input', 'http.Handler');
    await page.waitForSelector('.pick-item.active:has-text("http.Handler")');
    await shot('generer-interface');
    await page.keyboard.press('Enter');
    await until(async () => (await value(page)).includes('func (d *Depot) ServeHTTP(arg1 http.ResponseWriter, arg2 *http.Request) {') || (await value(page)).includes('ServeHTTP('), 'méthode ajoutée');
    expect(await value(page)).toMatch(/import \(\n\t"io"\n\t"net\/http"\n\)/);
    await page.evaluate(() => (window as any).__triskell.editors.editor.trigger('test', 'undo'));
    expect(await value(page)).toBe(start);

    // Depuis l'erreur du compilateur.
    if (!has('gopls')) {
      await until(async () => (await markers(page, 'depot.go')).some((m) => m.includes('does not implement io.Reader')), 'erreur');
      const [m] = await page.evaluate(() => (window as any).__triskell.monaco.editor.getModelMarkers({}).filter((x: any) => x.message.includes('does not implement')));
      await cursor(page, m.startLineNumber, m.startColumn);
      await page.keyboard.press('Control+.');
      await page.locator('.action-widget').locator('text=Ajouter à Depot les méthodes de io.Reader').click();
      await until(async () => (await value(page)).includes('func (d *Depot) Read(p []byte) (n int, err error) {'), 'méthode ajoutée');
      await until(async () => (await markers(page, 'depot.go')).length === 0, 'erreur corrigée');
    }
    expect(errors).toEqual([]);
  });

  // Trois tests ignorés sous Windows : ce lancement de l'application y est encore propre à Linux, et le poste peut avoir de vrais conteneurs.
  test.skipIf(WINDOWS)('vue SQL : conteneur du projet, tables suivies en direct, requêtes', async (ctx) => {
    const root = project();
    const bin = tempDir('triskell-docker-');
    const state = join(bin, 'etat.json');
    const own = `postgres_${root.split('/').pop()}`;
    const calls = join(bin, 'appels');
    const write = (value: object) => {
      writeFileSync(`${state}.neuf`, JSON.stringify(value));
      renameSync(`${state}.neuf`, state);
    };
    // Faux docker : répond selon le SQL reçu et le fichier d'état.
    writeFileSync(join(bin, 'docker.cjs'), `
const args = process.argv.slice(2), sql = args.at(-1);
const s = JSON.parse(require('fs').readFileSync(${JSON.stringify(state)}, 'utf8'));
require('fs').appendFileSync(${JSON.stringify(calls)}, 'x');
const csv = (rows) => console.log(rows.map((r) => r.map((v) => v === null ? '\\x01' : '"' + String(v).replace(/"/g, '""') + '"').join(',')).join('\\n'));
if (args[0] === 'ps') console.log(s.servers.join('\\n'));
else if (args[1] === 'inspect') for (const n of args.slice(4)) console.log(JSON.stringify({ id: n, name: '/' + n, image: 'iaas/postgres-18:master', state: { Status: 'running' }, dir: '' }));
else if (args[1] === '-it') { console.log('PSQL ' + args.at(-1)); setTimeout(() => {}, 60000); }
else if (sql.includes('pg_database')) csv([['datname'], ...(s.early ? [] : [['blog']]), ['postgres']]);
else if (sql.includes('json_build_object')) csv([['j'], ['{}']]);
else if (sql.includes('pg_class')) csv([['a','b','c','d','e'], ...s.tables.map(([n, c]) => ['public', n, 'r', c, s.pending || 0])]);
else if (s.error) { console.error('ERROR:  ' + s.error); process.exit(1); }
else if (sql.includes('"items"')) csv([['id', 'data'], ...s.items.slice(Number(/offset (\\d+)/.exec(sql)[1])).slice(0, 201)]);
else csv([['requete'], [sql]]);
`);
    writeFileSync(join(bin, 'docker'), `#!/bin/sh\nexec '${process.execPath}' '${bin}/docker.cjs' "$@"\n`, { mode: 0o755 });
    write({ servers: ['postgres_voisin'], tables: [] });
    const { page, errors, shot } = await launch(ctx, root, { env: { PATH: sealedPath(bin, process.env.PATH) } });
    const note = page.locator('.db-note');
    const cells = async () => (await page.locator('.db-grid tbody tr').allInnerTexts()).map((r) => r.replace(/\s+/g, ' '));
    // Fermée, la vue ne lance rien.
    await page.waitForTimeout(2500);
    expect(existsSync(calls)).toBe(false);
    await page.click('.panel-tabs [role=tab]:has-text("SQL")');
    // La base d'un autre projet n'est pas ouverte d'office.
    await page.waitForSelector('.db-note:has-text("Choisissez un conteneur")');
    expect(await page.locator('.db-tables .row').count()).toBe(0);

    // Les tests créent leur conteneur : il est choisi, sans clic.
    const items = [[1, '{"n":12345678901234567890}'], [2, null]];
    // Leur base n'est créée qu'ensuite : la vue ne reste pas sur celle de service.
    write({ servers: ['postgres_voisin', own], tables: [], early: true });
    await page.waitForSelector('.db-note:has-text("Aucune table dans « postgres »")');
    write({ servers: ['postgres_voisin', own], tables: [['items', 2], ['vide', 0]], items });
    await page.waitForSelector('.db-tables .row:has-text("items")');
    expect(await page.locator('.db-tools select').first().inputValue()).toBe(own);
    expect(await page.locator('.db-tools select').last().inputValue()).toBe('blog');
    expect(await note.isHidden()).toBe(true);
    await page.click('.db-tables .row:has-text("items")');
    await until(async () => (await cells()).length === 2, 'lignes');
    expect(await cells()).toEqual(['1 {"n":12345678901234567890}', '2 NULL']);
    await page.click('.db-grid td:has-text("1234567890")');
    expect(await page.innerText('.db-detail pre')).toBe('{\n  "n": 12345678901234567890\n}');
    await shot('sql');

    // Le test écrit : la vue suit, puis signale une transaction et une table verrouillée.
    write({ servers: [own], tables: [['items', 3]], items: [...items, [3, 'neuf']], pending: 1 });
    await until(async () => (await cells()).includes('3 neuf'), 'nouvelle ligne');
    await until(async () => (await note.innerText()).includes('après son COMMIT'), 'transaction en cours');
    write({ servers: [own], tables: [['items', 3]], items, error: 'canceling statement due to lock timeout' });
    await until(async () => (await note.innerText()).includes('Table verrouillée'), 'verrou');
    expect(await page.locator('.toast').count()).toBe(0);

    // Beaucoup de lignes : par pages. Tri par l'en-tête.
    write({ servers: [own], tables: [['items', 10001]], items: Array.from({ length: 250 }, (_, i) => [i, 'l']) });
    await until(async () => (await cells()).length === 200, 'première page');
    expect(await page.innerText('.db-tables .row')).toContain('10 000+');
    await page.click('[title="Lignes suivantes"]');
    await until(async () => (await cells())[0] === '200 l', 'seconde page');
    await page.click('.db-grid th:has-text("id")');
    await page.waitForSelector('.db-grid th .codicon-arrow-up');
    await until(async () => (await cells())[0] === '0 l', 'retour au début');

    // Requête libre : elle n'est pas remplacée par l'actualisation.
    await page.click('.sql-input .monaco-editor');
    await page.keyboard.type('show tout');
    await page.keyboard.press('Control+Enter');
    await page.waitForSelector('.db-grid td:has-text("show tout")');
    await page.waitForTimeout(2500);
    expect(await cells()).toEqual(['show tout']);
    await page.click('[title^="Ouvrir psql"]');
    await until(async () => (await page.locator('.term:not([hidden]) .xterm-rows').innerText()).includes("PSQL dbname='blog'"), 'psql');
    expect(errors).toEqual([]);
  });

  /**
   * Avec TRISKELL_PSQL, une commande psql qui peut créer une base, le même parcours se fait sur un vrai PostgreSQL :
   * TRISKELL_PSQL="podman exec -i essai psql -U postgres". Sinon, un faux psql répond comme lui aux requêtes de la vue.
   */
  test('vue SQL : structure, ligne liée, filtres, changements, export, saisie, fichier .sql', async (ctx) => {
    const root = small({
      'requetes.sql': "-- premières\nselect nom from clients where nom <> ';' order by id limit 1;\n\nselect count(*) as total\nfrom clients;\n",
      'main.go': 'package main\n',
    });
    const db = 'triskell_parcours';
    const real = process.env.TRISKELL_PSQL?.split(' ');
    const dir = tempDir('triskell-psql-');
    const state = join(dir, 'etat.json');
    const clients: [string, string, string | null][] = [['1', 'Ada', 't'], ['2', 'Léo', 'f'], ['3', "L'Été", null]];
    const orders: [string, string | null, string][] = [['1', '3', '{"a": 1}'], ['2', null, '{}']];
    const put = (c: typeof clients, o: typeof orders) => {
      if (!real) {
        writeFileSync(`${state}.neuf`, JSON.stringify({ clients: { columns: ['id', 'nom', 'actif'], rows: c }, commandes: { columns: ['id', 'client_id', 'infos'], rows: o } }));
        return renameSync(`${state}.neuf`, state);
      }
      const value = (v: string | null) => (v === null ? 'null' : `'${v.replace(/'/g, "''")}'`);
      const rows = (list: (string | null)[][]) => list.map((r) => `(${r.map(value).join(', ')})`).join(', ');
      psql(db, `begin; truncate commandes, clients; insert into clients values ${rows(c)}; insert into commandes values ${rows(o)}; commit`);
    };
    const psql = (on: string, ...sql: string[]) => execFileSync(real![0], [...real!.slice(1), '-q', '-v', 'ON_ERROR_STOP=1', '-d', on, ...sql.flatMap((x) => ['-c', x])]);
    if (real) {
      psql('postgres', `drop database if exists ${db}`, `create database ${db}`);
      psql(db, "create table clients (id int primary key, nom text not null default 'x', actif boolean)", 'create table commandes (id int primary key, client_id int references clients, infos json)', "comment on column clients.nom is 'Nom d''usage'", 'create index par_client on commandes (client_id)');
    }
    put(clients, orders);
    writeFileSync(join(dir, 'psql.cjs'), `
const sql = process.argv.at(-1);
const data = JSON.parse(require('fs').readFileSync(${JSON.stringify(state)}, 'utf8'));
const csv = (rows) => console.log(rows.map((r) => r.map((v) => v === null ? '\\x01' : '"' + String(v).replace(/"/g, '""') + '"').join(',')).join('\\n'));
const column = (name, type, more) => ({ name, type, required: false, default: null, comment: null, ...more });
const key = (table) => ({ name: table + '_pkey', kind: 'p', text: 'PRIMARY KEY (id)', columns: ['id'], target: null });
const structures = {
  clients: { columns: [column('id', 'integer', { required: true }), column('nom', 'text', { required: true, default: "'x'::text", comment: "Nom d'usage" }), column('actif', 'boolean')], constraints: [key('clients')], indexes: null },
  commandes: { columns: [column('id', 'integer', { required: true }), column('client_id', 'integer'), column('infos', 'json')], constraints: [key('commandes'), { name: 'commandes_client_id_fkey', kind: 'f', text: 'FOREIGN KEY (client_id) REFERENCES clients(id)', columns: ['client_id'], target: { schema: 'public', name: 'clients', columns: ['id'] } }], indexes: [{ name: 'par_client', text: 'CREATE INDEX par_client ON public.commandes USING btree (client_id)' }] },
};
const table = /from "public"\\."(\\w+)"/.exec(sql)?.[1];
if (sql.includes('pg_database')) csv([['datname'], ['${db}'], ['postgres']]);
else if (sql.includes('pg_stat_activity')) csv([['a', 'b', 'c', 'd', 'e'], ...Object.entries(data).map(([n, t]) => ['public', n, 'r', t.rows.length, 0])]);
else if (sql.includes('json_build_object')) csv([['j'], [JSON.stringify(structures[/relname = '(\\w+)'$/.exec(sql)[1]])]]);
else if (sql.includes('format_type')) csv([['a', 'b', 'c', 'd'], ...Object.entries(structures).flatMap(([n, t]) => t.columns.map((c) => ['public', n, c.name, c.type]))]);
else if (table) {
  const { columns, rows } = data[table];
  const where = / where ([^]*?)(?: order by| limit|\\n\\))/.exec(sql)?.[1].split(' and ') ?? [];
  // « json » n'a pas d'égalité.
  if (where.some((w) => /^"infos" (=|is distinct)/.test(w))) { console.error('ERROR:  operator does not exist: json = unknown'); process.exit(1); }
  const keep = rows.filter((r) => where.every((w) => {
    const [, name, test, text] = /"(\\w+)"\\)? (is null|is not null|=|is distinct from)(?: '([^]*)')?$/.exec(w);
    const v = r[columns.indexOf(name)];
    if (test === 'is null') return v === null;
    if (test === 'is not null') return v !== null;
    return (v === text.replaceAll("''", "'")) === (test === '=');
  }));
  const typed = { id: Number, client_id: Number, actif: (v) => v === 't', infos: JSON.parse, nom: String };
  if (sql.includes('row_to_json')) csv([['j'], ...keep.map((r) => [JSON.stringify(Object.fromEntries(columns.map((c, i) => [c, r[i] === null ? null : typed[c](r[i])])))])]);
  else csv([columns, ...keep]);
} else if (/absente/.test(sql)) { console.error('ERROR:  column "absente" does not exist\\nLINE 3:   absente\\n          ^'); process.exit(1); }
else if (/count/.test(sql)) csv([['total'], [data.clients.rows.length]]);
else csv([['nom'], [data.clients.rows[0][1]]]);
`);
    mkdirSync(join(root, '.triskell'));
    writeFileSync(join(root, '.triskell', 'settings.json'), JSON.stringify({ databases: { Essai: real ?? [process.execPath, join(dir, 'psql.cjs')] } }));
    const engines = tempDir('triskell-docker-');
    const { page, errors, shot } = await launch(ctx, root, { env: { PATH: sealedPath(engines, process.env.PATH) } });
    const cells = async () => (await page.locator('.db-grid tbody tr').allInnerTexts()).map((r) => r.replace(/\s+/g, ' ').trim());
    const shows = (rows: string[], what: string) => until(async () => (await cells()).join('\n') === rows.join('\n'), what);
    const cell = (text: string) => page.locator('.db-grid td', { hasText: text }).first();
    const menu = async (label: string) => page.click(`.context-menu button:text-is("${label}")`);
    const input = '.sql-input .monaco-editor';
    const typed = () => page.evaluate(() => (window as any).__triskell.monaco.editor.getEditors().find((e: any) => e.getContainerDomNode().classList.contains('sql-input')).getValue() as string);

    // Un fichier .sql, avant même d'avoir ouvert la vue : la requête où est le curseur.
    await openFile(page, 'requetes.sql');
    await until(async () => (await page.locator('.codelens-decoration a:has-text("Lancer")').count()) === 2, 'un bouton par requête');
    await cursor(page, 5, 3);
    await page.keyboard.press('Control+Enter');
    await shows(['3'], 'requête sous le curseur');
    await page.locator('.codelens-decoration a:has-text("Lancer")').first().click();
    await shows(['Ada'], 'bouton de la première requête');
    await page.waitForSelector('.db-tables .row:has-text("commandes")');
    expect(await page.locator('.db-tools select').last().inputValue()).toBe(db);

    // Structure : types, clés, lien vers l'autre table.
    await page.click('.db-tables .row:has-text("commandes")');
    await shows(['1 3 {"a": 1}', '2 NULL {}'], 'commandes');
    await page.click('.db-modes button:text-is("Structure")');
    await until(async () => (await cells()).includes('client_id integer clients (id)'), 'structure');
    expect((await cells()).some((c) => c.startsWith('par_client CREATE INDEX'))).toBe(true);
    await shot('sql-structure');
    await page.click('.db-target:has-text("clients")');
    await until(async () => (await cells()).includes("nom text oui 'x'::text Nom d'usage"), 'structure de la table liée');

    // D'une commande à son client, et retour.
    await page.click('.db-tables .row:has-text("commandes")');
    await page.click('.db-modes button:text-is("Contenu")');
    await shows(['1 3 {"a": 1}', '2 NULL {}'], 'contenu');
    expect(await page.locator('.db-grid td .icon-button').count()).toBe(1);
    await page.locator('.db-grid tr:has-text("1")').nth(0).hover();
    await page.click('.db-grid td [title="Voir la ligne liée dans « clients »"]');
    await shows(["3 L'Été NULL"], 'client de la commande');
    await page.click('[title="Revenir à « commandes »"]');
    await shows(['1 3 {"a": 1}', '2 NULL {}'], 'retour');
    // Un type sans égalité se filtre aussi.
    await cell('{"a": 1}').click({ button: 'right' });
    await menu('Tout sauf cette valeur');
    await shows(['2 NULL {}'], 'filtre sur du json');

    // Filtres : une valeur, tout sauf elle, NULL.
    await page.click('.db-tables .row:has-text("clients")');
    await shows(['1 Ada t', '2 Léo f', "3 L'Été NULL"], 'clients');
    await cell("L'Été").click({ button: 'right' });
    await menu('Seulement cette valeur');
    await shows(["3 L'Été NULL"], 'seulement');
    await page.click('.db-filter');
    await shows(['1 Ada t', '2 Léo f', "3 L'Été NULL"], 'filtre retiré');
    await cell('NULL').click({ button: 'right' });
    await menu('Tout sauf cette valeur');
    await shows(['1 Ada t', '2 Léo f'], 'sauf NULL');
    await page.click('.db-filter');
    await shows(['1 Ada t', '2 Léo f', "3 L'Été NULL"], 'tout');

    // Le test écrit : ajouts, changements et suppressions, jusqu'au prochain repère.
    put([['1', 'Ada', 'f'], ["3", "L'Été", null], ['4', 'Zoé', 't']], [orders[0]]);
    await page.waitForSelector('.db-changes:text-is("1 ajoutée(s), 1 modifiée(s), 1 supprimée(s)")');
    expect(await page.locator('.db-grid tr.added').innerText()).toMatch(/4\s+Zoé\s+t/);
    expect(await page.locator('.db-grid td.changed').getAttribute('title')).toBe('Avant : t');
    expect(await page.locator('.db-tables .row:has-text("commandes") .db-delta').innerText()).toBe('−1');
    await shot('sql-changements');
    await page.click('.panel [title^="Repère"]');
    await page.waitForSelector('.db-changes', { state: 'detached' });
    expect(await page.locator('.db-delta').count()).toBe(0);

    // Export : NULL n'est pas un texte vide, et le JSON a ses types.
    await page.click('.db-bar [title^="Copier ou ouvrir"]');
    await menu('Ouvrir en CSV dans l’éditeur');
    await until(async () => (await value(page)) === "id,nom,actif\n1,Ada,f\n3,L'Été,\n4,Zoé,t\n", 'CSV');
    expect(await page.locator('.tab.active.dirty').count()).toBe(1);
    await page.click('.db-bar [title^="Copier ou ouvrir"]');
    await menu('Ouvrir en JSON dans l’éditeur');
    await until(async () => (await value(page)).startsWith('['), 'JSON');
    expect(JSON.parse(await value(page))).toEqual([{ id: 1, nom: 'Ada', actif: false }, { id: 3, nom: "L'Été", actif: null }, { id: 4, nom: 'Zoé', actif: true }]);

    // Saisie : colonnes de la table citée, plusieurs lignes, erreur à la bonne ligne, historique.
    await page.click(input);
    await page.keyboard.type('select c.no');
    await page.keyboard.press('Escape');
    await page.keyboard.type(' from clients c');
    for (let i = 0; i < ' from clients c'.length; i++) await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('Control+Space');
    await page.waitForSelector('.suggest-widget.visible .monaco-list-row:has-text("nom")');
    await shot('sql-saisie');
    await page.keyboard.press('Enter');
    await until(async () => (await typed()) === 'select c.nom from clients c', 'colonne proposée');
    await page.keyboard.press('Control+Enter');
    await page.waitForSelector('.db-grid th:text-is("nom")');
    await page.keyboard.press('Control+a');
    await page.keyboard.type('select 1,');
    await page.keyboard.press('Enter');
    await page.keyboard.type('absente');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Control+Enter');
    await until(async () => (await page.innerText('.db-error')).includes('LINE 2:'), 'erreur à la ligne saisie');
    await page.keyboard.press('Control+Home');
    await page.keyboard.press('ArrowUp');
    await until(async () => (await typed()).includes('absente'), 'dernière requête');
    await page.keyboard.press('Control+Home');
    await page.keyboard.press('ArrowUp');
    await until(async () => (await typed()) === 'select c.nom from clients c', 'requête précédente');
    await page.click('[title="Requêtes déjà lancées"]');
    await page.fill('.pick input', 'count');
    await page.keyboard.press('Enter');
    await until(async () => (await typed()) === 'select count(*) as total\nfrom clients', 'choisie dans la liste');
    await openFile(page, 'main.go');
    await page.evaluate(() => (window as any).__triskell.runCommand('sql.run'));
    await page.waitForSelector('text=Ouvrez d’abord un fichier .sql');
    expect(errors).toEqual([]);
  });

  test.skipIf(WINDOWS)('Podman et base des réglages : choisis dans le projet, suivis sans relancer', async (ctx) => {
    const root = project();
    const fake = fakeDocker([{ name: 'caisse', status: 'running', health: 'healthy', podman3: true }], 'podman');
    writeFileSync(join(fake.bin, 'ma-base'), `#!/bin/sh\ncase "$*" in *pg_database*) printf 'datname\\nblog\\n';; *pg_class*) printf 'a,b,c,d,e\\npublic,articles,r,3,0\\n';; *) echo "BASE $*"; sleep 60;; esac\n`, { mode: 0o755 });
    mkdirSync(join(root, '.triskell'));
    const settings = (value: object) => writeFileSync(join(root, '.triskell', 'settings.json'), JSON.stringify(value));
    settings({ containers: 'moteur-absent' });
    const { page, errors } = await launch(ctx, root, { env: { PATH: sealedPath(fake.bin, process.env.PATH) } });
    await page.click('.panel-tabs [role=tab]:has-text("Docker")');
    await page.waitForSelector('.docker-note:has-text("« moteur-absent », demandé par le réglage « containers »")');
    settings({ containers: 'podman', databases: { 'Ma base': 'ma-base -h localhost' } });
    await page.waitForSelector('.docker-list .row:has-text("caisse")');
    await page.click('.docker-list .row:has-text("caisse")');
    await until(async () => (await page.locator('.docker-logs .xterm-rows').innerText()).includes('tout de caisse'), 'journaux');
    await page.click('.panel-tabs [role=tab]:has-text("SQL")');
    // Seule base connue : ouverte sans clic.
    await page.waitForSelector('.db-tables .row:has-text("articles")');
    expect(await page.locator('.db-tools select').first().inputValue()).toBe('Ma base');
    await page.click('[title^="Ouvrir psql"]');
    await until(async () => (await page.locator('.term:not([hidden]) .xterm-rows').innerText()).includes("BASE -h localhost -X -d dbname='blog'"), 'psql');
    expect(errors).toEqual([]);
  });

  test.skipIf(WINDOWS)('Docker : journaux suivis, redémarrage, conteneur d’un autre, port, terminal', async (ctx) => {
    const root = project();
    const own = `${root.split('/').pop()}-api`;
    const fake = fakeDocker([{ name: 'voisin', status: 'running' }, { name: own, status: 'running', ports: { '80/tcp': [{ HostIp: '0.0.0.0', HostPort: '8099' }] } }]);
    const { app, page, errors, shot } = await launch(ctx, root, { env: { PATH: sealedPath(fake.bin, process.env.PATH) } });
    const logs = () => page.evaluate(() => [...document.querySelectorAll('.docker-logs .xterm-rows > div')].map((d) => d.textContent).join('\n'));
    const row = (name: string) => page.locator('.docker-list .row', { hasText: name });
    const button = (title: string) => page.locator(`.docker-bar [title="${title}"]`);
    const state = (text: string) => page.waitForSelector(`.docker-state:has-text("${text}")`);
    await page.click('.panel-tabs [role=tab]:has-text("Docker")');
    await row(own).click();
    // Avant toute action : la vue ne montre que les conteneurs du faux moteur.
    expect((await page.locator('.docker-list .row').evaluateAll((l) => l.map((r) => (r as HTMLElement).dataset.name))).sort()).toEqual([own, 'voisin'].sort());
    await until(async () => (await logs()).includes(`tout de ${own}`.slice(0, 20)), 'journaux');
    expect(await page.locator('.docker-list h3').allTextContents()).toEqual(['De ce dossier', 'Autres']);
    await shot('docker');

    // Redémarré : les lignes d'avant restent, la suite s'ajoute.
    await button('Redémarrer').click();
    await until(async () => /tout de[\s\S]*Fin des journaux[\s\S]*redémarré[\s\S]*suite de/.test(await logs()), 'suite des journaux');
    await button('Arrêter').click();
    await state('arrêté (code 143)');
    await button('Démarrer').click();
    await state('en marche');
    // Suivi rouvert : retiré plus tôt, le conteneur n'aurait plus de journaux à donner.
    await until(async () => (await logs()).split('──').at(-1)!.includes('suite de'), 'journaux après le second démarrage');
    // Supprimé, puis recréé par les tests sous le même nom.
    const [neighbour] = fake.read();
    fake.write([neighbour]);
    await state('supprimé');
    expect(await logs()).toContain('suite de');
    fake.write([neighbour, { name: own, status: 'running', ports: { '80/tcp': [{ HostIp: '0.0.0.0', HostPort: '8099' }] } }]);
    await until(async () => /Nouveau conteneur/.test(await logs()), 'conteneur recréé');
    await page.click('.docker-port');
    await page.waitForSelector('.toast:has-text("http://localhost:8099")');

    // Celui d'un autre : arrêté seulement après confirmation.
    await page.fill('.docker-tools input', 'vois');
    expect(await page.locator('.docker-list .row').count()).toBe(1);
    await row('voisin').click();
    await until(async () => (await logs()).trim().startsWith('tout de voisin'), 'journaux du voisin');
    const answer = (response: number) => app.evaluate(({ dialog }, r) => {
      (globalThis as any).asked = 0;
      dialog.showMessageBox = (async () => ((globalThis as any).asked++, { response: r, checkboxChecked: false })) as any;
    }, response);
    await answer(1);
    await button('Arrêter').click();
    await until(() => app.evaluate(() => (globalThis as any).asked === 1), 'question');
    await page.waitForTimeout(600);
    expect(fake.read()[0].status).toBe('running');
    await page.click('.docker-bar label');
    await until(async () => (await logs()).includes('avec heures'), 'heures');

    // Fermer le terminal quitte le shell du conteneur.
    await button('Ouvrir un terminal dans le conteneur').click();
    await until(async () => (await page.locator('.term:not([hidden]) .xterm-rows').innerText()).includes('shell de voisin'), 'terminal');
    await page.click('[title="Fermer ce terminal"]');
    await until(() => existsSync(fake.left), 'shell quitté');

    // Docker en panne : dit une fois dans la vue, sans message volant.
    await page.click('.panel-tabs [role=tab]:has-text("Docker")');
    fake.fail('Cannot connect to the Docker daemon');
    await page.waitForSelector('.docker-note.error-text:has-text("Cannot connect")');
    expect(await page.locator('.toast.error').count()).toBe(0);
    expect(errors).toEqual([]);
  });

  test('journal des erreurs : compte, détail, copie, redémarrage, effacement', async (ctx) => {
    const root = project();
    const first = await launch(ctx, root);
    const { page } = first;
    const tab = (p: Page) => p.locator('.panel-tabs [role=tab]', { hasText: 'Journal' });
    const rows = page.locator('.journal-row');
    const fail = (name: string) => page.evaluate((n) => void (window as any).__triskell.runCommand(n), name);
    expect(await tab(page).textContent()).toBe('Journal');
    // Deux fois la même erreur : une seule ligne.
    for (let i = 0; i < 2; i++) await fail('debug.start');
    await page.waitForSelector('.toast.error:has-text("Ouvrez un fichier Go")');
    await until(async () => (await tab(page).textContent()) === 'Journal (2)', 'erreurs non vues');
    // Un message d'information n'y va pas ; un défaut interne, si, sauf une annulation.
    await fail('test.cursor');
    await page.evaluate(() => {
      setTimeout(() => { throw new Error('défaut <b>voulu</b>'); });
      void Promise.reject(new Error('Canceled'));
    });
    await until(async () => (await tab(page).textContent()) === 'Journal (3)', 'défaut interne');
    await tab(page).click();
    expect(await tab(page).textContent()).toBe('Journal');
    expect(await rows.count()).toBe(2);
    expect(await page.locator('.toast.error').count()).toBe(0);
    expect(await rows.first().innerText()).toContain('Erreur interne : défaut <b>voulu</b>');
    expect(await rows.first().locator('details').count()).toBe(1);
    expect(await rows.last().innerText()).toMatch(/Ouvrez un fichier Go, Python ou Perl\s+2 fois/);
    expect(await rows.last().innerText()).toContain(root);
    // Regardé, il se met à jour sans compter.
    await fail('debug.start');
    await until(async () => (await rows.count()) === 3, 'nouvelle ligne');
    expect(await tab(page).textContent()).toBe('Journal');
    await first.shot('journal');
    await first.app.evaluate(({ clipboard }) => clipboard.writeText(''));
    await page.click('[title="Copier tout le journal"]');
    const copied = await until(() => first.app.evaluate(({ clipboard }) => clipboard.readText()), 'copie');
    expect(copied.match(/Ouvrez un fichier/g)).toHaveLength(2);
    expect(copied).toContain('(2 fois)');
    expect(first.errors.filter((e) => !/voulu|Canceled/.test(e))).toEqual([]);
    await first.app.close();

    const second = await launch(ctx, root, { home: first.home });
    expect(await tab(second.page).textContent()).toBe('Journal');
    await second.page.evaluate(() => (window as any).__triskell.runCommand('view.journal'));
    await until(async () => (await second.page.locator('.journal-row').count()) === 3, 'journal retrouvé');
    await second.page.click('[title="Effacer le journal"]');
    await second.page.waitForSelector('.journal:has-text("Aucune erreur")');
    expect(second.errors).toEqual([]);
  });

  test('relance des tests en échec : intégrée, par commande, arrêtée ; points d’arrêt à la souris', async (ctx) => {
    const root = project();
    // Seulement du Go : deux échecs dans un paquet, et un paquet qui ne compile pas.
    for (const f of ['t', 'test_app.py']) rmSync(join(root, f), { recursive: true });
    const file = join(root, 'main_test.go');
    const source = 'package main\n\nimport "testing"\n\nfunc TestAdd(t *testing.T) {}\nfunc TestUn(t *testing.T) { t.Error("un") }\nfunc TestDeux(t *testing.T) { t.Error("deux") }\n';
    writeFileSync(file, source);
    mkdirSync(join(root, 'casse'));
    writeFileSync(join(root, 'casse', 'c_test.go'), 'package casse\n\nimport "testing"\n\nfunc TestC(t *testing.T) { absent() }\n');
    const { page, errors, shot } = await launch(ctx, root);
    const state = (name: string, icon: string) => page.waitForSelector(`.test:has(span:text-is("${name}")) .codicon-${icon}`, { timeout: patience(20_000) });
    const summary = (text: string) => page.waitForSelector(`.view:not([hidden]) .hint:has-text("${text}")`, { timeout: patience(20_000) });
    await page.click('.activity [title="Tests"]');
    await state('TestUn', 'circle-outline');
    const again = page.locator('.view:not([hidden]) [title="Relancer les tests en échec"]');
    expect(await again.isDisabled()).toBe(true);
    await page.evaluate(() => (window as any).__triskell.runCommand('test.all'));
    await state('casse', 'error');
    await summary('1 réussi(s), 3 en échec, 0 ignoré(s) sur 4');
    await until(async () => !(await page.locator('.hint:has-text("en cours")').count()), 'fin');
    await shot('tests-echec');

    writeFileSync(file, source.replace('t.Error("un")', ''));
    await again.click();
    await state('TestUn', 'pass');
    await state('TestDeux', 'error');
    await state('casse', 'error');
    writeFileSync(file, source.replace(/t\.Error\("\w+"\)/g, ''));
    writeFileSync(join(root, 'casse', 'c_test.go'), 'package casse\n\nimport "testing"\n\nfunc TestC(t *testing.T) {}\n');
    await page.keyboard.press('Control+Shift+F10');
    await state('TestDeux', 'pass');
    await state('casse', 'pass');
    // Déduit de ses tests, qui réussissent tous.
    await state('.', 'pass');
    await until(() => again.isDisabled(), 'plus rien à relancer');

    // Avec une commande : les deux échecs ensemble, sans TestAdd.
    writeFileSync(join(root, 'outil.sh'), '#!/bin/sh\necho "$@" >> appels\n[ -e lent ] && { touch pret; sleep 60; }\nexec go test -v "$@"\n', { mode: 0o755 });
    mkdirSync(join(root, '.triskell'));
    writeFileSync(join(root, '.triskell', 'settings.json'), JSON.stringify({ testCommands: { go: { command: "./outil.sh -run='^{TestName}$' ./{Dir}", all: './outil.sh ./...' } } }));
    await until(() => page.evaluate(() => !!(window as any).__triskell.workspace.settings.testCommands.go), 'réglages relus');
    writeFileSync(file, source);
    await page.evaluate(() => (window as any).__triskell.runCommand('test.all'));
    await state('TestDeux', 'error');
    await until(() => again.isEnabled(), 'échecs');
    writeFileSync(join(root, 'lent'), '');
    await again.click();
    await until(() => existsSync(join(root, 'pret')), 'commande lancée');
    await page.click('.view:not([hidden]) [title="Arrêter"]');
    await state('TestUn', 'error');
    await state('TestDeux', 'error');
    rmSync(join(root, 'lent'));
    writeFileSync(file, source.replace(/t\.Error\("\w+"\)/g, ''));
    await again.click();
    await state('TestUn', 'pass');
    await state('TestDeux', 'pass');
    expect(readFileSync(join(root, 'appels'), 'utf8').trim().split('\n')).toEqual(['./...', '-run=^(TestUn|TestDeux)$ ./.', '-run=^(TestUn|TestDeux)$ ./.']);

    // Points d'arrêt : repère au survol, clic, clic droit.
    await page.evaluate((p) => (window as any).__triskell.editors.open(p), join(root, 'main.go'));
    const line = (await page.locator('.editor-group .margin-view-overlays .line-numbers:text-is("6")').first().boundingBox())!;
    const margin = (await page.locator('.editor-group .glyph-margin').first().boundingBox())!;
    const at = [margin.x + margin.width / 2, line.y + line.height / 2] as const;
    await page.mouse.move(...at);
    await page.waitForSelector('.bp-hint');
    await shot('repere');
    await page.mouse.click(...at);
    const lines = () => page.evaluate((p) => ((window as any).__triskell.editors.breakpoints.get(p) ?? []).map((b: any) => b.line), join(root, 'main.go'));
    expect(await lines()).toEqual([6]);
    await page.waitForSelector('.bp:not(.bp-hint)');
    // Sur le numéro : un clic l'ajoute ou le retire sans rien sélectionner, glisser sélectionne des lignes.
    const number = [line.x + line.width - 4, line.y + line.height / 2] as const;
    const selected = () => page.evaluate(() => (window as any).__triskell.editors.editor.getModel().getValueInRange((window as any).__triskell.editors.editor.getSelection()));
    await page.mouse.click(...number);
    expect([await lines(), await selected()]).toEqual([[], '']);
    await page.mouse.move(...number);
    await page.mouse.down();
    await page.mouse.move(number[0], number[1] - 2 * line.height, { steps: 4 });
    await page.mouse.up();
    expect(await lines()).toEqual([]);
    expect((await selected()).split('\n').length).toBeGreaterThan(2);
    await page.waitForTimeout(600);
    await page.mouse.click(...number);
    expect([await lines(), await selected()]).toEqual([[6], '']);
    // L'ordre des lignes dans la page n'est pas celui du texte.
    await page.locator('.view-line:has-text("package main")').click({ button: 'right' });
    await page.waitForTimeout(400);
    await shot('menu');
    await page.locator('.context-view, .monaco-menu').getByText('Ajouter ou retirer un point d’arrêt').click();
    await until(async () => (await lines()).join() === '6,1', 'clic droit');
    expect(errors).toEqual([]);
  });

  test('points d’arrêt : condition, passages, message et exceptions, gardés à la réouverture', async (ctx) => {
    const root = project();
    const first = await launch(ctx, root);
    let { page } = first;
    const file = join(root, 'main.go');
    const breakpoints = () => page.evaluate((p) => ((window as any).__triskell.editors.breakpoints.get(p) ?? []).map(({ line, condition, hitCondition, logMessage }: any) => [line, condition ?? '', hitCondition ?? '', logMessage ?? ''].join('|')) as string[], file);
    const boxes = () => page.locator('.exception').evaluateAll((all) => all.map((l) => `${l.querySelector('input')!.checked ? '☑' : '☐'} ${l.textContent}`));
    /** Clic droit dans la marge, choix, saisie. */
    const edit = async (line: number, choice: string, text?: string) => {
      // Monaco redessine ses lignes : l'une d'elles peut partir entre la recherche et la mesure.
      const box = (query: string) => until(() => page.locator(query).first().boundingBox({ timeout: 1000 }).catch(() => null), query);
      const row = await box(`.editor-group .margin-view-overlays .line-numbers:text-is("${line}")`);
      const margin = await box('.editor-group .glyph-margin');
      await page.mouse.click(margin.x + margin.width / 2, row.y + row.height / 2, { button: 'right' });
      await page.locator('.pick-item', { hasText: choice }).click();
      if (text === undefined) return;
      await page.locator('.pick input').fill(text);
      await page.keyboard.press('Enter');
      await page.waitForSelector('.pick', { state: 'detached' });
    };
    await openFile(page, 'main.go');
    await page.click('.activity [title="Débogage"]');
    // Une saisie que les débogueurs ne comprendraient pas est refusée, sans rien poser.
    await edit(5, 'N-ième passage', 'trois');
    await page.waitForSelector('.toast:has-text("« trois »")');
    expect(await breakpoints()).toEqual([]);
    await edit(5, 'N-ième passage', '>=3');
    await edit(5, 'S’arrêter si', 'a > 1');
    await edit(6, 'Écrire un message', 'a vaut {a}');
    await edit(7, 'S’arrêter si', 'b == 2');
    expect(await breakpoints()).toEqual(['5|a > 1|>=3|', '6|||a vaut {a}', '7|b == 2||']);
    // Une saisie vidée retire la règle, « Toujours » les retire toutes ; Échap ne change rien.
    await edit(7, 'S’arrêter si', '');
    await edit(5, 'Toujours s’arrêter');
    await until(async () => (await breakpoints()).join() === '5|||,6|||a vaut {a},7|||', 'règles retirées');
    await edit(5, 'S’arrêter si', 'a > 1');
    await edit(5, 'N-ième passage');
    await page.locator('.pick input').press('Escape');
    expect((await breakpoints())[0]).toBe('5|a > 1||');
    const shapes = () => Promise.all(['.bp-condition', '.bp-log', '.bp:not(.bp-condition):not(.bp-log):not(.bp-hint)'].map((q) => page.locator(q).count()));
    expect(await shapes()).toEqual([1, 1, 1]);
    await page.locator('.view:not([hidden]) .row:has-text("main.go:5"):has-text("si a > 1")').waitFor();
    await page.locator('.view:not([hidden]) .row:has-text("main.go:6"):has-text("écrit « a vaut {a} »")').waitFor();

    // Les exceptions suivent le langage du fichier affiché.
    expect(await boxes()).toEqual(['☑ Panic non rattrapé', '☑ Erreur fatale de Go']);
    await openFile(page, 'app.py');
    const python = ['☑ Toutes, même rattrapées', '☐ Non rattrapées par votre code', '☐ Celles qui arrêtent le programme'];
    await until(async () => (await boxes()).length === 3, 'exceptions de Python');
    await page.locator('.exception:has-text("même rattrapées")').click();
    await page.locator('.exception:has-text("arrêtent le programme")').click();
    expect(await boxes()).toEqual(python);
    await openFile(page, 'main.go');
    await until(async () => (await boxes()).length === 2, 'exceptions de Go');
    await openFile(page, 'app.py');
    await until(async () => (await boxes()).join() === python.join(), 'choix gardé');
    await first.shot('points-d-arret');
    expect(first.errors).toEqual([]);

    const sessions = join(first.home, 'sessions');
    // Sans « .new », renommé pendant la lecture. Le fichier actif compte aussi : il choisit les exceptions montrées.
    await until(() => existsSync(sessions) && readdirSync(sessions).some((f) => f.endsWith('.json') && /"active":"[^"]*app\.py".*"python":\["raised"\]/.test(readFileSync(join(sessions, f), 'utf8'))), 'session enregistrée');
    await crash(first.app);
    const second = await launch(ctx, root, { home: first.home });
    ({ page } = second);
    await until(async () => (await breakpoints()).join() === '5|a > 1||,6|||a vaut {a},7|||', 'points d’arrêt repris');
    await page.click('.activity [title="Débogage"]');
    await until(async () => (await boxes()).join() === python.join(), 'exceptions reprises');
    expect(second.errors).toEqual([]);
  });

  test.skipIf(WINDOWS)('commande de test Python : liste sans pytest, cas d’un test paramétré réunis', async (ctx) => {
    const root = project();
    writeFileSync(join(root, 'test_app.py'), 'import module_absent\n\n\ndef test_a(): pass\n\n\n@module_absent.parametrize("n", [1, 2])\ndef test_param(n): pass\n');
    writeFileSync(join(root, 'outil.sh'), `#!/bin/sh
case "$1" in *::test_param | test_app.py) echo "test_app.py::test_param[1] PASSED"; if [ -e bon ]; then echo "test_app.py::test_param[2] PASSED"; else echo "test_app.py::test_param[2] FAILED"; fi;; esac
case "$1" in *::test_a | test_app.py) echo "test_app.py::test_a PASSED";; esac
echo "=== 1 passed in 0.01s ==="
[ -e bon ]
`, { mode: 0o755 });
    mkdirSync(join(root, '.triskell'), { recursive: true });
    writeFileSync(join(root, '.triskell', 'settings.json'), JSON.stringify({ tools: { python: '/absent/python' }, testCommands: { python: './outil.sh {File}::{TestName}' } }));
    const { page, errors } = await launch(ctx, root);
    await page.click('.activity [title="Tests"]');
    const row = (name: string) => page.locator('.test.nested').filter({ hasText: name });
    await row('test_param').waitFor();
    expect(await page.locator('.view:not([hidden]) > .hint').textContent()).not.toContain('introuvable');
    const file = page.locator('.test:not(.nested)').filter({ hasText: 'test_app.py' });
    await file.hover();
    await file.locator('[title="Lancer"]').click();
    await row('test_a').locator('.codicon-pass').waitFor();
    await row('test_param').locator('.codicon-error').waitFor();
    writeFileSync(join(root, 'bon'), '');
    await page.click('[title="Relancer les tests en échec"]');
    await row('test_param').locator('.codicon-pass').waitFor();
    expect(errors).toEqual([]);
  });

  test.skipIf(!PYTEST_PATH)('boutons au-dessus des tests Python : classe, test paramétré, fichier entier', async (ctx) => {
    const root = project();
    writeFileSync(join(root, 'test_app.py'), 'import pytest\n\n\nclass TestCas:\n    def test_a(self):\n        assert True\n\n\n@pytest.mark.parametrize("n", [1, 2])\ndef test_param(n):\n    assert n == 1\n');
    const { page, errors } = await launch(ctx, root, { env: { PYTHONPATH: PYTEST_PATH } });
    await openFile(page, 'test_app.py');
    await page.keyboard.press('Control+j');
    const lens = (text: string) => page.locator('.codelens-decoration a').filter({ hasText: text });
    await until(async () => (await lens('Déboguer').count()) === 4, 'boutons');
    await cursor(page, 4);
    await page.keyboard.press('Control+F10');
    // La classe et sa méthode.
    await until(async () => (await lens('Réussi').count()) === 2, 'classe');
    await cursor(page, 11);
    await page.keyboard.press('Control+F10');
    await page.waitForSelector('.output:has-text("test_param[2]")');
    const output = await page.locator('.output').textContent();
    expect(output).toContain('test_param[1] : réussi');
    expect(output).toContain('test_param[2] : en échec');
    await page.keyboard.press('Control+j');
    await cursor(page, 1);
    await page.keyboard.press('Control+F10');
    // L'échec rouvre le panneau, qui cache le dernier test dans cette petite fenêtre.
    await page.waitForSelector('.output:has-text("test_app.py : en échec")');
    await page.keyboard.press('Control+j');
    await until(async () => (await lens('En échec').count()) === 2 && (await lens('Réussi').count()) === 2, 'fichier entier');
    expect(errors).toEqual([]);
  });

  test.skipIf(!PERL)('couverture : mesure, lignes marquées, frappe, éditeur partagé, masquage', async (ctx) => {
    const root = project();
    writeFileSync(join(root, 'lib', 'Seul.pm'), 'package Seul;\nsub x { 1 }\n1;\n');
    const { page, errors, shot } = await launch(ctx, root);
    /** Marques par numéro de ligne, lues dans la marge de l'éditeur actif. */
    const marks = () => page.evaluate(() => {
      const out: Record<string, string> = {};
      const editor = (window as any).__triskell.editors.editor.getDomNode() as HTMLElement;
      for (const e of editor.querySelectorAll('.line-numbers')) {
        const kind = /cov-(\w+)/.exec(e.className)?.[1];
        if (kind) out[e.textContent!.trim()] = kind;
      }
      return JSON.stringify(out);
    });
    const shown = (expected: Record<string, string>, what: string) => {
      let seen = '';
      return until(async () => (seen = await marks()) === JSON.stringify(expected), what).catch((e) => {
        throw new Error(`${e.message} ; marques : ${seen}`);
      });
    };
    await openFile(page, 'main.go');
    await page.click('.activity [title="Tests"]');
    await page.waitForSelector('.test:has-text("TestAdd")');
    // Le texte non enregistré l'est avant la mesure.
    await cursor(page, 13);
    await page.keyboard.type('// fin');
    await page.click('.view:not([hidden]) [title="Lancer tous les tests avec la couverture"]');
    await page.waitForSelector('.coverage h2:has-text("Couverture : ")');
    expect(readFileSync(join(root, 'main.go'), 'utf8')).toContain('// fin');
    const go = { 6: 'hit', 7: 'hit', 11: 'miss' };
    await shown(go, 'marques Go');
    expect(await page.locator('.coverage .row:has-text("main.go") .percent').textContent()).toBe('66 %');
    expect(await page.locator('.coverage .row:has-text("Calc.pm") .percent').textContent()).toBe('100 %');
    await page.waitForSelector('.coverage .group:has-text("aucun test")');
    await page.waitForSelector('.coverage .row:has-text("Seul.pm")');
    await shot('couverture');
    // Insérer une ligne décale les marques ; modifier une ligne retire la sienne ; annuler ne la rend pas à tort.
    await cursor(page, 5);
    await page.evaluate(() => {
      const m = (window as any).__triskell.editors.editor.getModel();
      m.pushEditOperations([], [{ range: { startLineNumber: 3, startColumn: 1, endLineNumber: 3, endColumn: 1 }, text: '\n\n' }, { range: { startLineNumber: 7, startColumn: 2, endLineNumber: 7, endColumn: 2 }, text: 'x' }], () => null);
    });
    await shown({ 8: 'hit', 13: 'miss' }, 'marques décalées');
    await page.evaluate(() => (window as any).__triskell.editors.editor.trigger('test', 'undo'));
    await shown({ 6: 'hit', 11: 'miss' }, 'marques après annulation');
    // Les marques suivent le fichier de l'autre côté, et se posent sur un fichier ouvert ensuite.
    await page.keyboard.press('Control+\\');
    await page.waitForSelector('.split');
    await shown({ 6: 'hit', 11: 'miss' }, 'marques de l’autre côté');
    await page.click('.coverage .row:has-text("Calc.pm")');
    await page.waitForSelector('.tab.active:has-text("Calc.pm")');
    await shown({ 6: 'hit', 7: 'hit', 8: 'hit', 9: 'hit' }, 'marques Perl');
    await page.click('.coverage [title="Masquer la couverture"]');
    await shown({}, 'marques retirées');
    expect(await page.locator('.coverage').isVisible()).toBe(false);
    // Un seul test : le rapport ne parle pas des fichiers jamais chargés.
    await page.hover('.test:has-text("TestSkip")');
    await page.click('.test:has-text("TestSkip") [title="Lancer avec la couverture"]');
    await page.waitForSelector('.coverage .row:has-text("main.go") .percent:text("0 %")');
    expect(await page.locator('.coverage .group').count()).toBe(0);
    await openFile(page, 'main.go');
    await shown({ 6: 'miss', 7: 'miss', 11: 'miss' }, 'nouvelle mesure');
    expect(errors).toEqual([]);
  });

  test.skipIf(has('gopls'))('Go sans gopls : aide sur les paramètres, imports ajoutés et organisés', async (ctx) => {
    const root = project();
    const { page, errors, shot } = await launch(ctx, root);
    await openFile(page, 'main.go');
    await ready(page, 'triskell-go');
    const set = (text: string) => page.evaluate((t) => (window as any).__triskell.editors.editor.getModel().setValue(t), text);
    await set('package main\n\nimport "fmt"\n\nfunc main() {\n\t\n}\n');
    await cursor(page, 6, 2);
    await page.keyboard.type('fmt.Fprintf(');
    await page.waitForSelector('.parameter-hints-widget.visible .parameter.active:has-text("w io.Writer")');
    await page.keyboard.type('nil, ');
    await page.waitForSelector('.parameter-hints-widget.visible .parameter.active:has-text("format string")');
    await shot('go-parametres');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    // Choisir un membre d'un paquet absent l'importe.
    await page.keyboard.type('strings.ToUpp');
    await page.waitForSelector('.suggest-widget.visible .monaco-list-row.focused:has-text("ToUpper")');
    await shot('go-import');
    await page.keyboard.press('Enter');
    await until(async () => /import \(\n\t"fmt"\n\t"strings"\n\)/.test(await value(page)) && (await value(page)).includes('strings.ToUpper('), 'import ajouté');
    // Correction rapide, puis organisation complète.
    await set('package main\n\nimport "bytes"\n\nfunc main() {\n\tfmt.Println(os.Args)\n}\n');
    await until(async () => (await markers(page, 'main.go')).some((x) => x.includes('undefined: os')), 'erreur sur os');
    await cursor(page, 6, 15);
    // L'ampoule : les corrections sont connues. Une analyse qui se termine à cet instant peut encore refermer le menu.
    await page.waitForSelector('.lightBulbWidget');
    await until(async () => {
      await page.keyboard.press('Control+.');
      return page.waitForSelector('.action-widget :text("Importer \\"os\\"")', { timeout: 2000 }).then(() => true, () => false);
    }, 'correction proposée');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Shift+Alt+O');
    await until(async () => (await value(page)) === 'package main\n\nimport (\n\t"fmt"\n\t"os"\n)\n\nfunc main() {\n\tfmt.Println(os.Args)\n}\n', 'imports organisés');
    // « Canceled » : Monaco renonce à une première demande du menu.
    expect(errors.filter((e) => e !== 'Canceled')).toEqual([]);
  });

  test('Perl : références et renommage dans le projet', async (ctx) => {
    const root = project();
    const { page, errors, shot } = await launch(ctx, root);
    await openFile(page, 'main.pl');
    await ready(page, 'triskell-perl');
    const at = (line: number) => cursor(page, line, 20);
    await at(9); // Calc::add
    await page.keyboard.press('Shift+F12');
    await page.waitForSelector('.reference-zone-widget .monaco-list-row:has-text("calc.t")');
    await shot('perl-references');
    await page.keyboard.press('Escape');
    await at(9);
    await page.keyboard.press('F2');
    await page.waitForSelector('.rename-box input');
    expect(await page.inputValue('.rename-box input')).toBe('add');
    await page.fill('.rename-box input', 'plus');
    await page.keyboard.press('Enter');
    await until(async () => (await value(page)).includes('Calc::plus($i, 10)'), 'renommage');
    await page.keyboard.press('Control+Shift+S');
    await until(() => readFileSync(join(root, 'lib', 'Calc.pm'), 'utf8').includes('sub plus {') && readFileSync(join(root, 't', 'calc.t'), 'utf8').includes('Calc::plus(1, 2)'), 'fichiers enregistrés');
    expect(sh(root, 'perl', 'main.pl')).toContain('perl 15');
    // Un refus s'explique, et ne change rien.
    await openFile(page, 'main.pl');
    const before = await value(page);
    await cursor(page, 9, 9); // $r
    await page.keyboard.press('F2');
    await page.fill('.rename-box input', 'label');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.toast.error:has-text("changerait le sens")');
    expect(await value(page)).toBe(before);
    expect(errors).toEqual([]);
  });

  test('tâches : lancer, cliquer sur une erreur, relancer, arrêter', async (ctx) => {
    const root = project();
    mkdirSync(join(root, '.triskell'));
    writeFileSync(join(root, '.triskell', 'settings.json'), JSON.stringify({ tasks: [{ name: 'Attendre', command: 'echo pid $(cat /proc/$$/winpid 2>/dev/null || echo $$); echo x >> lancements; sleep 60' }] }));
    writeFileSync(join(root, 'Makefile'), 'verifier: ## Vérifier le code\n\t@echo "$(LONG)lib/Calc.pm:7:5: à revoir"; cat app.py | head -1; false\nrapide:\n\t@echo ok\nLONG = 日本 0123456789 0123456789 0123456789 0123456789 0123456789 0123456789 0123456789 0123456789 0123456789 0123456789 0123456789 \n');
    const { page, errors, shot } = await launch(ctx, root);
    const run = async (name: string) => {
      await page.keyboard.press('Control+Shift+B');
      await page.fill('.pick input', name);
      await page.waitForSelector(`.pick-item.active:has-text("${name}")`);
      await page.keyboard.press('Enter');
    };
    const screen = () => page.locator('.term:not([hidden]) .xterm-rows').innerText();
    // Le texte modifié est enregistré avant de lancer.
    await openFile(page, 'app.py');
    await cursor(page, 1);
    await page.keyboard.type('modifié = 1 #');
    await page.keyboard.press('Control+Shift+B');
    await page.waitForSelector('.pick-item:has-text("Vérifier le code")');
    await shot('taches-liste');
    await page.keyboard.press('Escape');
    await run('make verifier');
    await until(async () => /Échec \(code 2\)/.test(await screen()), 'fin de la tâche');
    expect(await screen()).toContain('modifié = 1');
    expect(await page.locator('.term-list .task-failed').count()).toBe(1);
    await shot('taches-echec');
    // Clic sur « lib/Calc.pm:7:5 », après des caractères larges et peut-être coupé par le bord.
    const link = await page.evaluate(() => {
      const row = [...document.querySelectorAll('.term:not([hidden]) .xterm-rows > div')].find((r) => r.textContent!.includes('7:5'))!;
      const range = document.createRange();
      const nodes = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
      for (let n = nodes.nextNode(); n; n = nodes.nextNode()) {
        const at = n.textContent!.indexOf('7:5');
        if (at < 0) continue;
        range.setStart(n, at);
        range.setEnd(n, at + 1);
      }
      const { x, y, width, height } = range.getBoundingClientRect();
      return { x: x + width / 2, y: y + height / 2 };
    });
    await page.mouse.move(link.x - 3, link.y);
    await page.mouse.move(link.x, link.y);
    await page.waitForSelector('.xterm-cursor-pointer');
    await shot('taches-lien');
    await page.mouse.click(link.x, link.y);
    await page.waitForSelector('.tab.active:has-text("Calc.pm")');
    expect(await page.evaluate(() => (window as any).__triskell.editors.editor.getPosition())).toMatchObject({ lineNumber: 7, column: 5 });
    // Relancer reprend la même place ; une tâche très courte n'est pas perdue.
    await page.click('[title="Relancer la tâche"]');
    await until(async () => /Échec/.test(await screen()), 'tâche relancée');
    expect(await page.locator('.term').count()).toBe(1);
    for (let i = 0; i < 5; i++) {
      await run('make rapide');
      await until(async () => /ok[^]*Terminée/.test(await screen()), 'tâche courte');
    }
    expect(await page.locator('.term').count()).toBe(2);
    // Une tâche en cours est arrêtée avant d'être relancée, puis par le bouton.
    await run('Attendre');
    const pid = async () => /pid (\d+)/.exec(await screen())?.[1];
    const first = await until(pid, 'tâche longue');
    // La dernière tâche est en tête de liste.
    await page.keyboard.press('Control+Shift+B');
    await page.waitForSelector('.pick-item.active:has-text("Attendre")');
    await page.keyboard.press('Enter');
    const second = await until(async () => ((await pid()) !== first ? pid() : undefined), 'tâche longue relancée');
    expect(alive(first)).toBe(false);
    // La tâche écrit ce fichier juste après avoir affiché son numéro.
    await until(() => readFileSync(join(root, 'lancements'), 'utf8') === 'x\nx\n', 'second lancement noté');
    await page.click('[title="Arrêter la tâche"]');
    await until(async () => /Arrêtée/.test(await screen()), 'tâche arrêtée');
    expect(alive(second)).toBe(false);
    // Exécuter un fichier ouvre un vrai terminal, pas celui d'une tâche.
    await openFile(page, 'main.pl');
    await page.keyboard.press('Control+F5');
    await until(async () => (await screen()).includes('perl 15'), 'exécution à côté des tâches');
    expect(await page.locator('.term').count()).toBe(4);
    await shot('taches-onglets');
    await page.click('.term-list button:has-text("Attendre")');
    await page.click('[title="Fermer ce terminal"]');
    await until(async () => (await page.locator('.term').count()) === 3, 'terminal fermé');
    expect(errors).toEqual([]);
  });

  test.for(['dark', 'light'])('menus contextuels opaques et lisibles (%s)', async (theme, ctx) => {
    const { page, shot } = await launch(ctx, project(), { theme });
    // Le fond peut être peint par un parent, mais sans sortir du menu (parentElement s'arrête au shadow DOM).
    const paint = (selector: string) =>
      page.locator(selector).first().evaluate((el) => {
        const color = getComputedStyle(el.querySelector('button, .action-label')!).color;
        let background = 'aucun';
        for (let e: Element | null = el; e && e !== document.body; e = e.parentElement) {
          const c = getComputedStyle(e).backgroundColor;
          if (c !== 'rgba(0, 0, 0, 0)') {
            background = c;
            break;
          }
        }
        return { background, color };
      });
    await openFile(page, 'main.go');
    await page.click('.tree .row:has-text("app.py")', { button: 'right' });
    await page.waitForSelector('.context-menu');
    await shot(`menu-explorateur-${theme}`);
    const explorer = await paint('.context-menu');
    await page.keyboard.press('Escape');
    await page.click('.view-line >> nth=2', { button: 'right' });
    await page.waitForSelector('.monaco-menu .action-label');
    await shot(`menu-editeur-${theme}`);
    const editor = await paint('.monaco-menu');
    for (const menu of [explorer, editor]) {
      expect(menu.background).toMatch(/^rgb\(/);
      expect(menu.color).not.toBe(menu.background);
    }
  });

  test('historique Git : recherche, comparaison de branches et de commits', async (ctx) => {
    const root = small({ 'texte.txt': 'départ\n' });
    const git = (...args: string[]) => sh(root, 'git', ...args).trim();
    git('init', '-q', '-b', 'master');
    for (const [k, v] of [['user.email', 't@example.com'], ['user.name', 'Alice'], ['commit.gpgsign', 'false'], ['core.autocrlf', 'false']]) git('config', k, v);
    let time = 1_700_000_000;
    const commit = (message: string, author = 'Alice <a@example.com>') => {
      git('add', '-A');
      git('commit', '-qm', message, `--author=${author}`, `--date=${(time += 100)} +0000`);
      return git('rev-parse', 'HEAD');
    };
    const first = commit('départ');
    git('switch', '-qc', 'autre');
    writeFileSync(join(root, 'texte.txt'), 'autre version\n');
    commit('travail de Bruno', 'Bruno <b@example.com>');
    git('switch', '-q', 'master');
    writeFileSync(join(root, 'ici.txt'), 'ici\n');
    commit('ajout ici');

    const { page, errors, shot } = await launch(ctx, root);
    await page.click('.activity [title="Git"]');
    const view = page.locator('.view:not([hidden])');
    const subjects = async () => (await view.locator('.git-history .commit > span:not(.ref)').allInnerTexts()).join('|');
    const field = view.locator('.git-history input[type="search"]');
    await ctx.expect.poll(subjects, { timeout: patience(10_000) }).toBe('ajout ici|départ');

    // La frappe continue pendant que la liste se refait ; Échap rend tout l'historique.
    await field.click();
    await page.keyboard.type('bruno', { delay: 120 });
    await view.locator('.git-history :text("Aucun commit trouvé")').waitFor();
    expect(await field.inputValue()).toBe('bruno');
    await view.locator('button:has-text("Chercher dans toutes les branches")').click();
    await ctx.expect.poll(subjects, { timeout: patience(10_000) }).toBe('travail de Bruno');
    await shot('git-recherche');
    await field.focus();
    await page.keyboard.press('Escape');
    await ctx.expect.poll(subjects, { timeout: patience(10_000) }).toContain('départ');
    await page.keyboard.type(first.slice(0, 8), { delay: 30 });
    await ctx.expect.poll(subjects, { timeout: patience(10_000) }).toBe('départ');
    await page.keyboard.press('Escape');

    // Branche comparée à l'actuelle.
    await view.locator('button.group:has-text("Branches")').click();
    const row = view.locator('.git-branches .row:has-text("autre")');
    await row.hover();
    await row.locator('[title="Comparer avec la branche actuelle"]').click();
    const compared = view.locator('.git-compare');
    await compared.locator('text=master → autre').waitFor();
    const files = async () => (await compared.locator('.commit-detail .row').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim()).join('|');
    await ctx.expect.poll(files, { timeout: patience(10_000) }).toBe('D ici.txt|M texte.txt');
    await compared.locator('.row:has-text("Seulement dans autre")').click();
    await compared.locator('.commit:has-text("travail de Bruno")').waitFor();
    await compared.locator('text=Seulement ce qu’apporte autre').click();
    await ctx.expect.poll(files, { timeout: patience(10_000) }).toBe('M texte.txt');
    await shot('git-comparaison');
    await compared.locator('.commit-detail .row:has-text("texte.txt")').click();
    await page.waitForSelector('.tab.active:has-text("texte.txt (master → autre)")');

    // La branche avance : la comparaison suit.
    writeFileSync(join(root, 'neuf.txt'), 'tout neuf\n');
    commit('encore ici');
    await compared.locator('.row:has-text("Seulement dans master")').filter({ hasText: '2 commit(s)' }).waitFor();
    expect(await files()).toBe('M texte.txt');
    await compared.locator('[title="Inverser le sens"]').click();
    await compared.locator('text=autre → master').waitFor();
    await ctx.expect.poll(files, { timeout: patience(10_000) }).toBe('A ici.txt|A neuf.txt|M texte.txt');

    // Deux commits : du plus ancien au plus récent, quel que soit l'ordre choisi.
    await view.locator('.git-history .commit:has-text("encore ici")').click({ button: 'right' });
    await page.click('.context-menu button:has-text("Comparer avec…")');
    await page.fill('.pick input', first.slice(0, 7));
    await page.waitForSelector('.pick-item.active:has-text("départ")');
    await page.keyboard.press('Enter');
    await compared.locator(`text=${first.slice(0, 7)} → `).waitFor();
    await ctx.expect.poll(files, { timeout: patience(10_000) }).toBe('A ici.txt|A neuf.txt');
    await compared.locator('[title="Fermer la comparaison"]').click();
    await compared.waitFor({ state: 'detached' });

    // Depuis la palette, vue Git fermée.
    await page.click('.activity [title="Explorateur"]');
    await page.evaluate(() => (window as any).__triskell.runCommand('git.search'));
    await ctx.expect.poll(() => field.evaluate((e) => e === document.activeElement), { timeout: patience(10_000) }).toBe(true);
    await page.evaluate(() => (window as any).__triskell.runCommand('git.compare'));
    await page.fill('.pick input', 'master');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.pick input[placeholder="Comparer « master » avec"]');
    await page.keyboard.press('Escape');
    expect(errors).toEqual([]);
  });

  test('versions d’un fichier depuis l’éditeur, historique au clic droit, auteurs gardés et cliquables', async (ctx) => {
    const lines = Array.from({ length: 12 }, (_, i) => `ligne ${i + 1}`);
    const body = (change: Record<number, string> = {}) => `${lines.map((l, i) => change[i + 1] ?? l).join('\n')}\n`;
    const root = small({ 'vieux.txt': body() });
    const git = (...args: string[]) => sh(root, 'git', ...args).trim();
    git('init', '-q', '-b', 'master');
    for (const [k, v] of [['user.email', 't@example.com'], ['user.name', 'Alice'], ['commit.gpgsign', 'false'], ['core.autocrlf', 'false']]) git('config', k, v);
    const commit = (message: string) => (git('add', '-A'), git('commit', '-qm', message));
    commit('départ');
    writeFileSync(join(root, 'vieux.txt'), body({ 2: 'deux' }));
    commit('retouche');
    git('mv', 'vieux.txt', 'neuf.txt');
    writeFileSync(join(root, 'neuf.txt'), body({ 2: 'deux', 9: 'neuf' }));
    commit('renomme');
    writeFileSync(join(root, 'long.txt'), Array.from({ length: 3000 }, (_, i) => `l${i + 1}\n`).join(''));
    commit('long');

    const { page, errors, shot, app, home } = await launch(ctx, root);
    const soon = <T>(read: () => Promise<T>) => ctx.expect.poll(read, { timeout: patience(10_000) });
    const menu = async (label: string) => {
      // Sur le texte : Monaco n'ouvre pas de menu sur le nom de l'auteur, que le milieu de la ligne atteint dans une petite fenêtre.
      await page.locator('.editor-group.focused .view-line').first().click({ button: 'right', position: { x: 10, y: 8 } });
      await page.waitForTimeout(400);
      await page.click(`.monaco-menu .action-label:has-text("${label}")`);
    };
    const bar = page.locator('.diff-tools:has(.version)');
    const label = () => bar.locator('.version').innerText();
    // Les deux textes de la comparaison affichée.
    const sides = () => page.evaluate(() => {
      const model = (window as any).__triskell.editors.groups.find((g: any) => g.active?.key.endsWith('(versions)')).diffEditor.getModel();
      return [model.original, model.modified].map((m) => m.getValue() as string);
    });
    const older = bar.locator('[title="Version plus ancienne"]');
    const newer = bar.locator('[title="Version plus récente"]');

    // Rien en cours : le dernier commit, renommage compris, puis les précédents.
    await page.waitForSelector('.status button:has-text("master")');
    await openFile(page, 'neuf.txt');
    await menu('Git : comparer avec la version précédente');
    await soon(label).toContain('renomme · renommé depuis vieux.txt');
    expect(await sides()).toEqual([body({ 2: 'deux' }), body({ 2: 'deux', 9: 'neuf' })]);
    expect(await newer.isDisabled()).toBe(true);
    await older.click();
    await soon(label).toContain('retouche');
    expect(await sides()).toEqual([body(), body({ 2: 'deux' })]);
    await shot('versions');
    await older.click();
    await soon(label).toContain('départ');
    expect(await sides()).toEqual(['', body()]);
    expect(await older.isDisabled()).toBe(true);
    expect(await page.locator('.tab').count()).toBe(2);
    await newer.click();
    await soon(label).toContain('retouche');
    await bar.locator('text=Voir le commit').click();
    await page.waitForSelector('.git-pinned .commit-detail:has-text("retouche")');

    // Texte modifié, même pas enregistré : comparé au dernier commit.
    await page.click('.tab:has-text("neuf.txt") >> nth=0');
    await cursor(page, 5);
    await page.keyboard.press('End');
    await page.keyboard.type(' bis');
    await menu('Git : comparer avec la version précédente');
    await soon(label).toContain('Vos modifications');
    expect(await sides()).toEqual([body({ 2: 'deux', 9: 'neuf' }), body({ 2: 'deux', 5: 'ligne 5 bis', 9: 'neuf' })]);
    await older.click();
    await soon(label).toContain('renomme');

    // Historique du fichier, puis colonne des auteurs, cliquable.
    await page.click('.tab:has-text("neuf.txt") >> nth=0');
    await page.keyboard.press('Control+z');
    await page.keyboard.press('Control+s');
    await menu('Git : historique du fichier');
    await page.waitForSelector('.git-history button.group:has-text("Historique : neuf.txt")');
    await page.waitForSelector('.git-history .commit:has-text("départ")');
    await menu('Git : afficher ou masquer l’auteur de chaque ligne');
    await page.waitForSelector('.blame-column:has-text("Alice")');
    await shot('auteurs');
    await page.locator('.blame-column[title^="retouche"]').first().click();
    await page.waitForSelector('.git-pinned .commit-detail:has-text("retouche")');

    // Deux comparaisons côte à côte : chaque barre agit sur la sienne.
    writeFileSync(join(root, 'neuf.txt'), body({ 1: 'un', 2: 'deux', 9: 'neuf', 12: 'douze' }));
    await page.locator('.tab:has-text("(versions)")').click();
    await page.click('.tab:has-text("neuf.txt") >> nth=0');
    await page.keyboard.press('Control+\\');
    await page.waitForSelector('.editor-group >> nth=1');
    await page.locator('.editor-group').first().locator('.tab:has-text("(versions)")').click();
    await page.locator('.editor-group').nth(1).locator('.view-line').first().click();
    await page.locator('.git-changes .row:has-text("neuf.txt")').click();
    const blocks = page.locator('.diff-tools:has-text("Indexer ce bloc")');
    await blocks.locator('text=sur 2').waitFor();
    await blocks.locator('[title="Bloc suivant"]').click();
    await blocks.locator('text=Bloc 2 sur 2').waitFor();
    await bar.waitFor();
    await blocks.locator('text=Indexer ce bloc').click();
    await until(() => git('diff', '--cached').includes('+douze'), 'bloc indexé');
    expect(git('diff', '--cached')).not.toContain('+un');
    expect(errors).toEqual([]);

    // La colonne revient au lancement suivant.
    await app.evaluate(({ app }) => app.quit()).catch(() => {});
    const again = await launch(ctx, root, { home });
    await openFile(again.page, 'neuf.txt');
    await again.page.waitForSelector('.blame-column:has-text("Alice")');
    // Seules les lignes proches de l'écran la portent, mais elle suit le défilement.
    await openFile(again.page, 'long.txt');
    await again.page.waitForSelector('.view-line:has-text("l5")');
    await again.page.waitForSelector('.editor-group:has(.tab.active:has-text("long.txt")) .blame-column:has-text("Alice")');
    const bare = (line: number) => again.page.evaluate(async (l) => {
      (window as any).__triskell.editors.editor.revealLineInCenter(l, 1);
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const group = [...document.querySelectorAll('.editor-group')].find((g) => g.querySelector('.tab.active')!.textContent!.includes('long.txt'))!;
      const cells = [...group.querySelectorAll('.blame-column')].map((c) => c.getBoundingClientRect());
      const host = group.querySelector('.editor-host')!.getBoundingClientRect();
      const middles = [...group.querySelectorAll('.view-line')].filter((v) => /l\d/.test(v.textContent!)).map((v) => v.getBoundingClientRect()).map((v) => (v.top + v.bottom) / 2);
      return middles.filter((y) => y > host.top && y < host.bottom && !cells.some((c) => c.top <= y && c.bottom >= y)).length;
    }, line);
    for (const line of [1500, 3000, 1]) expect(await bare(line)).toBe(0);
  });

  test('clic droit dans le code : afficher le fichier dans l’explorateur', async (ctx) => {
    const root = small({ 'a.txt': 'a\n' });
    mkdirSync(join(root, 'un', 'deux'), { recursive: true });
    writeFileSync(join(root, 'un', 'deux', 'cible.txt'), 'cible\n');
    // De quoi faire sortir la cible de l'écran.
    for (let i = 0; i < 80; i++) writeFileSync(join(root, 'un', 'deux', `b${i}.txt`), '');
    const { page, errors, shot } = await launch(ctx, root);
    const reveal = async () => {
      await page.click('.editor-group .view-line >> nth=0', { button: 'right' });
      // Monaco ignore les clics qui suivent aussitôt l'ouverture du menu.
      await page.waitForTimeout(400);
      await page.click('.monaco-menu .action-label:has-text("Afficher dans l’explorateur")');
    };
    const row = page.locator('.tree .row.selected[data-title="un/deux/cible.txt"]');
    const focused = () => page.evaluate(() => (document.activeElement as HTMLElement).dataset.title);
    await openFile(page, 'cible.txt');
    await row.waitFor();
    // Dossier replié, puis autre vue, puis barre latérale masquée.
    await page.click('.tree .row[data-title="un"]');
    await row.waitFor({ state: 'detached' });
    await reveal();
    await row.waitFor();
    await ctx.expect.poll(focused, { timeout: patience(10_000) }).toBe('un/deux/cible.txt');
    await page.click('.activity button[title="Git"]');
    await row.waitFor({ state: 'hidden' });
    await reveal();
    await row.waitFor();
    await page.click('.activity button[title="Explorateur"]');
    await row.waitFor({ state: 'hidden' });
    await reveal();
    await row.waitFor();
    // Arbre défilé loin du fichier.
    const inSight = () => row.evaluate((r) => { const [a, b] = [r.getBoundingClientRect(), r.closest('.tree')!.getBoundingClientRect()]; return a.top >= b.top && a.bottom <= b.bottom; });
    await page.evaluate(() => document.querySelector('.tree .row')!.scrollIntoView());
    expect(await inSight()).toBe(false);
    await reveal();
    await ctx.expect.poll(inSight, { timeout: patience(10_000) }).toBe(true);
    await shot('afficher-explorateur');
    // Un nouveau fichier n'est encore nulle part.
    await page.keyboard.press('Control+n');
    await page.waitForSelector('.tab.active:has-text("Nouveau fichier")');
    await reveal();
    await page.waitForSelector('.toast:has-text("Aucun fichier enregistré")');
    expect(errors).toEqual([]);
  });

  test('dossier non approuvé : édition possible, exécution refusée', async (ctx) => {
    const root = project();
    const { page, errors } = await launch(ctx, root, { trusted: false });
    await openFile(page, 'main.pl');
    await page.keyboard.press('Control+F5');
    await page.waitForSelector('.toast.error:has-text("non approuvé")');
    expect(await page.locator('.server').count()).toBe(0);
    const call = (method: string, ...args: unknown[]) => page.evaluate(([m, a]) => (window as any).triskell.call(m, a).then(() => 'ok', (e: Error) => e.message), [method, args] as const);
    expect(await call('termCreate', 80, 24)).toContain('non approuvé');
    expect(await call('tasks')).toContain('non approuvé');
    expect(await call('termLocate', 1, '/etc/passwd')).toContain('non approuvé');
    expect(await call('writeFile', '/tmp/evasion.txt', 'x')).toContain('Écriture refusée');
    expect(await call('writeFile', `${root}/../evasion.txt`, 'x')).toContain('Écriture refusée');
    expect(await call('constructor')).toContain('Méthode inconnue');
    expect(await call('writeFile', join(root, 'neuf.txt'), 'x')).toBe('ok');
    expect(errors).toEqual([]);
  });
});

describe.skipIf(!canServe).concurrent('dossier distant par SSH', () => {
  // Un serveur par test : le premier coupe toutes les connexions du sien.
  let servers: Server[] = [];
  beforeAll(async () => void (servers = await Promise.all(Array.from({ length: 10 }, () => startServer()))));
  afterAll(() => servers.forEach((s) => s.stop()));
  /** Le ssh de Windows ne partage pas ses connexions : ce mode s'essaie aussi ici, chacun avec son serveur. */
  const modes = (shared: number, separate: number): { mode: string; index: number; more: Record<string, string> }[] => [
    { mode: 'connexion partagée', index: shared, more: {} },
    { mode: 'connexions séparées', index: separate, more: { TRISKELL_SSH_SEPARATE: '1' } },
  ];
  const connected = (page: Page) => page.waitForSelector('.workbench:not([hidden]) .tree .row', { timeout: patience(45_000) });
  const terminal = (page: Page) => page.evaluate(() => [...document.querySelectorAll('.term:not([hidden]) .xterm-rows > div')].map((d) => d.textContent).join('\n'));

  test('commande de test SSH : sur le serveur, ou remplacée par « remote »', async (ctx) => {
    const root = project();
    mkdirSync(join(root, '.triskell'));
    const file = join(root, '.triskell', 'settings.json');
    // XDG_CACHE_HOME n'a cette valeur que sur le serveur de test.
    const command = "echo \"cache:$XDG_CACHE_HOME\"; go test -v -run '^{TestName}$' ./{Dir}";
    const write = (go: object) => writeFileSync(file, JSON.stringify({ testCommands: { go } }));
    write({ command, remote: true });
    const { page, errors } = await launch(ctx, `ssh://essai${root}`, { env: servers[3].env, wait: false });
    await connected(page);
    await openFile(page, 'main_test.go');
    const run = async () => {
      await cursor(page, 5);
      await page.keyboard.press('Control+F10');
    };
    await run();
    const lens = page.locator('.codelens-decoration a').filter({ hasText: 'Réussi' });
    await lens.waitFor({ timeout: patience(30_000) });
    const shown = (await terminal(page)).replace(/\n/g, '');
    expect(shown).toContain('Sur essai');
    expect(shown).toContain(`cache:${servers[3].cache}`);

    // La fenêtre relit les réglages modifiés par un autre programme.
    const applied = (value: unknown) => until(() => page.evaluate((v) => JSON.stringify((window as any).__triskell.workspace.settings.testCommands.go.remote) === v, JSON.stringify(value)), 'réglages relus');
    write({ command: 'exit 1', remote: `echo distante; ${command}` });
    await applied(`echo distante; ${command}`);
    await run();
    await until(async () => /^distante$/m.test(await terminal(page)), 'commande « remote »');
    await lens.waitFor();

    // Lanceur intégré : aucun nouveau terminal.
    write({ command: 'exit 1', remote: false });
    await applied(false);
    await page.click('[title="Fermer ce terminal"]');
    // « exit 1 » donnerait un échec : seul le lanceur intégré peut dire que ce test est ignoré.
    const line = readFileSync(join(root, 'main_test.go'), 'utf8').split('\n').findIndex((l) => l.includes('func TestSkip')) + 1;
    await cursor(page, line);
    await page.evaluate((l) => (window as any).__triskell.editors.editor.revealLineInCenter(l), line);
    await page.keyboard.press('Control+F10');
    await page.locator('.codelens-decoration a').filter({ hasText: 'Ignoré' }).waitFor({ timeout: patience(30_000) });
    expect(await page.locator('.term').count()).toBe(0);
    expect(errors).toEqual([]);
  });

  test('explorateur : add, commit et fichier remplacé, faits dans un autre terminal, plusieurs fois', async (ctx) => {
    const root = small({ 'a.txt': 'a\n', 'b.txt': 'b\n' });
    const git = (...args: string[]) => sh(root, 'git', ...args);
    for (const args of [['init', '-q', '-b', 'master'], ['config', 'user.email', 't@example.com'], ['config', 'user.name', 'T'], ['config', 'commit.gpgsign', 'false'], ['add', '-A'], ['commit', '-qm', 'départ']]) git(...args);
    const { page, errors } = await launch(ctx, `ssh://essai${root}`, { env: servers[9].env, wait: false });
    await connected(page);
    await openFile(page, 'b.txt');
    const mark = async (expected: string, what: string) => {
      await until(async () => (await page.getAttribute('.tree .row[data-title="a.txt"]', 'data-mark') ?? '') === expected, what);
      await page.waitForTimeout(500);
    };
    // Le premier passage marchait : Node perdait les fichiers au deuxième remplacement.
    for (const n of [1, 2, 3]) {
      writeFileSync(join(root, 'a.txt'), `${n}\n`);
      await mark('M', `modifié ${n}`);
      git('add', 'a.txt');
      await page.waitForTimeout(500);
      git('commit', '-qm', `n${n}`);
      await mark('', `validé ${n}`);
      writeFileSync(join(root, '.neuf'), `texte ${n}\n`);
      renameSync(join(root, '.neuf'), join(root, 'b.txt'));
      await until(async () => (await value(page)) === `texte ${n}\n`, `fichier remplacé relu ${n}`);
      git('commit', '-qam', `b${n}`);
    }
    expect(errors).toEqual([]);
  });

  test.for(modes(4, 6))('ports redirigés, liens du terminal, anciennes copies effacées ($mode)', async ({ index, more }, ctx) => {
    const server = servers[index];
    const root = project();
    const cache = join(server.cache, 'triskell');
    const old = new Date(Date.now() - 3 * 86_400_000);
    for (const name of ['agent-vieux', 'node-v1', 'agent-recent', 'agent-ouvert']) {
      mkdirSync(join(cache, name), { recursive: true });
      writeFileSync(join(cache, name, 'x.js'), 'setInterval(() => {}, 1000)');
      if (name !== 'agent-recent') utimesSync(join(cache, name), old, old);
    }
    // Une autre fenêtre, d'une version précédente, tourne encore.
    const other = spawn(process.execPath, [join(cache, 'agent-ouvert', 'x.js')], { stdio: 'ignore' });
    const listen = (host: string, text: string) => new Promise<{ port: number; close(): void }>((resolve) => {
      const s = createServer((_q, r) => r.end(text)).listen(0, host, () => resolve({ port: (s.address() as { port: number }).port, close: () => (s.closeAllConnections(), s.close()) }));
    });
    const [web, second] = await Promise.all([listen('127.0.0.1', 'service'), listen('127.0.0.2', 'autre')]);
    ctx.onTestFinished(() => (other.kill(), web.close(), second.close()));

    const { app, page, errors, shot } = await launch(ctx, `ssh://essai${root}`, { env: { ...server.env, ...more }, wait: false });
    await connected(page);
    await until(() => !existsSync(join(cache, 'agent-vieux')) && !existsSync(join(cache, 'node-v1')), 'anciennes copies effacées');
    expect(readdirSync(cache).filter((n) => /recent|ouvert/.test(n)).sort()).toEqual(['agent-ouvert', 'agent-recent']);
    expect(readdirSync(cache)).toHaveLength(4);

    await app.evaluate(({ shell }) => {
      (globalThis as any).opened = [];
      shell.openExternal = async (url: string) => void (globalThis as any).opened.push(url);
    });
    const opened = () => app.evaluate(() => (globalThis as any).opened as string[]);
    const get = (port: number | string) => new Promise<string>((resolve) => {
      // Sans garder la connexion : ssh laisse finir celles qui sont ouvertes.
      httpGet({ host: '127.0.0.1', port, agent: false }, (r) => r.setEncoding('utf8').on('data', resolve)).on('error', () => resolve('fermé'));
    });
    const button = page.locator('.status button[title^="Ports du serveur"]');
    const shown = async () => (await button.innerText()).trim();
    expect(await shown()).toBe('Ports');

    // Choisi dans la liste du serveur. Le poste est ici le serveur : ce port y est pris, un autre est donné.
    await button.click();
    await page.waitForSelector(`.pick-item:has-text("${web.port}")`);
    await shot('ports-liste');
    await page.fill('.pick input', String(web.port));
    await page.keyboard.press('Enter');
    await page.waitForSelector(`.toast:has-text("Port ${web.port} de essai")`);
    const local = /Ports : (\d+)$/.exec(await shown())![1];
    expect(Number(local)).not.toBe(web.port);
    expect(await get(local)).toBe('service');
    await page.click('.toast button:has-text("Ouvrir")');
    await until(async () => (await opened()).length === 1, 'navigateur');
    expect(await opened()).toEqual([`http://localhost:${local}/`]);

    // Autre machine vue du serveur : le numéro est libre, il est gardé. La saisie passe avant ce qui lui ressemble.
    await button.click();
    await page.click('.pick-item:has-text("Rediriger un autre port")');
    await page.waitForSelector(`.pick-item:has-text("${web.port}")`);
    await page.fill('.pick input', `127.0.0.2:${second.port}`);
    await page.keyboard.press('Enter');
    await until(async () => (await shown()) === `Ports : ${local}, ${second.port}`, 'second port');
    expect(await get(second.port)).toBe('autre');

    // Lien « localhost » dans le terminal : la redirection existante sert.
    await page.keyboard.press('Control+Shift+T');
    await page.waitForSelector('.term .xterm-rows');
    await page.keyboard.type(`clear; echo "@@ http://localhost:${web.port}/page."\n`);
    const row = page.locator('.term:not([hidden]) .xterm-rows > div').filter({ hasText: /^@@ http/ });
    await row.waitFor();
    const at = await row.evaluate((r) => {
      const range = document.createRange();
      range.selectNodeContents(r);
      const { x, y, height } = range.getBoundingClientRect();
      return { x: x + 60, y: y + height / 2 };
    });
    await page.mouse.move(at.x - 4, at.y);
    await page.mouse.move(at.x, at.y);
    await page.waitForSelector('.xterm-cursor-pointer');
    await page.mouse.click(at.x, at.y);
    await until(async () => (await opened()).length === 2, 'lien ouvert');
    expect((await opened())[1]).toBe(`http://localhost:${local}/page`);
    await shot('ports');

    // Coupure : les redirections s'arrêtent, puis reviennent aux mêmes numéros.
    server.cut();
    await page.waitForSelector('.remote-lost:not([hidden])');
    await until(async () => (await get(local)) === 'fermé', 'port fermé');
    await page.click('.remote-lost button');
    await page.waitForSelector('.remote-lost', { state: 'hidden', timeout: patience(20_000) });
    await until(async () => (await get(local)) === 'service' && (await get(second.port)) === 'autre', 'ports rétablis');
    await until(async () => (await shown()).includes(local), 'ports affichés');

    // Arrêt, puis un port où rien n'écoute.
    await button.click();
    await page.click(`.pick-item:has-text("localhost:${local}")`);
    await page.click('.pick-item:has-text("Arrêter")');
    await until(async () => (await shown()) === `Ports : ${second.port}`, 'redirection arrêtée');
    expect([await get(local), await get(second.port)]).toEqual(['fermé', 'autre']);
    const call = (method: string, ...args: unknown[]) => page.evaluate(([m, a]) => (window as any).triskell.call(m, a), [method, args] as const);
    expect((await call('remoteForward', '127.0.0.3:1')).answers).toBe(false);
    expect((await call('remoteForward', String(web.port))).answers).toBe(true);
    await app.close();
    await until(async () => (await get(second.port)) === 'fermé', 'ports libérés à la fermeture');
    expect(errors.filter((e) => !/perdue/.test(e))).toEqual([]);
  });

  test('plusieurs dossiers du même serveur', async (ctx) => {
    const server = servers[8];
    const root = project();
    const other = small({ 'autre.txt': 'ailleurs\n', 'faux.py': 'print(inconnu)\n' });
    const name = other.split('/').pop()!;
    const { app, page, errors, home } = await launch(ctx, `ssh://essai${root}`, { env: server.env, wait: false });
    await connected(page);
    const refused = await page.evaluate((p) => (window as any).triskell.call('addFolder', [p]).then(() => '', (e: Error) => e.message), other);
    expect(refused).toContain('même serveur');
    await page.click('.sidebar button[title^="Ajouter un dossier"]');
    await page.waitForSelector('.pick-item:has-text("Ajouter ce dossier")');
    await page.fill('.pick input', other);
    await page.keyboard.press('Enter');
    await page.click(`.pick-item:has-text("Ajouter ce dossier"):has-text("${other}")`);
    await page.waitForSelector(`.tree .row.root:has-text("${name}")`);
    await openFile(page, 'autre.txt');
    await cursor(page, 1);
    await page.keyboard.type('modifié ');
    await page.keyboard.press('Control+s');
    await until(() => readFileSync(join(other, 'autre.txt'), 'utf8') === 'modifié ailleurs\n', 'enregistré sur le serveur');
    await until(() => existsSync(join(home, 'sessions')) && readdirSync(join(home, 'sessions')).some((f) => readFileSync(join(home, 'sessions', f), 'utf8').includes('autre.txt')), 'session');
    // Langages et terminal du second projet, sur le serveur.
    await openFile(page, 'faux.py');
    await until(async () => (await markers(page, 'faux.py')).some((m) => m.includes('inconnu')), 'erreur du second projet', 20_000);
    await page.evaluate(() => (window as any).__triskell.runCommand('terminal.new'));
    await page.waitForSelector('.term:not([hidden]) .xterm-helper-textarea');
    await page.waitForTimeout(1000);
    await page.keyboard.type('pwd > ou.txt');
    await page.keyboard.press('Enter');
    await until(() => existsSync(join(other, 'ou.txt')) && readFileSync(join(other, 'ou.txt'), 'utf8').trim() === other, 'terminal dans son projet');
    // Dans le terminal, Ctrl+P appartient au shell.
    await page.click('.tab:has-text("autre.txt")');
    sh(other, 'git', 'init', '-q', '-b', 'distante');
    await page.click('.activity [title="Git"]');
    await page.click('.view:not([hidden]) > header [title="Actualiser"]');
    await page.locator('.repo').nth(1).locator('.git-changes .row:has-text("autre.txt")').waitFor();
    await page.waitForSelector(`.status button:has-text("${name} : distante")`);
    await until(() => readdirSync(join(home, 'sessions')).some((f) => JSON.parse(readFileSync(join(home, 'sessions', f), 'utf8')).active?.endsWith('autre.txt')), 'session à jour');
    expect(errors).toEqual([]);
    await app.evaluate(({ app }) => app.exit(0)).catch(() => {});
    const again = await launch(ctx, `ssh://essai${root}`, { env: server.env, wait: false, home });
    await connected(again.page);
    await again.page.waitForSelector(`.tree .row.root:has-text("${name}")`);
    await again.page.waitForSelector('.tab.active:has-text("autre.txt")');
    expect(await again.page.locator('.tab.active .codicon-lock').count()).toBe(0);
    expect(again.errors).toEqual([]);
  });

  test('ouverture, langages, terminal, tests, Git et reconnexion', async (ctx) => {
    const [server] = servers;
    const root = project();
    sh(root, 'git', 'init', '-q');
    const uri = `ssh://essai${root}`;
    const { app, page, errors, shot, home } = await launch(ctx, uri, { env: server.env, wait: false });
    await connected(page);
    expect(await page.locator('.status .remote').textContent()).toContain('SSH : essai');
    expect(readdirSync(join(server.cache, 'triskell')).some((n) => n.startsWith('node-'))).toBe(true);
    // Le thème vient du poste, le Python des réglages du serveur.
    const settings: any = await page.evaluate(() => (window as any).triskell.call('settings', []));
    expect([settings.theme, settings.tools.python]).toEqual(['dark', DEBUG_PYTHON]);

    for (const [file, name, code, expected] of [
      ['app.py', 'basedpyright', 'print(inconnu)\n', 'inconnu'],
      ['main.pl', 'perlnavigator', 'use strict;\nuse lib "lib";\nuse Calc;\nCalc::nope();\n', 'Calc::nope'],
      ['main.go', has('gopls') ? 'gopls' : 'triskell-go', 'package main\n\nfunc main() {\n\tpasLa()\n}\n', 'pasLa'],
    ] as const) {
      await openFile(page, file);
      await ready(page, name);
      await page.evaluate((t) => (window as any).__triskell.editors.editor.getModel().setValue(t), code);
      await until(async () => (await markers(page, file)).some((m) => m.includes(expected)), `${file} : ${expected}`, 20_000);
      await page.evaluate((t) => (window as any).__triskell.editors.editor.getModel().setValue(t), FILES[file]);
      await page.keyboard.press('Control+s');
      await until(async () => (await page.locator('.tab.dirty').count()) === 0, 'enregistrement');
    }
    // Complétion Go sur le serveur.
    await openFile(page, 'main.go');
    await cursor(page, 11, 30);
    await page.evaluate(() => (window as any).__triskell.editors.editor.getModel().setValue('package main\n\nimport "fmt"\n\nfunc main() {\n\t\n}\n'));
    await cursor(page, 6, 2);
    await page.keyboard.type('fmt.Prin');
    await page.waitForSelector('.suggest-widget.visible .monaco-list-row:has-text("Println")', { timeout: patience(20_000) });
    await shot('ssh-completion');
    await page.keyboard.press('Escape');
    await page.evaluate((t) => (window as any).__triskell.editors.editor.getModel().setValue(t), FILES['main.go']);
    await page.keyboard.press('Control+s');
    await until(async () => (await page.locator('.tab.dirty').count()) === 0, 'enregistrement');
    // Une erreur dans un fichier jamais ouvert, ajouté par un autre programme.
    mkdirSync(join(root, 'outil'));
    writeFileSync(join(root, 'outil', 'outil.go'), 'package outil\n\nfunc F() { absente() }\n');
    await page.click('.status button[title="Problèmes"]');
    await page.waitForSelector('.panel .row:has-text("undefined: absente")', { timeout: patience(20_000) });
    await shot('ssh-problemes');
    rmSync(join(root, 'outil'), { recursive: true });
    await page.waitForSelector('.panel .row:has-text("undefined: absente")', { state: 'detached', timeout: patience(20_000) });
    writeFileSync(join(root, 'venu-d-ailleurs.txt'), '');
    await page.waitForSelector('.tree .row:has-text("venu-d-ailleurs.txt")');

    await page.keyboard.press('Control+Shift+T');
    await page.waitForSelector('.term .xterm-rows');
    await page.keyboard.type('cd lib && echo "ici:$PWD:$XDG_CACHE_HOME:$TERM_PROGRAM"\n');
    await until(async () => (await terminal(page)).replace(/\n/g, '').includes(`ici:${root}/lib:${server.cache}:triskell`), 'terminal du serveur');
    // Le chemin part du dossier courant du shell, lu sur le serveur.
    expect(await page.evaluate(() => (window as any).triskell.call('termLocate', [1, 'Calc.pm']))).toEqual([join(root, 'lib', 'Calc.pm')]);
    await shot('ssh');

    const call = (method: string, ...args: unknown[]) => page.evaluate(([m, a]) => (window as any).triskell.call(m, a), [method, args] as const);
    // Charge de l'agent et de ce qu'il a lancé, terminal compris bien qu'il n'en descende pas.
    await page.click('.status .load');
    await until(async () => (await page.locator('.load-view tbody th:text-is("Terminaux et tâches")').count()) === 2, 'terminal des deux côtés');
    expect(await page.locator('.load-view caption b').allTextContents()).toEqual(['Ce poste', 'essai']);
    const { desk, server: agent } = await page.evaluate(() => (window as any).__triskell.load.history.at(-1));
    const names = (load: any) => load.parts.map((p: any) => p.label);
    expect(names(agent)).toEqual(expect.arrayContaining(['Agent Triskell', 'basedpyright', 'perlnavigator', 'Terminaux et tâches']));
    expect(agent.memory).toBeGreaterThan(50 * 2 ** 20);
    expect(names(desk)).toEqual(expect.arrayContaining(['Triskell', 'Connexion SSH', 'Terminaux et tâches']));
    expect(names(desk)).not.toContain('basedpyright');
    await page.setViewportSize({ width: 1400, height: 900 });
    await shot('ssh-charge');
    await page.click('.load-view button:text-is("Historique")');
    await until(async () => (await page.locator('.load-line.server').count()) === 2, 'courbes du serveur');
    await shot('ssh-charge-historique');
    await page.setViewportSize({ width: 800, height: 473 });
    await page.click('.status .load');

    const task = { name: 'tache', command: 'sleep 300 & echo $! > enfant; wait', cwd: root, source: 'settings' };
    const id = await call('termCreate', 80, 24, task);
    const child = Number(await until(() => existsSync(join(root, 'enfant')) && readFileSync(join(root, 'enfant'), 'utf8').trim(), 'tâche'));
    expect(existsSync(`/proc/${child}`)).toBe(true);
    await call('termKill', id);
    await until(() => !existsSync(`/proc/${child}`), 'tâche arrêtée sur le serveur');

    const { items } = await call('testDiscover');
    expect(items.map((i: any) => i.language)).toEqual(expect.arrayContaining(['go', 'python', 'perl']));
    expect((await call('gitStatus', root)).files.map((f: any) => f.path)).toContain('app.py');
    await call('trashEntry', join(root, 'venu-d-ailleurs.txt'));
    expect(existsSync(join(server.home, '.local/share/Trash/files/venu-d-ailleurs.txt'))).toBe(true);

    // Génération de Go sur le serveur, texte non enregistré compris.
    const generated = await call('goTest', join(root, 'neuf.go'), { line: 2, character: 6 }, { [join(root, 'neuf.go')]: 'package main\n\nfunc Neuf() int { return 9 }\n' });
    expect(generated).toMatchObject({ file: join(root, 'neuf_test.go'), text: expect.stringContaining('func TestNeuf(') });
    expect((await call('goInterfaces', join(root, 'main.go'), {})).map((i: any) => i.name)).toContain('io.Reader');

    // Débogage sur le serveur. Dans le terminal, Ctrl+P appartient au shell.
    await page.click('.tab.active');
    await openFile(page, 'main.pl');
    await cursor(page, 10);
    await page.keyboard.press('F9');
    await page.keyboard.press('F5');
    await page.waitForSelector('.row:has-text("$label")');
    await page.keyboard.press('Shift+F5');

    // Coupure avec du texte non enregistré.
    await openFile(page, 'app.py');
    await page.evaluate(() => (window as any).__triskell.editors.editor.getModel().setValue('perdu = 0\n'));
    server.cut();
    await page.waitForSelector('.remote-lost:not([hidden])');
    await page.waitForTimeout(300);
    await shot('ssh-perdue');
    expect(await page.locator('.server .codicon-error').count()).toBeGreaterThan(0);
    await page.waitForSelector('.status .load .codicon-server', { state: 'detached' });
    await page.click('.remote-lost button');
    await page.waitForSelector('.remote-lost', { state: 'hidden', timeout: patience(20_000) });
    await until(async () => (await value(page)) === 'perdu = 0\n', 'texte retrouvé');
    await page.keyboard.press('Control+s');
    await until(() => readFileSync(join(root, 'app.py'), 'utf8') === 'perdu = 0\n', 'enregistré après reconnexion');
    await ready(page, 'basedpyright');
    expect(errors.filter((e) => !/perdue/.test(e))).toEqual([]);

    // Fermer l'IDE arrête l'agent et ses serveurs de langage.
    const agents = () => sh('/', 'ps', '-eo', 'args').split('\n').filter((l) => l.startsWith(`${server.cache}/triskell/node-`)).join('\n');
    expect(agents()).toContain('agent.js');
    expect(JSON.parse(readFileSync(join(home, 'state.json'), 'utf8')).recent).toEqual([uri]);
    await app.evaluate(({ app }) => app.exit(0)).catch(() => {});
    await until(() => agents() === '', 'plus rien ne tourne sur le serveur');
  });

  test('Docker du serveur : journaux, port redirigé, terminal', async (ctx) => {
    const server = servers[5];
    const root = project();
    const service = createServer((_q, r) => r.end('conteneur')).listen(0, '127.0.0.1');
    ctx.onTestFinished(() => void service.close());
    await until(() => !!service.address(), 'service');
    const { port } = service.address() as { port: number };
    const own = `${root.split('/').pop()}-web`;
    const fake = fakeDocker([{ name: own, status: 'running', ports: { '80/tcp': [{ HostIp: '127.0.0.1', HostPort: String(port) }] } }]);
    // Ce Docker n'est connu que du serveur.
    for (const file of ['.zshrc', '.bash_profile']) {
      const path = join(server.home, file);
      if (existsSync(path)) writeFileSync(path, `export PATH='${fake.bin}':$PATH\n${readFileSync(path, 'utf8')}`);
    }
    const { page, errors, shot } = await launch(ctx, `ssh://essai${root}`, { env: server.env, wait: false });
    await connected(page);
    await page.click('.panel-tabs [role=tab]:has-text("Docker")');
    await page.click(`.docker-list .row:has-text("${own}")`);
    const logs = () => page.evaluate(() => [...document.querySelectorAll('.docker-logs .xterm-rows > div')].map((d) => d.textContent).join('\n'));
    await until(async () => (await logs()).includes('tout de'), 'journaux du serveur');
    await page.click('.docker-bar [title="Redémarrer"]');
    await until(async () => (await logs()).includes('suite de'), 'redémarrage');
    await page.click('.docker-port');
    const text = await page.locator('.toast', { hasText: 'http://localhost:' }).innerText();
    const url = /http:\/\/localhost:\d+/.exec(text)![0];
    expect(await (await fetch(url)).text()).toBe('conteneur');
    await shot('docker-ssh');
    await page.click('.docker-bar [title^="Ouvrir un terminal"]');
    await until(async () => (await terminal(page)).includes('shell de'), 'terminal');
    await page.click('[title="Fermer ce terminal"]');
    await until(() => existsSync(fake.left), 'shell quitté sur le serveur');
    expect(errors).toEqual([]);
  });

  test('conflit en trois volets, coupure pendant la résolution', async (ctx) => {
    const server = servers[2];
    const root = project();
    const git = (...args: string[]) => sh(root, 'git', ...args).trim();
    const file = join(root, 'texte.txt');
    const lines = (change: Record<number, string> = {}) => Array.from({ length: 100 }, (_, i) => change[i + 1] ?? `ligne ${i + 1}`).join('\n') + '\n';
    const commit = (text: string, message: string) => (writeFileSync(file, text), git('add', '-A'), git('commit', '-qm', message));
    for (const args of [['init', '-q', '-b', 'master'], ['config', 'user.email', 't@example.com'], ['config', 'user.name', 'T'], ['config', 'commit.gpgsign', 'false']]) git(...args);
    commit(lines(), 'départ');
    git('switch', '-qc', 'autre');
    commit(`neuf\n${lines({ 20: 'droite é', 80: 'droite 80' })}`, 'côté droit');
    git('switch', '-q', 'master');
    commit(lines({ 20: 'gauche é', 80: 'gauche 80' }), 'côté gauche');
    expect(() => git('merge', 'autre')).toThrow();

    const { page, errors, shot, home } = await launch(ctx, `ssh://essai${root}`, { env: server.env, wait: false });
    await connected(page);
    await page.click('.activity [title="Git"]');
    const row = page.locator('.git-conflicts .row:has-text("texte.txt")');
    const bar = page.locator('.merge-tools');
    const panes = page.locator('.merging .merge-pane');
    await row.click();
    await bar.locator('text=Conflit 1 sur 2').waitFor();
    for (const [i, text] of ['gauche', 'gauche', 'droite'].entries()) await panes.nth(i).locator(`.view-line:has-text("${text}\u00a0é")`).waitFor();
    expect(JSON.parse(readFileSync(join(home, 'state.json'), 'utf8')).recentFiles).toEqual([{ folder: `ssh://essai${root}`, path: file }]);
    await shot('ssh-conflit');
    await panes.nth(2).locator('.merge-take').first().click();
    await bar.locator('text=Conflit 1 sur 1').waitFor();
    expect(readFileSync(file, 'utf8')).toContain('<<<<<<< HEAD\ngauche é');

    // Le premier choix, pas encore enregistré, survit à la coupure.
    server.cut();
    await page.waitForSelector('.remote-lost:not([hidden])');
    await page.click('.remote-lost button');
    await page.waitForSelector('.remote-lost', { state: 'hidden', timeout: patience(20_000) });
    // La reconnexion rouvre le dossier, donc l'explorateur.
    await page.waitForSelector('.tab.active.dirty:has-text("texte.txt")');
    await page.click('.activity [title="Git"]');
    await row.click();
    await bar.locator('text=Conflit 1 sur 1').waitFor();
    await shot('ssh-conflit-repris');
    await bar.locator('text=Garder les deux').click();
    await bar.locator('text=Aucun conflit restant').waitFor();
    await bar.locator('text=Marquer comme résolu').click();
    await page.waitForSelector('.notice:has-text("Tous les conflits sont réglés")');
    await page.waitForSelector('.merging', { state: 'detached' });
    expect(readFileSync(file, 'utf8')).toBe(`neuf\n${lines({ 20: 'droite é', 80: 'gauche 80\ndroite 80' })}`);
    await page.click('.notice >> text=Continuer');
    await page.waitForSelector('.notice', { state: 'detached' });
    expect(git('log', '-1', '--format=%p').split(' ')).toHaveLength(2);
    expect(git('--no-optional-locks', 'status', '--porcelain')).toBe('');
    expect(errors.filter((e) => !/perdue/.test(e))).toEqual([]);
  });

  test.for(modes(1, 7))('choix du serveur et du dossier, empreinte, phrase secrète, échecs ($mode)', async ({ index, more }, ctx) => {
    const server = servers[index];
    const root = project();
    const { page, errors, shot } = await launch(ctx, project(), { env: { ...server.env, ...more } });
    const connect = async (host: string) => {
      await page.keyboard.press('Control+Shift+R');
      await page.waitForSelector('.pick-item:has-text("protege")');
      expect(await page.locator('.pick-item:has-text("interne")').count()).toBe(0);
      await page.fill('.pick input', host);
      await page.keyboard.press('Enter');
    };
    await connect('ferme');
    await page.waitForSelector('.toast.error:has-text("refused")');
    await connect('-oProxyCommand=touch');
    await page.waitForSelector('.toast.error:has-text("invalide")');

    await connect('protege');
    await page.waitForSelector('.dialog:has-text("Serveur inconnu")');
    await shot('ssh-empreinte');
    // Le bouton choisi d'office refuse.
    await page.keyboard.press('Enter');
    await page.waitForSelector('.toast.error:has-text("annulée")');
    expect(await page.locator('.overlay').count()).toBe(0);

    await connect('protege');
    await page.click('.dialog button:has-text("Faire confiance")');
    await page.waitForSelector('.dialog input[type=password]');
    await shot('ssh-phrase');
    await page.fill('.dialog input', 'fausse');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.dialog input[type=password]');
    await until(async () => (await page.inputValue('.dialog input').catch(() => 'x')) === '', 'nouvelle demande');
    await page.fill('.dialog input', PASSPHRASE);
    await page.keyboard.press('Enter');
    await page.waitForSelector('.pick input[placeholder^="protege :"]', { timeout: patience(45_000) });
    await shot('ssh-dossiers');
    await page.fill('.pick input', '/nulle/part');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.toast.error:has-text("ENOENT")');
    await page.waitForSelector('.pick input[placeholder^="protege :"]');
    await page.fill('.pick input', root);
    await page.keyboard.press('Enter');
    await page.waitForSelector(`.pick input[placeholder*="${root}"]`);
    await page.keyboard.press('Enter');
    await page.waitForSelector('.status .remote:has-text("protege")');
    await openFile(page, 'main.go');
    expect(await value(page)).toBe(FILES['main.go']);
    // Les réglages utilisateur restent ceux du poste.
    await page.keyboard.press('Control+,');
    await until(async () => (await value(page)).includes('"theme":"dark"'), 'réglages du poste');
    // Annuler le choix d'un autre dossier laisse celui-ci ouvert.
    await connect('protege');
    await page.waitForSelector('.pick input[placeholder^="protege :"]');
    await page.keyboard.press('Escape');
    await openFile(page, 'app.py');
    expect(await value(page)).toBe(FILES['app.py']);
    expect(errors).toEqual([]);
  });
});
