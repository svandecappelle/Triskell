import type { CustomTheme } from './themes';

export type Language = 'go' | 'python' | 'perl';

export interface Entry {
  name: string;
  path: string;
  dir: boolean;
}
export interface FileData {
  text: string;
  mtime: number;
}
export interface LaunchConfig {
  name: string;
  language: Language;
  program: string;
  args?: string[];
  cwd?: string;
  env?: Record<string, string>;
}
export interface Settings {
  fontSize: number;
  tabSize: number;
  /** « auto », un thème intégré ou une clé de `themes`. */
  theme: string;
  themes: Record<string, CustomTheme>;
  formatOnSave: boolean;
  /** Chemins explicites vers les outils : { gopls: "/opt/gopls", python: "…" } */
  tools: Record<string, string>;
  /** Réglages transmis aux serveurs de langage, par section. */
  lsp: Record<string, any>;
  perlInclude: string[];
  launch: LaunchConfig[];
}
export interface ToolStatus {
  id: string;
  label: string;
  language: Language;
  purpose: string;
  path: string | null;
  installable: boolean;
}
export interface GitFile {
  path: string;
  /** Lettre de statut : M, A, D, R, ?, U */
  status: string;
  staged: boolean;
}
export interface GitStatus {
  repo: boolean;
  root: string;
  branch: string;
  upstream: string;
  ahead: number;
  behind: number;
  files: GitFile[];
}
export type TestState = 'unknown' | 'running' | 'passed' | 'failed' | 'skipped';
export interface TestItem {
  /** Unique : langage + cible. */
  id: string;
  language: Language;
  /** Fichier (Python, Perl) ou dossier du paquet (Go). */
  target: string;
  /** Vide pour l'entrée qui représente la cible entière. */
  name: string;
}
export interface TestEvent {
  id: string;
  state: TestState;
  ms?: number;
  output?: string;
}
export interface SearchHit {
  path: string;
  line: number;
  column: number;
  text: string;
}
export interface LspServer {
  id: string;
  language: Language;
  settings: Record<string, any>;
}

export interface MainEvents {
  'fs-changed': string[];
  'proc-message': { id: number; msg: any };
  'proc-log': { id: number; text: string };
  'proc-exit': { id: number; code: number | null };
  'term-data': { id: number; data: string };
  'term-exit': { id: number; code: number };
  'test-event': TestEvent;
  'install-log': string;
  menu: string;
}
