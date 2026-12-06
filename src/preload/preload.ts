import { contextBridge, ipcRenderer, webUtils } from 'electron';

contextBridge.exposeInMainWorld('pocketdesk', {
  state: () => ipcRenderer.invoke('state'),
  onState: (cb: (s: unknown) => void) => {
    ipcRenderer.on('state', (_e, s) => cb(s));
  },
  shareDialog: () => ipcRenderer.invoke('share-dialog'),
  shareFiles: (files: File[]) =>
    ipcRenderer.invoke(
      'share-paths',
      files.map((f) => webUtils.getPathForFile(f)).filter(Boolean),
    ),
  unshare: (id: string) => ipcRenderer.invoke('unshare', id),
  openReceived: () => ipcRenderer.invoke('open-received'),
  setClipboardSync: (on: boolean) => ipcRenderer.invoke('set-clipboard-sync', on),
  setAutoStart: (on: boolean) => ipcRenderer.invoke('set-auto-start', on),
  setAddress: (a: string) => ipcRenderer.invoke('set-address', a),
  regenToken: () => ipcRenderer.invoke('regen-token'),
  setRemote: (on: boolean) => ipcRenderer.invoke('set-remote', on),
  setRelayUrl: (url: string) => ipcRenderer.invoke('set-relay-url', url),
  setBluetooth: (on: boolean) => ipcRenderer.invoke('set-bluetooth', on),
  btPair: (action: 'start' | 'confirm' | 'cancel') => ipcRenderer.invoke('bt-pair', action),
  aiAgent: (agent: string, on: boolean) => ipcRenderer.invoke('ai-agent', agent, on),
  pushLan: (on: boolean) => ipcRenderer.invoke('push-lan', on),
  pushRegen: () => ipcRenderer.invoke('push-regen'),
  copyText: (text: string) => ipcRenderer.invoke('copy-text', text),
  setHa: (url: string, token: string) => ipcRenderer.invoke('set-ha', url, token),
  setScreenShare: (on: boolean) => ipcRenderer.invoke('set-screen-share', on),
  stopScreen: () => ipcRenderer.invoke('stop-screen'),
  checkUpdate: () => ipcRenderer.invoke('update-check'),
  installUpdate: () => ipcRenderer.invoke('update-install'),
  askAccessibility: () => ipcRenderer.invoke('ask-accessibility'),
  openExternal: (url: string) => ipcRenderer.invoke('open-external', url),
});
