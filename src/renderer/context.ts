import type { Api } from '../main/api';
import type { Language, MainEvents, Settings } from '../shared/types';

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
export function on<K extends keyof MainEvents>(event: K, callback: (payload: MainEvents[K]) => void): void {
  bridge.on(event, callback);
}

export const workspace = { root: '', name: '', trusted: false, settings: {} as Settings };

export const relative = (path: string) => (path === workspace.root ? '.' : workspace.root && path.startsWith(`${workspace.root}/`) ? path.slice(workspace.root.length + 1) : path);
export const basename = (path: string) => path.slice(path.lastIndexOf('/') + 1);
export const dirname = (path: string) => path.slice(0, path.lastIndexOf('/')) || '/';

export function languageOf(path: string): Language | null {
  if (path.endsWith('.go')) return 'go';
  if (/\.pyi?$/.test(path)) return 'python';
  if (/\.(pl|pm|t|psgi)$/.test(path)) return 'perl';
  return null;
}
