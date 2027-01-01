import type { Api } from '../main/api';
import { languageOf as languageFromName } from '../shared/language';
import type { Folder, Language, MainEvents, Settings } from '../shared/types';
import { tr } from '../shared/i18n';

/** Langages choisis par l'utilisateur, par fichier : identifiants de Monaco. Gardés avec la session du dossier. */
export const chosenLanguages = new Map<string, string>();
/** Langage que Triskell sait lancer, déboguer et tester : celui choisi pour ce fichier, sinon d'après son nom. */
export function languageOf(path: string): Language | null {
  const chosen = chosenLanguages.get(path);
  if (chosen === undefined) return languageFromName(path);
  return chosen === 'go' || chosen === 'python' || chosen === 'perl' ? chosen : null;
}

type Remote<T> = {
  [K in keyof T]: T[K] extends (...args: infer A) => infer R ? (...args: A) => Promise<Awaited<R>> : never;
};
interface Bridge {
  call(method: string, args: unknown[]): Promise<any>;
  on(event: string, callback: (payload: any) => void): void;
}
const bridge = (window as unknown as { triskell: Bridge }).triskell;

export const api = new Proxy({} as Remote<Api> & { setDirty(n: number): Promise<void>; readyToClose(saved: boolean): Promise<void>; initialFolder(): Promise<string | null>; languageChanged(): Promise<boolean>; restart(): Promise<void> }, {
  get: (_t, method: string) => (...args: unknown[]) => bridge.call(method, args),
});
type Git = { [K in keyof Api as K extends `git${string}` ? K : never]: Api[K] extends (at: string, ...args: infer A) => infer R ? (...args: A) => Promise<Awaited<R>> : never };
/** Les méthodes Git de `api`, pour le dépôt d'un des dossiers ouverts. */
export const gitAt = (folder: string) => new Proxy({} as Git, {
  get: (_t, method: string) => (...args: unknown[]) => bridge.call(method, [folder, ...args]),
});
export function on<K extends keyof MainEvents>(event: K, callback: (payload: MainEvents[K]) => void): void {
  bridge.on(event, callback);
}

export const workspace = { root: '', name: '', trusted: false, remote: null as string | null, settings: {} as Settings, /** Le principal d'abord, puis ceux qu'on lui a ajoutés. */ folders: [] as Folder[] };

/** Dossier de l'espace de travail qui contient ce chemin. */
export const folderOf = (path: string): Folder | undefined => workspace.folders.find((f) => path === f.root || path.startsWith(`${f.root}/`));
/** Fichier affiché, pour savoir de quel projet on s'occupe ; fourni par l'éditeur. */
export const shown = { path: (): string | null | undefined => null };
/** Projet du fichier affiché, sinon le principal. */
export const activeFolder = (): Folder => folderOf(shown.path() ?? '') ?? workspace.folders[0];
/** Dossiers approuvés, le principal d'abord : les seuls dont on lance le code. */
export const trustedFolders = () => workspace.folders.filter((f) => f.trusted && !f.missing);
/** Précise le projet quand plusieurs sont ouverts. */
export const named = (root: string, text: string) => (workspace.folders.length > 1 ? tr`${folderOf(root)?.name ?? basename(root)} : ${text}` : text);
/** Réglages de chaque dossier ajouté. */
export const addedSettings = new Map<string, Settings>();
/** Fichiers de test Python de chaque dossier, d'après sa configuration de pytest. */
export const pytestPatterns = new Map<string, string[]>();
/** Réglages du projet qui contient ce chemin ; ailleurs, ceux du principal. */
export const settingsOf = (path: string): Settings => addedSettings.get(folderOf(path)?.root ?? '') ?? workspace.settings;

/** Chemin d'une adresse de Monaco, écrit comme partout dans Triskell : « C:/projet », même sous Windows. */
export const pathOf = navigator.userAgent.includes('Windows') ? (uri: { fsPath: string }) => withSlashes(uri.fsPath) : (uri: { fsPath: string }) => uri.fsPath;
export const withSlashes = (path: string) => path.replaceAll('\\', '/').replace(/^[a-z]:/, (d) => d.toUpperCase());
export const isAbsolute = (path: string) => /^(?:[a-z]:)?\//i.test(path);
/** Le dossier ouvert est sur un poste Windows. */
export const onWindows = () => /^(?:[A-Z]:|\/\/)/.test(workspace.root);

export const relative = (path: string) => (path === workspace.root ? '.' : workspace.root && path.startsWith(`${workspace.root}/`) ? path.slice(workspace.root.length + 1) : path);
/** Chemin dans son projet, quel qu'il soit. */
export const pathInFolder = (path: string) => {
  const root = folderOf(path)?.root;
  return root === undefined ? path : path === root ? '.' : path.slice(root.length + 1);
};
/** Chemin à montrer : précédé du nom du dossier quand plusieurs sont ouverts. */
export const shownPath = (path: string) => {
  const folder = workspace.folders.length > 1 && folderOf(path);
  return folder ? folder.name + path.slice(folder.root.length) : relative(path);
};
/** Fichier pas encore enregistré : son adresse n'est pas un chemin, et n'a de sens que dans l'éditeur. */
const UNTITLED = 'untitled:';
export const isUntitled = (path: string) => path.startsWith(UNTITLED);
export const untitled = (n: number) => tr`${UNTITLED}Nouveau fichier${n > 1 ? ` ${n}` : ''}`;
/** Nom à montrer pour un fichier, enregistré ou non. */
export const titleOf = (path: string) => (isUntitled(path) ? path.slice(UNTITLED.length) : basename(path));
export const basename = (path: string) => path.slice(path.lastIndexOf('/') + 1);
export const dirname = (path: string) => path.slice(0, path.lastIndexOf('/')) || '/';
