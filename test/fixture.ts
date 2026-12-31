import { setMaxListeners } from 'node:events';
import { execFileSync } from 'node:child_process';
import { existsSync, globSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, native, realpath, tmpdir, venvBin, WINDOWS } from '../src/main/paths';
import { DEFAULTS } from '../src/main/settings';
import { gitShell } from '../src/main/shells';
import { resolveTool, toolsDir } from '../src/main/tools';
import type { Settings } from '../src/shared/types';

export const FILES: Record<string, string> = {
  'go.mod': 'module exemple\n\ngo 1.24\n',
  'main.go': 'package main\n\nimport "fmt"\n\nfunc Add(a, b int) int {\n\tsum := a + b\n\treturn sum\n}\n\nfunc main() {\n\tfmt.Println("go", Add(2, 3))\n}\n',
  'main_test.go':
    'package main\n\nimport "testing"\n\nfunc TestAdd(t *testing.T) {\n\tif Add(1, 2) != 3 {\n\t\tt.Fatal("somme")\n\t}\n}\n\nfunc TestBad(t *testing.T) {\n\tt.Error("échec voulu")\n}\n\nfunc TestSkip(t *testing.T) { t.Skip("plus tard") }\n',
  'app.py': 'import os\n\n\ndef add(a: int, b: int) -> int:\n    total = a + b\n    return total\n\n\nprint("py", add(2, 3))\nresult: int = "texte"\n',
  'test_app.py':
    'import pytest\n\n\ndef test_ok():\n    print("bruit sur la sortie")\n    assert 1 + 1 == 2\n\n\ndef test_ko():\n    assert 1 == 2\n\n\n@pytest.mark.parametrize("n", [1, 2])\ndef test_param(n):\n    assert n\n\n\n@pytest.mark.skip\ndef test_skip():\n    pass\n',
  'lib/Calc.pm':
    'package Calc;\nuse strict;\nuse warnings;\n\nsub add {\n    my ($x, $y) = @_;\n    my $sum = $x + $y;\n    my %info = (list => [1, 2, { deep => "é" }], name => "calc");\n    return $sum;\n}\n\n1;\n',
  'main.pl':
    'use strict;\nuse warnings;\nuse lib "lib";\nuse Calc;\nrequire Late;\n\nmy $label = "perl";\nfor my $i (1 .. 5) {\n    my $r = Calc::add($i, 10);\n    print "$label $r\\n";\n}\nLate::hello();\nmy $f = sub {\n    my $inner = shift;\n    return $inner * 2;\n};\n$f->(21);\nprint "fin\\n";\n',
  'lib/Late.pm': 'package Late;\nuse strict;\nuse warnings;\n\nsub hello {\n    my $who = "tard";\n    return $who;\n}\n\n1;\n',
  't/calc.t': 'use strict;\nuse warnings;\nuse Test::More tests => 1;\nuse Calc;\nis(Calc::add(1, 2), 3, "somme");\n',
  't/bad.t': 'use strict;\nuse warnings;\nuse Test::More tests => 1;\nok(0, "faux");\n',
};

setMaxListeners(200, process);
export function tempDir(name: string): string {
  const dir = realpath(mkdtempSync(join(tmpdir(), name)));
  process.on('exit', () => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
export function project(): string {
  const root = tempDir('triskell-test-');
  for (const [name, text] of Object.entries(FILES)) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), text);
  }
  return root;
}
export const sh = (cwd: string, command: string, ...args: string[]) => execFileSync(command, args, { cwd, encoding: 'utf8' });

export const settings = (): Settings => ({ ...DEFAULTS, tools: { python: venvBin(join(toolsDir(), 'python'), 'python') } });
/** Le shell qui lit les tâches et les commandes de test ; sous Windows, celui de Git. */
export const SH = WINDOWS ? native(gitShell() ?? 'sh.exe') : '/bin/sh';
/** Faux programme écrit pour sh ; rend le chemin à lancer. Windows ne lance pas un script : un .cmd l'y mène. */
export function script(path: string, body: string): string {
  if (!WINDOWS) return writeFileSync(path, `#!/bin/sh\n${body}\n`, { mode: 0o755 }), path;
  writeFileSync(`${path}.sh`, `${body}\n`);
  writeFileSync(`${path}.cmd`, `@"${SH}" "%~dpn0.sh" %*\r\n`);
  return `${path}.cmd`;
}
/** Sous Windows, le Perl livré avec Git nomme les fichiers « /c/… » et n'a pas prove.bat : il faut Strawberry Perl. */
export const PERL = !WINDOWS || (() => {
  try {
    return execFileSync('perl', ['-e', 'print $^O'], { encoding: 'utf8' }) === 'MSWin32' && !!resolveTool('prove', DEFAULTS, null);
  } catch {
    return false;
  }
})();
export const has = (tool: string) => !!resolveTool(tool, DEFAULTS, null);
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Délai d'attente : sous Windows, lancer un programme prend bien plus de temps, et git, go et les serveurs de langage répondent plus tard. */
export const patience = (ms: number) => (WINDOWS ? Math.max(ms, 120_000) : ms);

export async function until<T>(check: () => T | Promise<T>, what: string, ms = 10_000): Promise<NonNullable<T>> {
  const end = Date.now() + patience(ms);
  for (;;) {
    const v = await check();
    if (v) return v as NonNullable<T>;
    if (Date.now() > end) throw new Error(`Délai dépassé : ${what}`);
    await sleep(50);
  }
}

/** Interpréteur utilisable par debugpy : celui du système, si celui du projet n'a pas ctypes. */
export const DEBUG_PYTHON = [settings().tools.python, '/usr/bin/python3'].find((p) => {
  try {
    execFileSync(p, ['-c', 'import ctypes'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
});
/** pytest vient du dossier d'outils, quel que soit l'interpréteur ; vide s'il n'y est pas. */
export const PYTEST_PATH = globSync(join(toolsDir(), 'python', WINDOWS ? 'Lib/site-packages' : 'lib/python*/site-packages')).find((d) => existsSync(join(d, 'pytest'))) ?? '';
