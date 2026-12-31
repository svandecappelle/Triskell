import { contextBridge, ipcRenderer } from 'electron';
import type { MainEvents } from '../shared/types';

/** Le type impose de n'en oublier aucun : un événement absent n'arriverait jamais à l'interface. */
const events: Record<keyof MainEvents, true> = {
  'fs-changed': true,
  'proc-message': true,
  'proc-log': true,
  'proc-exit': true,
  'term-data': true,
  'term-exit': true,
  'test-event': true,
  load: true,
  'install-log': true,
  'hurl-step': true,
  'remote-progress': true,
  'remote-ask': true,
  'remote-lost': true,
  update: true,
  menu: true,
  closing: true,
  'open-recent': true,
};

contextBridge.exposeInMainWorld('triskell', {
  locale: process.argv.find((a) => a.startsWith('--triskell-lang='))?.split('=')[1],
  call: (method: string, args: unknown[]) => ipcRenderer.invoke('call', method, args),
  on: (event: string, callback: (payload: unknown) => void) => {
    if (Object.hasOwn(events, event)) ipcRenderer.on(event, (_e, payload) => callback(payload));
  },
});
