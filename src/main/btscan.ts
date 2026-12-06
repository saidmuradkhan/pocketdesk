// A hidden window that finds a phone advertising a given Bluetooth LE service, connects to it
// with Web Bluetooth and moves text messages both ways (static/bt). Used for normal Bluetooth
// connections (btlink.ts) and for pairing a new phone (btpair.ts).
import { BrowserWindow, ipcMain } from 'electron';
import path from 'node:path';

const SCAN_EVERY_MS = 12_000;
const SCAN_FOR_MS = 8_000;

export interface ScannerEvents {
  connected(): void;
  disconnected(): void;
  message(text: string): void;
}

export class BtScanner {
  private win: BrowserWindow | null = null;
  private scanTimer: NodeJS.Timeout | null = null;
  private pick: { cb: (id: string) => void; timer: NodeJS.Timeout } | null = null;
  private connected = false;
  private readonly onState = (e: Electron.IpcMainEvent, s: string) => {
    if (!this.mine(e)) return;
    if (s === 'connected' && !this.connected) {
      this.connected = true;
      this.events.connected();
    } else if (s === 'searching') {
      if (this.connected) {
        this.connected = false;
        this.events.disconnected();
      }
      this.scan();
    }
  };
  private readonly onRecv = (e: Electron.IpcMainEvent, text: unknown) => {
    if (this.mine(e) && typeof text === 'string') this.events.message(text);
  };

  constructor(
    private readonly root: string,
    private readonly preloadDir: string,
    private readonly service: string,
    private readonly events: ScannerEvents,
  ) {}

  private mine(e: Electron.IpcMainEvent): boolean {
    return !!this.win && !this.win.isDestroyed() && e.sender === this.win.webContents;
  }

  async start(): Promise<void> {
    ipcMain.on('bt:state', this.onState);
    ipcMain.on('bt:recv', this.onRecv);
    const win = new BrowserWindow({
      show: false,
      width: 320,
      height: 240,
      skipTaskbar: true,
      webPreferences: {
        preload: path.join(this.preloadDir, 'bt.js'),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        backgroundThrottling: false,
      },
    });
    this.win = win;
    // Web Bluetooth normally shows a device chooser; pick the phone ourselves. The filter (our
    // service UUID) means only a matching phone can appear in the list.
    win.webContents.on('select-bluetooth-device', (event, devices, callback) => {
      event.preventDefault();
      if (this.pick && this.pick.cb !== callback) {
        clearTimeout(this.pick.timer);
        this.pick = null;
      }
      if (!this.pick) {
        this.pick = {
          cb: callback,
          timer: setTimeout(() => {
            if (this.pick?.cb === callback) this.pick = null;
            callback(''); // nothing found this round
          }, SCAN_FOR_MS),
        };
      }
      if (devices.length) {
        clearTimeout(this.pick.timer);
        this.pick = null;
        callback(devices[0].deviceId);
      }
    });
    await win.loadFile(path.join(this.root, 'static', 'bt', 'index.html'), { query: { svc: this.service } });
    if (this.win === win) this.scan();
  }

  stop(): void {
    ipcMain.removeListener('bt:state', this.onState);
    ipcMain.removeListener('bt:recv', this.onRecv);
    if (this.scanTimer) clearTimeout(this.scanTimer);
    this.scanTimer = null;
    if (this.pick) clearTimeout(this.pick.timer);
    this.pick = null;
    const win = this.win;
    this.win = null;
    if (win && !win.isDestroyed()) win.destroy();
    if (this.connected) {
      this.connected = false;
      this.events.disconnected();
    }
  }

  send(text: string): void {
    if (this.win && !this.win.isDestroyed()) this.win.webContents.send('bt:send', text);
  }

  /** Look for the phone now, and again every few seconds until it's connected. */
  private scan(): void {
    if (this.scanTimer) clearTimeout(this.scanTimer);
    const win = this.win;
    if (!win || this.connected) return;
    // requestDevice() needs a user gesture; executeJavaScript(…, true) counts as one.
    win.webContents.executeJavaScript('window.pd && window.pd.scan()', true).catch(() => {});
    this.scanTimer = setTimeout(() => this.scan(), SCAN_EVERY_MS);
  }
}
