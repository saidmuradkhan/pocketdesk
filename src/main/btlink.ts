// Bluetooth: the phone (Android app) is a Bluetooth LE device and the PC connects to it with the
// Web Bluetooth API of a hidden window (static/bt). No Wi-Fi or internet is needed.
//
// The phone advertises a service whose UUID is derived from the pairing code (the same SHA-256
// room id the relay uses), so the PC only finds phones paired with it. Messages are sealed with
// the same AES-GCM keys as Anywhere mode: the Bluetooth link itself needs no pairing, and nothing
// readable goes over the air.
import { BrowserWindow, ipcMain } from 'electron';
import { EventEmitter } from 'node:events';
import path from 'node:path';
import { Box, roomId, Serial } from '../shared/e2e';
import type { ClientMsg, ServerMsg } from '../shared/protocol';

export type BtStatus = 'off' | 'searching' | 'connected';

interface Peer {
  id: string;
  reply: (m: ServerMsg) => void;
}

const SCAN_EVERY_MS = 12_000;
const SCAN_FOR_MS = 8_000;

/** The 32 hex digits of the room id as a 128-bit UUID string (8-4-4-4-12). */
export const serviceUuid = (room: string) =>
  `${room.slice(0, 8)}-${room.slice(8, 12)}-${room.slice(12, 16)}-${room.slice(16, 20)}-${room.slice(20, 32)}`;

/** Emits 'connect' (reply, peer), 'message' (msg, reply, peer), 'disconnect' (peer), 'clients', 'status'. */
export class BtLink extends EventEmitter {
  status: BtStatus = 'off';
  private win: BrowserWindow | null = null;
  private box: Box | null = null;
  private peer: Peer | null = null;
  private inbox = new Serial();
  private out = new Serial();
  private gen = 0;
  private scanTimer: NodeJS.Timeout | null = null;
  private pick: { cb: (id: string) => void; timer: NodeJS.Timeout } | null = null;

  constructor(
    private readonly root: string,
    private readonly preloadDir: string,
  ) {
    super();
    const fromWin = (e: Electron.IpcMainEvent) => !!this.win && e.sender === this.win.webContents;
    ipcMain.on('bt:state', (e, s: string) => fromWin(e) && this.onState(s));
    ipcMain.on('bt:recv', (e, payload: string) => fromWin(e) && typeof payload === 'string' && this.onPayload(payload));
  }

  get clientCount(): number {
    return this.peer ? 1 : 0;
  }

  async start(token: string): Promise<void> {
    this.stop();
    const gen = this.gen;
    const [box, room] = await Promise.all([Box.create(token), roomId(token)]);
    if (gen !== this.gen) return;
    this.box = box;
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
    // Web Bluetooth normally shows a device chooser; pick our phone ourselves. Our filter (the
    // room's service UUID) means only a phone paired with this PC can appear in the list.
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
    win.on('closed', () => {
      if (this.win === win) this.win = null;
    });
    await win.loadFile(path.join(this.root, 'static', 'bt', 'index.html'), { query: { svc: serviceUuid(room) } });
    if (gen !== this.gen) return;
    this.setStatus('searching');
    this.scan();
  }

  stop(): void {
    this.gen++;
    if (this.scanTimer) clearTimeout(this.scanTimer);
    this.scanTimer = null;
    if (this.pick) clearTimeout(this.pick.timer);
    this.pick = null;
    this.dropPeer();
    const win = this.win;
    this.win = null;
    if (win && !win.isDestroyed()) win.destroy();
    this.box = null;
    this.setStatus('off');
  }

  broadcast(m: ServerMsg): void {
    this.peer?.reply(m);
  }

  /** Look for the phone now, and again every few seconds until it's connected. */
  private scan(): void {
    if (this.scanTimer) clearTimeout(this.scanTimer);
    const win = this.win;
    if (!win || this.peer) return;
    // requestDevice() needs a user gesture; executeJavaScript(…, true) counts as one.
    win.webContents.executeJavaScript('window.pd && window.pd.scan()', true).catch(() => {});
    this.scanTimer = setTimeout(() => this.scan(), SCAN_EVERY_MS);
  }

  private onState(s: string): void {
    if (s === 'connected' && !this.peer) {
      const id = `bt-${Date.now().toString(36)}`;
      const peer: Peer = { id, reply: (m) => this.send(m) };
      this.peer = peer;
      this.setStatus('connected');
      this.emit('connect', peer.reply, peer);
      this.emit('clients', this.clientCount);
    } else if (s === 'searching') {
      this.dropPeer();
      if (this.win) this.setStatus('searching');
      this.scan();
    }
  }

  private onPayload(payload: string): void {
    const box = this.box;
    const peer = this.peer;
    if (!box || !peer) return;
    void this.inbox.run(async () => {
      const text = await box.open(payload, 'c2h');
      if (text == null || this.peer !== peer) return; // not sealed with our pairing code
      let msg: ClientMsg;
      try {
        msg = JSON.parse(text);
      } catch {
        return;
      }
      if (msg && typeof msg === 'object' && typeof msg.t === 'string') this.emit('message', msg, peer.reply, peer);
    });
  }

  private send(m: ServerMsg): void {
    const box = this.box;
    const win = this.win;
    if (!box || !win || !this.peer) return;
    const text = JSON.stringify(m);
    void this.out.run(async () => {
      const payload = await box.seal(text, 'h2c');
      if (!win.isDestroyed()) win.webContents.send('bt:send', payload);
    });
  }

  private dropPeer(): void {
    const peer = this.peer;
    if (!peer) return;
    this.peer = null;
    this.emit('disconnect', peer);
    this.emit('clients', this.clientCount);
  }

  private setStatus(s: BtStatus): void {
    if (this.status === s) return;
    this.status = s;
    this.emit('status', s);
  }
}
