import { contextBridge, ipcRenderer } from 'electron';

const events = new Set([
  'fs-changed', 'proc-message', 'proc-log', 'proc-exit', 'term-data', 'term-exit', 'test-event', 'install-log', 'remote-progress', 'remote-ask', 'remote-lost', 'menu', 'closing',
]);

contextBridge.exposeInMainWorld('triskell', {
  call: (method: string, args: unknown[]) => ipcRenderer.invoke('call', method, args),
  on: (event: string, callback: (payload: unknown) => void) => {
    if (events.has(event)) ipcRenderer.on(event, (_e, payload) => callback(payload));
  },
});
