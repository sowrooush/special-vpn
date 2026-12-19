import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('shell', {
  async call(name: string, ...args: unknown[]) {
    const r = await ipcRenderer.invoke('call', name, args);
    if (r.error) throw new Error(r.error);
    return r.ok;
  },
  on(cb: (event: string, data: unknown) => void) {
    ipcRenderer.on('event', (_e, event, data) => cb(event, data));
  },
});
