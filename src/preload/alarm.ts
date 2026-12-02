// Bridge for the reminder alarm window (static/alarm): Stop and Snooze.
import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('alarm', {
  stop: () => ipcRenderer.send('alarm:stop'),
  snooze: () => ipcRenderer.send('alarm:snooze'),
});
