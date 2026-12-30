import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, WINDOWS } from '../src/main/paths';
import { expect, test } from 'vitest';
import { allFiles } from '../src/main/files';
import { DEFAULTS } from '../src/main/settings';
import { locate, projectTasks } from '../src/main/tasks';
import { fileLinks, webLinks } from '../src/shared/file-links';
import { makeTargets } from '../src/shared/makefile';
import { project, tempDir } from './fixture';

test('emplacements reconnus dans une sortie', () => {
  const seen = (text: string) => fileLinks(text).map((l) => [text.slice(l.start, l.end), l.path, l.line, l.column]);
  for (const [text, ...expected] of [
    ['./main.go:7:2: undefined: x', './main.go:7:2', './main.go', 7, 2],
    ['vet: ./main.go:7:2: undefined: x', './main.go:7:2', './main.go', 7, 2],
    ['    main_test.go:12: échec voulu', 'main_test.go:12', 'main_test.go', 12, undefined],
    ['\t/usr/lib/go/src/runtime/panic.go:262 +0x1d', '/usr/lib/go/src/runtime/panic.go:262', '/usr/lib/go/src/runtime/panic.go', 262, undefined],
    ['  File "/a b/app.py", line 3, in <module>', 'File "/a b/app.py", line 3', '/a b/app.py', 3, undefined],
    [' --> app.py:1:8', 'app.py:1:8', 'app.py', 1, 8],
    ['syntax error at lib/Calc.pm line 5, near "}"', 'lib/Calc.pm line 5', 'lib/Calc.pm', 5, undefined],
    ['#   at t/bad.t line 4.', 't/bad.t line 4', 't/bad.t', 4, undefined],
    ['make: *** [Makefile:12: all] Error 1', 'Makefile:12', 'Makefile', 12, undefined],
    ['(dossier/été.py:4)', 'dossier/été.py:4', 'dossier/été.py', 4, undefined],
  ] as const) expect(seen(text), text).toEqual([expected]);
  expect(seen('12:30:45 http://localhost:8080/x x: 12 a.go:0')).toEqual([]);
  expect(seen('a.go:1 b.go:2:3').map((s) => s[0])).toEqual(['a.go:1', 'b.go:2:3']);
  const start = Date.now();
  fileLinks('a/'.repeat(100_000));
  fileLinks('at '.repeat(50_000));
  expect(Date.now() - start).toBeLessThan(1000);
});

test('cibles de Makefile', () => {
  const text = `
# Version publiée
VERSION := 1.0
OUT ?= bin
export GOFLAGS := -mod=mod
.PHONY: all test v1.0 \\
  lint
all: build test ## Tout faire
# Compile le programme
build: $(OUT)/app
\tgo build ./...
$(OUT)/app: main.go
\techo a:b
%.o: %.c
bin/x.txt: y
test lint: VERBOSE = 1
test: ; go test ./...
lint::
\truff check
define NOTE
faux: oui
endef
ifeq ($(CI),1)
ci: test
endif
v1.0:
`;
  expect(makeTargets(text).map((t) => `${t.name}|${t.description}`)).toEqual(['all|Tout faire', 'build|Compile le programme', 'test|', 'lint|', 'ci|', 'v1.0|']);
});

test('tâches d’un projet', async () => {
  const root = project();
  writeFileSync(join(root, 'Makefile'), 'all:\n\techo\n');
  writeFileSync(join(root, 'package.json'), '{"scripts":{"lint:css":"stylelint ."}}');
  mkdirSync(join(root, 'scripts'));
  for (const [name, text, mode] of [['go go.sh', '#!/bin/sh\n', 0o755], ['notes.sh', '#!/bin/sh\n', 0o644], ['binaire', 'ELF', 0o755]] as const) {
    writeFileSync(join(root, 'scripts', name), text);
    chmodSync(join(root, 'scripts', name), mode);
  }
  const own = [{ name: 'Servir', command: 'python -m http.server -d ${workspace}', cwd: 'lib', env: { PORT: '1' } }];
  const list = await projectTasks(root, { ...DEFAULTS, tasks: own }, await allFiles(root));
  expect(list[0]).toEqual({ name: 'Servir', source: 'settings', command: `python -m http.server -d ${root}`, cwd: join(root, 'lib'), env: { PORT: '1' } });
  // Sans droit d'exécution sous Windows, « #! » suffit.
  expect(list.filter((t) => ['make', 'npm', 'script'].includes(t.source)).map((t) => t.command)).toEqual(['make all', 'npm run lint:css', "'./scripts/go go.sh'", ...(WINDOWS ? ['./scripts/notes.sh'] : [])]);
  expect(list.filter((t) => t.source === 'check').map((t) => t.name)).toEqual(expect.arrayContaining(['go build', 'go vet']));
  expect(await projectTasks(tempDir('triskell-vide-'), DEFAULTS, [])).toEqual([]);
  await expect(projectTasks(root, { ...DEFAULTS, tasks: [{ name: 'Vide' } as any] }, [])).rejects.toThrow('« Vide »');
});

test('fichier désigné par un chemin affiché', async () => {
  const root = project();
  mkdirSync(join(root, 'pkg'));
  writeFileSync(join(root, 'pkg', 'main_test.go'), '');
  writeFileSync(join(root, 'pkg', 'app.py'), '');
  const find = async (path: string, ...folders: string[]) => (await locate(path, [...folders, root], () => allFiles(root))).map((p) => p.slice(root.length + 1));
  expect(await find('./app.py')).toEqual(['app.py']);
  expect(await find('app.py', join(root, 'pkg'))).toEqual(['pkg/app.py']);
  expect(await find(join(root, 'lib/Calc.pm'))).toEqual(['lib/Calc.pm']);
  // Seul le nom est affiché par « go test » : les deux paquets sont proposés.
  expect(await find('main_test.go')).toEqual(['main_test.go', 'pkg/main_test.go']);
  expect(await find('Calc.pm')).toEqual(['lib/Calc.pm']);
  expect(await find('absent.go')).toEqual([]);
  expect(await find('pkg')).toEqual([]);
});

test('adresses web d’un terminal : ponctuation, parenthèses, « localhost » sans http', () => {
  const seen = (text: string) => webLinks(text).map((l) => [text.slice(l.start, l.end), l.url]);
  expect(seen('Voir http://localhost:8080/a?b=c, (https://x.fr/y_(z)) et [http://[::1]:90].')).toEqual([
    ['http://localhost:8080/a?b=c', 'http://localhost:8080/a?b=c'], ['https://x.fr/y_(z)', 'https://x.fr/y_(z)'], ['http://[::1]:90', 'http://[::1]:90'],
  ]);
  expect(seen('écoute sur 0.0.0.0:3000/api.')).toEqual([['0.0.0.0:3000/api', 'http://0.0.0.0:3000/api']]);
  expect(seen('main.go:12:5 10.0.0.1:80 12:30:45 monlocalhost:80 localhost:12:3 http://')).toEqual([]);
  const start = Date.now();
  webLinks(`http://${')'.repeat(3000)}`);
  webLinks('http://a'.repeat(20_000));
  expect(Date.now() - start).toBeLessThan(1000);
});
