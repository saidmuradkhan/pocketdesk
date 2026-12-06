// Bridge for the hidden Bluetooth window (static/bt).
import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('pdbt', {
  state: (s: string) => ipcRenderer.send('bt:state', s),
  recv: (payload: string) => ipcRenderer.send('bt:recv', payload),
  log: (text: string) => ipcRenderer.send('bt:log', String(text).slice(0, 300)),
  onSend: (cb: (payload: string) => void) => {
    ipcRenderer.on('bt:send', (_e, payload: string) => cb(payload));
  },
});
