import type { Encoding } from './encoding';
import type { HurlStep } from './hurl';
import type { Locale } from './i18n';
import type { Keymap } from './keymap';
import type { LoadSample } from './load';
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
  /** Absent : UTF-8. */
  encoding?: Encoding;
}
export interface LaunchConfig {
  name: string;
  language: Language;
  program: string;
  args?: string[];
  cwd?: string;
  env?: Record<string, string>;
}
/** Tâche décrite dans les réglages ; `command` est lu par sh (celui de Git sous Windows, sinon PowerShell). */
export interface TaskConfig {
  name: string;
  command: string;
  cwd?: string;
  env?: Record<string, string>;
}
export interface Task extends TaskConfig {
  source: 'settings' | 'make' | 'npm' | 'script' | 'check' | 'test';
  cwd: string;
  /** Dossier ouvert dont elle vient ; par défaut le principal. */
  folder?: string;
  description?: string;
  /** Programme à lancer sans passer par un shell, sous Windows où sh peut manquer. */
  argv?: string[];
  /** Shell lancé dans un conteneur : à quitter avant de fermer son terminal. */
  container?: boolean;
}
export interface TestCommand {
  command: string;
  /** Pour lancer tous les tests en une fois. */
  all?: string;
  /** Go : lance Delve en serveur sur {Port}. */
  debug?: string;
  /** Go : écrit un profil de couverture dans {Profile}. */
  coverage?: string | { command: string; all?: string };
}
/** Ce que l'on demande à la commande de test. */
export type TestPurpose = 'run' | 'debug' | 'coverage';
export interface Settings {
  fontSize: number;
  tabSize: number;
  /** « auto », un thème intégré ou une clé de `themes`. */
  theme: string;
  themes: Record<string, CustomTheme>;
  formatOnSave: boolean;
  /** Chercher les nouvelles versions de Triskell ; lu dans les réglages globaux seulement. */
  updates: boolean;
  /** Pluie de code derrière l'éditeur, avec le thème caché. */
  matrixRain: boolean;
  /** Langue de l'interface, prise au démarrage ; lue dans les réglages globaux seulement. « auto » : celle du système. */
  language: 'auto' | Locale;
  /** Raccourcis de l'éditeur. */
  keymap: Keymap;
  /** Shell des terminaux du poste ; vide : celui du compte, ou PowerShell sous Windows. */
  shell: string;
  /** Chemins explicites vers les outils : { gopls: "/opt/gopls", python: "…" } */
  tools: Record<string, string>;
  /** Réglages transmis aux serveurs de langage, par section. */
  lsp: Record<string, any>;
  /** Programme des conteneurs, avec ses options : « podman ». Vide : Docker, ou Podman s'il est seul installé. */
  containers: string | string[];
  /** Bases de l'onglet SQL hors conteneur, ou d'un accès particulier : commande psql par nom. */
  databases: Record<string, string | string[]>;
  /** Variables des fichiers .http et .hurl, par nom. */
  httpVariables: Record<string, string | number | boolean>;
  perlInclude: string[];
  launch: LaunchConfig[];
  tasks: TaskConfig[];
  /** Commande qui remplace le lanceur de tests d'un langage ; `remote` la remplace sur un serveur SSH : `true` la garde, `false` y emploie le lanceur intégré. */
  /** Modèles proposés par l'assistant des commandes de test, par nom. */
  testTemplates: Record<string, Partial<Record<Language, string | TestCommand>>>;
  testCommands: Partial<Record<Language, string | (TestCommand & { remote?: string | boolean | TestCommand })>>;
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
  /** Ancien nom d'un fichier renommé. */
  from?: string;
  /** Fichier en conflit : lettres de Git pour chaque version (UU, AA, UD…), et empreintes des deux textes. */
  conflict?: { kind: string; versions: string };
}
export type GitOperation = 'merge' | 'rebase' | 'cherry-pick' | 'revert';
export interface GitCommit {
  hash: string;
  parents: string[];
  /** Branches et étiquettes posées sur ce commit. */
  refs: string[];
  author: string;
  /** Secondes depuis 1970. */
  time: number;
  subject: string;
}
/** Fichier touché par un commit ou une remise ; `before` et `after` sont les révisions à comparer. */
export interface GitChange {
  path: string;
  from: string;
  status: string;
  before: string;
  after: string;
}
/** Ce qui sépare deux commits, `from` étant le point de départ. */
export interface GitComparison {
  /** Commits atteints seulement par l'arrivée, ou seulement par le départ : les plus récents, et leur nombre total. */
  ahead: { count: number; commits: GitCommit[] };
  behind: { count: number; commits: GitCommit[] };
  changes: GitChange[];
}
export interface GitBranch {
  name: string;
  /** Dernier commit. */
  hash: string;
  remote: boolean;
  current: boolean;
  upstream: string;
  ahead: number;
  behind: number;
}
/** Suite d'une action Git faite avec des modifications en cours. `kept` : elles n'ont pas pu être toutes reprises et restent dans les remises. */
export interface GitCarried {
  kept: boolean;
  /** L'action elle-même s'est arrêtée, sur un conflit. */
  error?: string;
}
export interface GitStash {
  index: number;
  hash: string;
  time: number;
  message: string;
}
export interface GitBlameCommit {
  /** Vide pour les lignes pas encore validées. */
  hash: string;
  author: string;
  time: number;
  subject: string;
  /** Nom que portait le fichier dans ce commit. */
  path?: string;
}
/** Commit qui a touché un fichier, et ce qu'il y a changé. */
export interface GitVersion extends GitBlameCommit {
  change: GitChange;
}
export interface GitHunk {
  id: string;
  /** Première ligne et nombre de lignes du côté modifié ; sans ligne, celle qui précède. */
  line: number;
  count: number;
  /** Les mêmes, du côté d'origine. */
  from: number;
  removed: number;
}
/** Bloc entier, ou seulement ces rangs : voir « hunk-lines ». */
export interface GitPart {
  id: string;
  ranks?: number[];
}
/** Chemin, lignes ajoutées, lignes supprimées. */
export type GitLines = [path: string, added: number, deleted: number];
export interface GitStatus {
  repo: boolean;
  root: string;
  branch: string;
  upstream: string;
  ahead: number;
  behind: number;
  files: GitFile[];
  /** Fusion, rebasage… interrompu, à terminer ou à abandonner. */
  operation?: GitOperation;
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
  /** Fichier du test ; pour un paquet Go entier, un de ses fichiers de test. */
  file?: string;
}
export interface TestEvent {
  id: string;
  state: TestState;
  ms?: number;
  output?: string;
}
/** Lignes numérotées à partir de 1. */
export interface FileCoverage {
  path: string;
  /** Date du fichier testé ; 0 s'il a changé pendant les tests. */
  mtime: number;
  hit: number[];
  /** Ligne dont une partie seulement a été lancée. */
  partial: number[];
  miss: number[];
  /** Instructions, base du pourcentage. */
  covered: number;
  total: number;
}
export interface CoverageReport {
  files: FileCoverage[];
  /** Fichiers qu'aucun test ne charge ; seulement si tous les tests ont été lancés. */
  unloaded: string[];
  errors: string[];
}
export interface LspServer {
  id: string;
  language: Language;
  settings: Record<string, any>;
}

/** Onglets d'un dossier, retrouvés à sa réouverture. */
export interface Session {
  tabs: {
    path: string;
    /** 1 : côté droit de l'éditeur partagé. */
    side?: number;
    /** Aperçu d'un fichier Markdown, et non son texte. */
    preview?: boolean;
    /** Position du curseur et défilement, au format de Monaco. */
    view?: unknown;
    /** Nouveau fichier : dossier proposé à l'enregistrement. */
    folder?: string;
    /** Texte non enregistré, et date du fichier dont il part. */
    unsaved?: { text: string; mtime: number };
    /** Absent : UTF-8. */
    encoding?: Encoding;
  }[];
  active?: string;
  split?: { active?: string; focused: boolean; ratio: number };
  breakpoints: { path: string; line: number; condition?: string; hitCondition?: string; logMessage?: string }[];
  /** Absents d'une session d'avant les marque-pages. */
  bookmarks?: { path: string; line: number; text: string }[];
  /** Exceptions choisies pour le débogage, par langage ; absent : celles par défaut. */
  exceptions?: Record<string, string[]>;
  /** Langages choisis à la main, par fichier, même fermé. */
  languages?: Record<string, string>;
}
/** Dossier de l'espace de travail. Le premier est le principal : son apparence s'applique à la fenêtre, et le rouvrir rouvre les autres. */
export interface Folder {
  root: string;
  /** Unique dans l'espace de travail. */
  name: string;
  trusted: boolean;
  /** Introuvable à l'ouverture ; gardé, car il peut revenir (disque amovible). */
  missing?: boolean;
}
/** Lien du menu Fichier : un dossier, ou un fichier de ce dossier. */
/** Conteneur PostgreSQL ; `own` : celui des tests du dossier ouvert. */
export interface DbServer {
  name: string;
  own: boolean;
}
export interface DbTable {
  schema: string;
  name: string;
  view: boolean;
  /** Au plus 10 001 ; inconnu pour une vue ou si une table est verrouillée. */
  rows: number | null;
}
export interface DbOverview {
  databases: string[];
  db: string;
  tables: DbTable[];
  /** Transactions qui ont écrit sans avoir encore validé. */
  pending: number;
}
export interface DbResult {
  columns: string[];
  rows: (string | null)[][];
  more: boolean;
}
export interface DbTableName {
  schema: string;
  name: string;
}
export interface DbSort {
  column: string;
  desc: boolean;
}
/** Lignes où la colonne a cette valeur, ou, avec `not`, toutes les autres. */
export interface DbFilter {
  column: string;
  value: string | null;
  not?: boolean;
}
export interface DbColumn {
  name: string;
  type: string;
  required: boolean;
  default: string | null;
  comment: string | null;
}
/** `kind` : p(rimaire), u(nique), f (clé étrangère), c (condition), x (exclusion) ; `target` : table liée. */
export interface DbConstraint {
  name: string;
  kind: 'p' | 'u' | 'f' | 'c' | 'x';
  text: string;
  columns: string[] | null;
  target: (DbTableName & { columns: string[] }) | null;
}
export interface DbStructure {
  columns: DbColumn[];
  constraints: DbConstraint[];
  indexes: { name: string; text: string }[];
}
/** Colonnes de toutes les tables, pour la complétion. */
export type DbSchema = (DbTableName & { columns: { name: string; type: string }[] })[];
/** Ce qu'on exporte : une table, telle qu'affichée, ou une requête. */
export type DbSource = { table: DbTableName; sort?: DbSort; filters?: DbFilter[] } | { sql: string };
/** Port d'un conteneur ; `target` : « port » ou « machine:port » vu de la machine qui le porte. */
export interface ContainerPort {
  port: number;
  published: boolean;
  target: string;
}
export type ContainerAction = 'start' | 'stop' | 'restart' | 'unpause';
/** `own` : du dossier ouvert ; `code` : celui de sa dernière fin ; `health` : vide sans contrôle de santé. */
export interface Container {
  id: string;
  name: string;
  image: string;
  status: string;
  code: number;
  health: string;
  started: string;
  own: boolean;
  ports: ContainerPort[];
}
/** Port du serveur joignable sur le poste ; `target` : « port » ou « machine:port » vu du serveur. */
export interface Forward {
  target: string;
  local: number;
}
/** Part d'un programme dans la charge ; `cpu` : 100 = un cœur, null si pas encore mesuré ; `memory` en octets. */
export interface LoadPart {
  label: string;
  cpu: number | null;
  memory: number;
  /** Nombre de processus. */
  count: number;
}
/** Charge de Triskell et de ce qu'il a lancé sur une machine. */
export interface Load {
  cpu: number | null;
  memory: number;
  parts: LoadPart[];
  cores: number;
  /** Mémoire de la machine. */
  free: number;
  total: number;
}
export interface ServerPort {
  port: number;
  /** Programme ou conteneur, si connu. */
  name: string;
}
export interface RecentTarget {
  folder: string;
  file?: string;
}
export interface UpdateState {
  /** Version en cours d'exécution. */
  current: string;
  status: 'none' | 'available' | 'downloading' | 'ready' | 'installing';
  next?: { version: string; notes: string; date: string };
  /** Faux : seule la page de téléchargement peut être ouverte. */
  automatic: boolean;
  needsPassword: boolean;
  /** Triskell reste fermé pendant l'installation : à annoncer avant. */
  closesToInstall: boolean;
  percent: number;
}
export interface MainEvents {
  update: UpdateState;
  'fs-changed': string[];
  'proc-message': { id: number; msg: any };
  'proc-log': { id: number; text: string };
  'proc-exit': { id: number; code: number | null };
  'term-data': { id: number; data: string };
  /** `signal` : 0 si le programme s'est terminé de lui-même. */
  'term-exit': { id: number; code: number; signal: number };
  'test-event': TestEvent;
  'install-log': string;
  /** Un appel d'un fichier .hurl commence, ou se termine ; sans `step`, il n'y en aura plus d'autre. `id` : celui donné à hurlRun, dont la réponse peut arriver avant les derniers événements. */
  'hurl-step': { id: number; index: number; step?: HurlStep };
  /** Charge, mesurée toutes les deux secondes. */
  load: LoadSample;
  /** Étape de la connexion à un serveur ; vide quand elle est finie. */
  'remote-progress': string;
  /** Question de ssh, à laquelle répond remoteAnswer. */
  'remote-ask': { id: number; host: string; question: string };
  'remote-lost': { host: string; reason: string };
  menu: string;
  'open-recent': RecentTarget;
  /** La fenêtre va se fermer : enregistrer la session puis appeler readyToClose. */
  closing: null;
}
