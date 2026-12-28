import type { Api } from '../main/api';
import type { Folder, MainEvents, Settings } from '../shared/types';

export { languageOf } from '../shared/language';

type Remote<T> = {
  [K in keyof T]: T[K] extends (...args: infer A) => infer R ? (...args: A) => Promise<Awaited<R>> : never;
};
interface Bridge {
  call(method: string, args: unknown[]): Promise<any>;
  on(event: string, callback: (payload: any) => void): void;
}
const bridge = (window as unknown as { triskell: Bridge }).triskell;

export const api = new Proxy({} as Remote<Api> & { setDirty(n: number): Promise<void>; readyToClose(saved: boolean): Promise<void>; initialFolder(): Promise<string | null> }, {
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
/** Dans un dossier ajouté : langages, tests et exécution ne s'en occupent pas encore. */
export const inAddedFolder = (path: string) => workspace.folders.indexOf(folderOf(path)!) > 0;

/** Chemin d'une adresse de Monaco, écrit comme partout dans Triskell : « C:/projet », même sous Windows. */
export const pathOf = navigator.userAgent.includes('Windows') ? (uri: { fsPath: string }) => withSlashes(uri.fsPath) : (uri: { fsPath: string }) => uri.fsPath;
export const withSlashes = (path: string) => path.replaceAll('\\', '/').replace(/^[a-z]:/, (d) => d.toUpperCase());
export const isAbsolute = (path: string) => /^(?:[a-z]:)?\//i.test(path);
/** Le dossier ouvert est sur un poste Windows. */
export const onWindows = () => /^(?:[A-Z]:|\/\/)/.test(workspace.root);

export const relative = (path: string) => (path === workspace.root ? '.' : workspace.root && path.startsWith(`${workspace.root}/`) ? path.slice(workspace.root.length + 1) : path);
/** Chemin à montrer : précédé du nom du dossier quand plusieurs sont ouverts. */
export const shownPath = (path: string) => {
  const folder = workspace.folders.length > 1 && folderOf(path);
  return folder ? folder.name + path.slice(folder.root.length) : relative(path);
};
/** Fichier pas encore enregistré : son adresse n'est pas un chemin, et n'a de sens que dans l'éditeur. */
const UNTITLED = 'untitled:';
export const isUntitled = (path: string) => path.startsWith(UNTITLED);
export const untitled = (n: number) => `${UNTITLED}Nouveau fichier${n > 1 ? ` ${n}` : ''}`;
/** Nom à montrer pour un fichier, enregistré ou non. */
export const titleOf = (path: string) => (isUntitled(path) ? path.slice(UNTITLED.length) : basename(path));
export const basename = (path: string) => path.slice(path.lastIndexOf('/') + 1);
export const dirname = (path: string) => path.slice(0, path.lastIndexOf('/')) || '/';
