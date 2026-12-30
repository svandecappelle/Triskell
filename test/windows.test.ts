/** Règles propres à Windows, vérifiables sur tous les systèmes. */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { expect, onTestFinished, test, vi } from 'vitest';
import { parseWindows } from '../src/main/load';
import { delimiter, join, pathsOf, WINDOWS } from '../src/main/paths';
import { gitShell, terminalProgram } from '../src/main/shells';
import { batch } from '../src/main/spawn';
import { fileLinks } from '../src/shared/file-links';
import { chain, commandLine, enter, quoteFor, withEnv } from '../src/shared/shell';
import { fillCommand } from '../src/shared/test-command';
import { templates } from '../src/shared/test-setup';
import { DEFAULTS } from '../src/main/settings';
import { tempDir } from './fixture';

test('chemins : une seule écriture, avec « / » et une lettre de lecteur majuscule', () => {
  const p = pathsOf(true);
  expect(p.slash('c:\\Projet\\main.go')).toBe('C:/Projet/main.go');
  expect(p.join('C:/projet', '..', 'autre\\x')).toBe('C:/autre/x');
  expect(p.dirname('C:/main.go')).toBe('C:/');
  expect(p.isAbsolute('C:\\a') && p.isAbsolute('C:/a')).toBe(true);
  expect(p.isAbsolute('a/b')).toBe(false);
  expect(p.relative('C:/projet', 'c:\\projet\\lib\\Calc.pm')).toBe('lib/Calc.pm');
  // Autre lecteur : pas de chemin relatif.
  expect(p.isAbsolute(p.relative('C:/projet', 'D:/x'))).toBe(true);
  expect(p.slash('\\\\serveur\\partage\\a')).toBe('//serveur/partage/a');
});

test('chemins : rien ne change ailleurs', () => {
  const p = pathsOf(false);
  expect(p.slash('/a\\b')).toBe('/a\\b');
  expect(p.join('/a', 'b')).toBe('/a/b');
});

test('.bat et .cmd : aucun argument ne peut lancer une commande', () => {
  const p = batch('C:/Program Files/x y/npm.cmd', ['run', 'a&calc', '%PATH%', 'x"y'], 'cmd.exe');
  expect(p.file).toBe('cmd.exe');
  expect(p.verbatim).toBe(true);
  const line = p.args.at(-1)!;
  expect(line.startsWith('"C:\\Program^ Files\\x^ y\\npm.cmd ')).toBe(true);
  // Chaque caractère spécial est annulé.
  for (const c of ['&', '%']) expect(line.replaceAll(`^${c}`, '')).not.toContain(c);
  expect(() => batch('a.bat', ['a\nb'])).toThrow(/plusieurs lignes/);
});

test('PowerShell : mots protégés, enchaînement et variables', () => {
  const ps = 'powershell' as const;
  expect(quoteFor(ps, 'main.go')).toBe('main.go');
  expect(quoteFor(ps, 'C:/projet/x.py')).toBe('C:/projet/x.py');
  expect(quoteFor(ps, '-test.v')).toBe("'-test.v'");
  expect(quoteFor(ps, 'a,b')).toBe("'a,b'");
  expect(quoteFor(ps, "l'été")).toBe("'l''été'");
  // L'apostrophe typographique y ferme aussi un texte.
  expect(quoteFor(ps, 'a’; calc; ’')).toBe("'a’’; calc; ’’'");
  expect(quoteFor(ps, '$HOME')).toBe("'$HOME'");
  expect(quoteFor(ps, '')).toBe("''");
  expect(commandLine(ps, ['C:/Program Files/Go/bin/go.exe', 'run', '.'])).toBe("& 'C:/Program Files/Go/bin/go.exe' run .");
  expect(chain(ps, [enter(ps, "C:/l'été"), withEnv(ps, { A: "x'y" }, 'go run .')])).toBe("Set-Location -LiteralPath 'C:/l''été'; if ($?) { $env:A = 'x''y'; go run . }");
  expect(chain('sh', [enter('sh', '/a b'), withEnv('sh', { A: 'x y' }, 'go run .')])).toBe("cd '/a b' && A='x y' go run .");
});

test('PowerShell : commandes de test', () => {
  const fill = (command: string, TestName: string) => fillCommand(command, { TestName }, 'powershell');
  expect(fill('t {TestName}', "a'b")).toBe("t 'a''b'");
  expect(fill("t '{TestName}'", "a'b")).toBe("t 'a''b'");
  expect(fill('t "{TestName}"', 'a"$(calc)`')).toBe('t "a`"`$(calc)``"');
  expect(fill('t "{TestName}"', 'a”; calc')).toBe('t "a`”; calc"');
  // « \ » n'annule rien : le guillemet qui suit ferme bien le texte.
  expect(fill('t "C:\\" {TestName}', 'a b')).toBe("t \"C:\\\" 'a b'");
});

test('commandes habituelles : « python » et « prove.bat » sous Windows', () => {
  const commands = (windows: boolean, language: 'python' | 'perl' = 'python') => templates(DEFAULTS, language, windows).at(-1)!.commands.all;
  expect([commands(true, 'perl'), commands(false, 'perl')]).toEqual(['prove.bat -lvr t', 'prove -lvr t']);
  expect(commands(true)).toBe('python -m pytest -v');
  expect(commands(false)).toBe('python3 -m pytest -v');
});

test.runIf(WINDOWS && gitShell())('tâches : le Perl de l’utilisateur passe avant celui de Git', () => {
  const dir = join(tempDir('triskell-perl-'), "l'été perl");
  mkdirSync(dir);
  writeFileSync(join(dir, 'perl.cmd'), '@echo le mien %*\r\n');
  const run = () => {
    const { file, args } = terminalProgram(DEFAULTS, { name: '', source: 'test', command: 'prove.bat a.t', cwd: dir });
    return execFileSync(file, args, { encoding: 'utf8', cwd: tempDir('triskell-perl-') }).trim();
  };
  // Devant un éventuel vrai Strawberry Perl ; le sh de Git passe tout de même avant.
  vi.stubEnv('PATH', `${dir}${delimiter}${process.env.PATH}`);
  onTestFinished(() => void vi.unstubAllEnvs());
  writeFileSync(join(dir, 'prove.bat'), '@perl prove %*\r\n');
  expect(run()).toBe('le mien prove a.t');
});

test('emplacements cliquables avec une lettre de lecteur', () => {
  const [a] = fileLinks('C:\\projet\\main.go:12:3: undefined: x');
  expect(a).toMatchObject({ path: 'C:\\projet\\main.go', line: 12, column: 3 });
  expect(fileLinks('voir C:/projet/a.go:4')[0]).toMatchObject({ path: 'C:/projet/a.go', line: 4 });
  expect(fileLinks('File "C:\\un projet\\a.py", line 3')[0]).toMatchObject({ path: 'C:\\un projet\\a.py', line: 3 });
});

test('charge : liste des processus donnée par PowerShell', () => {
  const found = parseWindows('4 0 1234.5 1000 5 0 System|812 4 20 4096 900 1 Triskell.exe|900 812 1,5 10 901 0 un nom.exe|illisible');
  expect(found.size).toBe(3);
  expect(found.get(812)).toEqual({ parent: 4, cpu: 0.02, memory: 4096, start: '900', electron: true, name: 'Triskell' });
  // Virgule décimale des Windows en français.
  expect(found.get(900)).toMatchObject({ cpu: 0.0015, name: 'un nom', electron: false });
});
