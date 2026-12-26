/** Lance golangci-lint, avec la configuration du projet, et lit ses remarques. */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import type { CodeAction, Diagnostic, Range } from 'vscode-languageserver-protocol';
import { goOptions, inModule, toDiagnostic } from '../go-lsp/check';
import { exec } from '../main/exec';
import { walk } from '../main/files';

interface Edit {
  /** Octets depuis le début du fichier. */
  Pos: number;
  End: number;
  /** En base64. */
  NewText: string | null;
}
export interface Issue {
  FromLinter: string;
  Text: string;
  Severity?: string;
  Pos: { Filename: string; Line: number; Column: number };
  SuggestedFixes?: { Message?: string; TextEdits?: Edit[] }[] | null;
}

/**
 * Les limites par défaut (3 remarques semblables) cacheraient des problèmes.
 * `--fix=false` : une configuration avec « fix: true » modifierait les fichiers sans que l'on ait rien demandé.
 */
const ARGS = ['run', '--output.json.path=stdout', '--path-mode=abs', '--show-stats=false', '--issues-exit-code=0', '--max-issues-per-linter=0', '--max-same-issues=0', '--allow-parallel-runners', '--fix=false'];

/** La configuration du projet peut demander d'autres sorties, mêlées au JSON. */
export function parseIssues(stdout: string): Issue[] | undefined {
  const line = stdout.split('\n').find((l) => l.startsWith('{"Issues":'));
  return line && (JSON.parse(line).Issues ?? []);
}

/** golangci-lint ne sait pas lire ce que produit un Go plus récent que lui : il ne vérifie alors plus rien. */
const TOO_OLD = /export data version \d+ is greater than|unsupported version: \d+|used to build golangci-lint is lower than/;
export const OUTDATED = 'trop ancien pour votre version de Go, il ne vérifie rien. Mettez-le à jour.';
export const OLD_FLAGS = 'trop ancien pour Triskell, qui demande la version 2.1 au moins. Mettez-le à jour.';

/**
 * Un cache par dossier : avec le cache commun, une seconde copie du même projet (clone, git worktree)
 * reçoit les remarques avec les chemins de la première.
 */
const cacheOf = (dir: string) => join(process.env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'triskell', 'golangci-lint', createHash('sha256').update(dir).digest('hex').slice(0, 16));

/** Raison d'un échec, ou undefined s'il n'y a rien à en dire. */
export function failure(stderr: string): string | undefined {
  if (TOO_OLD.test(stderr)) return OUTDATED;
  if (/unknown flag: --(?:output\.json\.path|path-mode)/.test(stderr)) return OLD_FLAGS;
  // Déjà signalé par le serveur Go : dépendances à télécharger, ou module encore vide.
  if (/no go files to analyze|disabled by GOPROXY=off/.test(stderr)) return;
  const line = stderr.trim().split('\n').find((l) => /error/i.test(l)) ?? stderr.trim().split('\n').pop();
  return /msg="(.*)"$/.exec(line ?? '')?.[1].replace(/\\"/g, '"') ?? (line?.replace(/^Error: /, '') || 'arrêt inattendu');
}

function position(bytes: Buffer, offset: number) {
  const before = bytes.subarray(0, offset).toString();
  return { line: before.split('\n').length - 1, character: before.length - before.lastIndexOf('\n') - 1 };
}

const SEVERITY: Record<string, 1 | 2 | 3> = { error: 1, high: 1, info: 3, low: 3 };

/** `data` garde les corrections proposées par le linter. */
export function diagnosticOf(issue: Issue, text: string): Diagnostic {
  const { Line: line, Column: column } = issue.Pos;
  const source = text.split('\n')[line - 1]?.replace(/\r$/, '') ?? '';
  const d = toDiagnostic({ file: '', line, column: column || 1, message: issue.Text }, text);
  // Sans colonne, ou au début de la ligne, la remarque porte sur toute la ligne.
  if (column <= 1) d.range = { start: { line: d.range.start.line, character: source.length - source.trimStart().length }, end: { line: d.range.start.line, character: Math.max(source.length, 1) } };
  const bytes = Buffer.from(text);
  const fixes = (issue.SuggestedFixes ?? []).filter((f) => f.TextEdits?.length).map((f) => ({
    title: `Corriger (${issue.FromLinter})${f.Message ? ` : ${f.Message}` : ''}`,
    edits: f.TextEdits!.map((e) => ({
      range: { start: position(bytes, e.Pos), end: position(bytes, Math.max(e.End, e.Pos)) } as Range,
      newText: Buffer.from(e.NewText ?? '', 'base64').toString(),
    })),
  }));
  return { ...d, severity: SEVERITY[issue.Severity?.toLowerCase() ?? ''] ?? 2, source: `golangci-lint ${issue.FromLinter}`, ...(fixes.length ? { data: fixes } : {}) };
}

export const actionsOf = (uri: string, diagnostics: Diagnostic[]): CodeAction[] =>
  diagnostics.flatMap((d) => ((d.data ?? []) as { title: string; edits: { range: Range; newText: string }[] }[]).map((f) => ({
    title: f.title, kind: 'quickfix', diagnostics: [d], edit: { changes: { [uri]: f.edits } },
  })));

export interface Result {
  /** Module qui n'a pas pu être vérifié : ses anciennes remarques restent valables. */
  skipped: string[];
  /** Texte lu sur le disque, auquel correspondent les positions. */
  files: Map<string, { text: string; diagnostics: Diagnostic[] }>;
  problems: string[];
}

/** Vérifie chaque module du dossier ouvert, tel qu'il est sur le disque. */
export async function lint(tool: string, env: NodeJS.ProcessEnv, root: string, extra: string[], signal?: AbortSignal): Promise<Result> {
  const modules: string[] = [];
  for await (const f of walk(root)) if (basename(f) === 'go.mod') modules.push(dirname(f));
  if (!modules.includes(root) && inModule(root)) modules.unshift(root);
  const out: Result = { skipped: [], files: new Map(), problems: [] };
  for (const dir of modules) {
    const options = goOptions(dir, signal);
    const r = await exec(tool, [...ARGS, ...extra, './...'], { ...options, env: { ...options.env, GOLANGCI_LINT_CACHE: cacheOf(dir), ...env } });
    if (signal?.aborted) return out;
    const issues = parseIssues(r.stdout);
    // Un paquet qui ne compile pas masque toutes les autres remarques. Ses erreurs viennent déjà du serveur Go.
    const broken = issues?.filter((i) => i.FromLinter === 'typecheck') ?? [];
    if (r.code !== 0 || !issues || broken.length) {
      out.skipped.push(dir);
      const reason = r.code !== 0 || !issues ? failure(r.stderr) : broken.some((i) => TOO_OLD.test(i.Text)) ? OUTDATED : undefined;
      if (reason && !out.problems.includes(reason)) out.problems.push(reason);
    }
    for (const i of issues ?? []) {
      const file = resolve(dir, i.Pos.Filename);
      if (i.FromLinter === 'typecheck' || !file.startsWith(`${root}/`)) continue;
      if (!out.files.has(file)) out.files.set(file, { text: await readFile(file, 'utf8').catch(() => ''), diagnostics: [] });
      const { text, diagnostics } = out.files.get(file)!;
      diagnostics.push(diagnosticOf(i, text));
    }
  }
  return out;
}
