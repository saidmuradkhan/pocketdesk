// Bridge for the hidden capture window (static/capture). Only screen-view channels pass.
import { contextBridge, ipcRenderer } from 'electron';

const IN = new Set(['cap:start', 'cap:remote', 'cap:want']);

contextBridge.exposeInMainWorld('cap', {
  on: (channel: string, cb: (...args: unknown[]) => void) => {
    if (IN.has(channel)) ipcRenderer.on(channel, (_e, ...args) => cb(...args));
  },
  signal: (m: unknown) => ipcRenderer.send('cap:signal', m),
  frame: (data: Uint8Array, w: number, h: number) => ipcRenderer.send('cap:frame', data, w, h),
  error: (text: string) => ipcRenderer.send('cap:error', text),
});
