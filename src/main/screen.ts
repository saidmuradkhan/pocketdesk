// Screen view: lets one paired phone watch a monitor and click on it.
// Capture and encoding run in a hidden window (static/capture), because WebRTC and canvas
// only exist in a renderer. This class picks the monitor, relays signalling between that
// window and the phone, paces JPEG frames and turns taps into clicks.
import { BrowserWindow, desktopCapturer, ipcMain, screen, systemPreferences, type Display } from 'electron';
import { EventEmitter } from 'node:events';
import path from 'node:path';
import { ICE_SERVERS, type ClientMsg, type PtrAction, type ScreenInfo, type ServerMsg } from '../shared/protocol';
import { pointerAt } from './input';

type Reply = (m: ServerMsg) => void;
type Mode = 'rtc' | 'jpeg';

interface Viewer {
  peer: object;
  reply: Reply;
  mode: Mode;
  display: Display;
  inFlight: number;
  lastAck: number;
}

const PTR_ACTIONS = new Set<PtrAction>(['move', 'down', 'up', 'click', 'right', 'double']);
const JPEG_WINDOW = 2; // frames on the way before the PC waits for the phone

export class ScreenShare extends EventEmitter {
  private win: BrowserWindow | null = null;
  private loading: Promise<void> | null = null;
  private viewer: Viewer | null = null;
  private watchdog: NodeJS.Timeout | null = null;

  constructor(
    private readonly root: string,
    private readonly preloadDir: string,
  ) {
    super();
    const fromCapture = (e: Electron.IpcMainEvent) => !!this.win && e.sender === this.win.webContents;
    ipcMain.on('cap:signal', (e, m: ServerMsg) => {
      if (!fromCapture(e) || !this.viewer) return;
      if (m?.t === 'scr.offer' || m?.t === 'scr.ice') this.viewer.reply(m);
    });
    ipcMain.on('cap:frame', (e, data: Uint8Array, w: number, h: number) => {
      const v = this.viewer;
      if (!fromCapture(e) || !v || v.mode !== 'jpeg') return;
      v.reply({ t: 'scr.frame', data: Buffer.from(data).toString('base64'), w, h });
    });
    ipcMain.on('cap:error', (e, text: string) => {
      if (fromCapture(e)) this.stop(undefined, String(text));
    });
  }

  get active(): boolean {
    return !!this.viewer;
  }

  displays(): ScreenInfo[] {
    const primary = screen.getPrimaryDisplay().id;
    return screen.getAllDisplays().map((d, i) => ({
      id: String(d.id),
      label: `Screen ${i + 1} · ${Math.round(d.size.width * d.scaleFactor)}×${Math.round(d.size.height * d.scaleFactor)}`,
      primary: d.id === primary,
    }));
  }

  /** Handle a screen message. Returns false for messages that aren't about the screen. */
  handle(msg: ClientMsg, reply: Reply, peer: object, opts: { allowed: boolean; remote: boolean }): boolean {
    if (!msg.t.startsWith('scr.')) return false;
    const mine = this.viewer?.peer === peer;
    switch (msg.t) {
      case 'scr.start':
        if (!opts.allowed) {
          reply({ t: 'scr.end', text: 'Screen viewing is turned off in PocketDesk on the PC' });
          break;
        }
        this.start(peer, reply, msg.display, msg.mode === 'jpeg' ? 'jpeg' : 'rtc', opts.remote).catch((e) => {
          if (this.viewer?.peer === peer) this.stop(undefined, e instanceof Error ? e.message : String(e));
          else reply({ t: 'scr.end', text: e instanceof Error ? e.message : String(e) });
        });
        break;
      case 'scr.stop':
        // No reply: it could arrive after the phone already started a new session.
        if (mine) this.stop(peer);
        break;
      case 'scr.answer':
      case 'scr.ice':
        if (mine) this.win?.webContents.send('cap:remote', msg);
        break;
      case 'scr.ack':
        if (mine && this.viewer) {
          this.viewer.inFlight = Math.max(0, this.viewer.inFlight - 1);
          this.viewer.lastAck = Date.now();
          this.want();
        }
        break;
      case 'scr.ptr':
        if (mine && PTR_ACTIONS.has(msg.act)) {
          const p = this.toScreen(+msg.x, +msg.y);
          pointerAt(p.x, p.y, msg.act);
        }
        break;
    }
    return true;
  }

  /** End the current session (or only if it belongs to `peer`). */
  stop(peer?: object, text = 'Screen viewing stopped'): void {
    const v = this.viewer;
    if (!v || (peer && v.peer !== peer)) return;
    this.viewer = null;
    if (this.watchdog) clearInterval(this.watchdog);
    this.watchdog = null;
    if (!peer) v.reply({ t: 'scr.end', text });
    // Closing the window releases the capture, so nothing keeps recording.
    const win = this.win;
    this.win = null;
    this.loading = null;
    if (win && !win.isDestroyed()) win.destroy();
    this.emit('change');
  }

  private async start(peer: object, reply: Reply, displayId: string | undefined, mode: Mode, remote: boolean): Promise<void> {
    if (process.platform === 'darwin') {
      const st = systemPreferences.getMediaAccessStatus('screen');
      if (st === 'denied' || st === 'restricted') {
        throw new Error('On the Mac, allow PocketDesk in System Settings → Privacy & Security → Screen Recording, then reopen PocketDesk');
      }
    }
    // Only one phone watches at a time; a new one takes over.
    if (this.viewer && this.viewer.peer !== peer) this.stop(undefined, 'Another phone is now viewing the screen');
    if (this.watchdog) clearInterval(this.watchdog);
    this.watchdog = null;

    const all = screen.getAllDisplays();
    const display = all.find((d) => String(d.id) === displayId) ?? screen.getPrimaryDisplay();
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
    const source =
      sources.find((s) => s.display_id === String(display.id)) ??
      sources[all.findIndex((d) => d.id === display.id)] ??
      sources[0];
    if (!source) throw new Error('No screen to capture');

    const pw = Math.round(display.size.width * display.scaleFactor);
    const ph = Math.round(display.size.height * display.scaleFactor);
    const k = Math.min(1, 1920 / Math.max(pw, ph));

    const v: Viewer = { peer, reply, mode, display, inFlight: 0, lastAck: Date.now() };
    this.viewer = v;
    const win = await this.ensureWindow();
    if (this.viewer !== v) return;
    win.webContents.send('cap:start', {
      sourceId: source.id,
      w: Math.round(pw * k),
      h: Math.round(ph * k),
      mode,
      ice: ICE_SERVERS,
      bitrate: remote ? 3_000_000 : 8_000_000,
      jpegMax: remote ? 1280 : 1600,
      minGap: remote ? 120 : 70,
    });
    reply({ t: 'scr.ready', display: String(display.id), displays: this.displays(), mode });
    if (mode === 'jpeg') {
      this.want();
      // A frame or its ack can get lost when the connection hiccups; don't stall forever.
      this.watchdog = setInterval(() => {
        if (this.viewer === v && v.inFlight > 0 && Date.now() - v.lastAck > 4000) {
          v.inFlight = 0;
          v.lastAck = Date.now();
          this.want();
        }
      }, 1000);
    }
    this.emit('change');
  }

  /** Ask the capture window for frames until JPEG_WINDOW are on the way. */
  private want(): void {
    const v = this.viewer;
    if (!v || v.mode !== 'jpeg' || !this.win) return;
    while (v.inFlight < JPEG_WINDOW) {
      v.inFlight++;
      this.win.webContents.send('cap:want');
    }
  }

  private ensureWindow(): Promise<BrowserWindow> {
    if (!this.win || this.win.isDestroyed()) {
      const win = new BrowserWindow({
        show: false,
        width: 320,
        height: 240,
        skipTaskbar: true,
        webPreferences: {
          preload: path.join(this.preloadDir, 'capture.js'),
          contextIsolation: true,
          sandbox: true,
          nodeIntegration: false,
          backgroundThrottling: false, // keep encoding while hidden
        },
      });
      this.win = win;
      win.webContents.on('console-message', (e) => console.log('[capture]', e.message));
      win.webContents.on('preload-error', (_e, p, err) => console.error('[capture] preload', p, err));
      this.loading = win.loadFile(path.join(this.root, 'static', 'capture', 'index.html'));
      win.on('closed', () => {
        if (this.win === win) {
          this.win = null;
          this.loading = null;
        }
      });
    }
    const win = this.win;
    return this.loading!.then(() => win);
  }

  /** 0..1 position on the viewed monitor → the coordinates robotjs expects. */
  private toScreen(nx: number, ny: number): { x: number; y: number } {
    const d = this.viewer!.display;
    const clamp = (n: number) => (Number.isFinite(n) ? Math.min(0.9995, Math.max(0, n)) : 0);
    const b = d.bounds;
    const p = { x: b.x + clamp(nx) * b.width, y: b.y + clamp(ny) * b.height };
    // Windows and X11 want physical pixels; macOS uses points like Electron does.
    if (process.platform === 'win32') return screen.dipToScreenPoint(p);
    if (process.platform === 'linux') return { x: p.x * d.scaleFactor, y: p.y * d.scaleFactor };
    return p;
  }
}
