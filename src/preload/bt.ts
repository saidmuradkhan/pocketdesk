// Bridge for the hidden Bluetooth window (static/bt).
import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('pdbt', {
  state: (s: string) => ipcRenderer.send('bt:state', s),
  recv: (payload: string) => ipcRenderer.send('bt:recv', payload),
  onSend: (cb: (payload: string) => void) => {
    ipcRenderer.on('bt:send', (_e, payload: string) => cb(payload));
  },
});
