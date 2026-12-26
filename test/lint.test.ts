/** golangci-lint dans « Problèmes » : lecture des remarques, corrections, échecs expliqués. */
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, onTestFinished, test } from 'vitest';
import { actionsOf, diagnosticOf, failure, type Issue, lint, OLD_FLAGS, OUTDATED, parseIssues } from '../src/go-lint/lint';
import { serverSpecs } from '../src/main/servers';
import { DEFAULTS } from '../src/main/settings';
import { resolveTool } from '../src/main/tools';
import { has, settings, tempDir } from './fixture';

const issue = (over: object): Issue => ({ FromLinter: 'x', Text: 't', Pos: { Filename: 'a.go', Line: 1, Column: 0 }, ...over });
/** Faux golangci-lint : rend ces remarques, et note ses arguments. */
function fake(dir: string, script: string): string {
  const path = join(dir, 'golangci-lint');
  writeFileSync(path, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  return path;
}

test('positions en octets, accents compris ; gravité et corrections', () => {
  const text = 'package a\n\n\t/* é */ os.Remove("é") // recieve\n';
  const at = Buffer.from(text).indexOf('recieve');
  const d = diagnosticOf(issue({ FromLinter: 'misspell', Severity: 'error', Pos: { Filename: 'a.go', Line: 3, Column: 28 }, SuggestedFixes: [{ Message: '', TextEdits: [{ Pos: at, End: at + 7, NewText: Buffer.from('reçu').toString('base64') }] }] }), text);
  const line = text.split('\n')[2];
  expect(d).toMatchObject({ severity: 1, source: 'golangci-lint misspell' });
  const [action] = actionsOf('file:///a.go', [d]);
  const start = line.indexOf('recieve');
  expect(action).toMatchObject({ title: 'Corriger (misspell)', edit: { changes: { 'file:///a.go': [{ range: { start: { line: 2, character: start }, end: { line: 2, character: start + 7 } }, newText: 'reçu' }] } } });
  // Sans colonne : toute la ligne, sans son retrait.
  expect(diagnosticOf(issue({ Pos: { Filename: 'a.go', Line: 3, Column: 0 } }), text)).toMatchObject({ severity: 2, range: { start: { line: 2, character: 1 }, end: { line: 2, character: line.length } } });
  expect(diagnosticOf(issue({ Pos: { Filename: 'a.go', Line: 99, Column: 4 } }), text).range.start.line).toBe(3);
});

test('sortie mêlée à d’autres formats ; raisons d’échec', () => {
  expect(parseIssues('a.go:1:1: bla\n{"Issues":[{"FromLinter":"x"}],"Report":{}}\n')).toHaveLength(1);
  expect(parseIssues('{"Issues":null}')).toEqual([]);
  expect(parseIssues('')).toBeUndefined();
  expect(failure("Error: unknown linters: 'pasla', run…\nThe command is terminated")).toBe("unknown linters: 'pasla', run…");
  expect(failure('level=error msg="Running error: \\"x\\" absent"')).toBe('Running error: "x" absent');
  expect(failure('Error: unknown flag: --output.json.path')).toBe(OLD_FLAGS);
  expect(failure('level=error msg="context loading failed: no go files to analyze: …"')).toBeUndefined();
  expect(failure('module lookup disabled by GOPROXY=off')).toBeUndefined();
});

test('chaque module est vérifié ; paquet qui ne compile pas et outil trop ancien', async () => {
  const root = tempDir('triskell-lint-');
  for (const m of ['a', 'b', 'c']) {
    mkdirSync(join(root, m));
    writeFileSync(join(root, m, 'go.mod'), `module ${m}\n`);
    writeFileSync(join(root, m, 'x.go'), `package ${m}\n`);
  }
  const json = (i: object[]) => `echo '${JSON.stringify({ Issues: i })}'`;
  const tool = fake(root, `echo "$PWD $GOPROXY $*" >> ${root}/log\ncase $PWD in
*/a) ${json([issue({ Pos: { Filename: 'x.go', Line: 1, Column: 1 } }), issue({ Pos: { Filename: '/ailleurs/x.go', Line: 1, Column: 1 } })])};;
*/b) ${json([issue({ FromLinter: 'typecheck', Text: 'undefined: y' })])};;
*/c) ${json([issue({ FromLinter: 'typecheck', Text: 'could not import (export data version 5 is greater than maximum supported version 4)' })])};;
esac`);
  const r = await lint(tool, {}, root, ['--config=z.yml']);
  expect([...r.files.keys()]).toEqual([join(root, 'a', 'x.go')]);
  expect(r.skipped.sort()).toEqual([join(root, 'b'), join(root, 'c')]);
  expect(r.problems).toEqual([OUTDATED]);
  const log = readFileSync(join(root, 'log'), 'utf8').trim().split('\n');
  expect(log).toHaveLength(3);
  for (const l of log) expect(l).toMatch(/ off run .*--fix=false --config=z\.yml \.\/\.\.\.$/);
});

test('désactivable dans les réglages', () => {
  const root = tempDir('triskell-lint-');
  const s = { ...settings(), tools: { 'golangci-lint': fake(root, '') } };
  const ids = (value?: unknown) => serverSpecs(root, { ...s, lsp: value === undefined ? s.lsp : { ...s.lsp, 'golangci-lint': value } }).map((x) => x.server.id);
  expect(ids()).toContain('golangci-lint');
  expect(ids(false)).not.toContain('golangci-lint');
});

test.runIf(has('golangci-lint'))('vrai golangci-lint : configuration du projet suivie, fichiers jamais modifiés', async () => {
  const root = tempDir('triskell-lint-');
  const text = 'package calc\n\nimport "os"\n\n// Double recieve é.\nfunc Double(n int) int { return 2*n }\n\n// F oublie une erreur.\nfunc F() { os.Remove("é") }\n';
  writeFileSync(join(root, 'go.mod'), 'module exemple.org/lint\n\ngo 1.24\n');
  writeFileSync(join(root, 'calc.go'), text);
  writeFileSync(join(root, '.golangci.yml'), 'version: "2"\nlinters:\n  enable: [misspell]\noutput:\n  formats:\n    text:\n      path: stdout\nissues:\n  fix: true\n');
  const tool = resolveTool('golangci-lint', DEFAULTS, root)!;
  const env = { PATH: `${dirname(resolveTool('go', DEFAULTS, root)!)}:${process.env.PATH}` };
  const goCache = execFileSync('go', ['env', 'GOCACHE'], { encoding: 'utf8' }).trim();
  const before = process.env.XDG_CACHE_HOME;
  process.env.XDG_CACHE_HOME = tempDir('triskell-cache-');
  onTestFinished(() => void (before === undefined ? delete process.env.XDG_CACHE_HOME : (process.env.XDG_CACHE_HOME = before)));
  Object.assign(env, { GOCACHE: goCache });
  const r = await lint(tool, env, root, []);
  expect(r.problems).toEqual([]);
  const found = r.files.get(join(root, 'calc.go'))!.diagnostics;
  expect(found.map((d) => d.source).sort()).toEqual(['golangci-lint errcheck', 'golangci-lint misspell']);
  const [fix] = actionsOf('f', found);
  expect(fix.edit!.changes!.f[0]).toMatchObject({ newText: 'receive', range: { start: { line: 4, character: 10 }, end: { line: 4, character: 17 } } });
  expect(readFileSync(join(root, 'calc.go'), 'utf8')).toBe(text);
  // Une copie du projet reçoit ses propres chemins.
  const copy = join(tempDir('triskell-lint-'), 'copie');
  cpSync(root, copy, { recursive: true });
  expect([...(await lint(tool, env, copy, [])).files.keys()]).toEqual([join(copy, 'calc.go')]);
  writeFileSync(join(root, '.golangci.yml'), 'version: "2"\nlinters:\n  enable: [pasla]\n');
  expect((await lint(tool, env, root, [])).problems[0]).toContain('pasla');
}, 60_000);
