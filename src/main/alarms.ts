// The PC's copy of the phone's reminders. The Android app owns them and sends the upcoming list
// whenever it connects or changes it; the PC rings its own alarm at the same time: a small window
// on top of everything with a looping sound, plus a system notification.
import { BrowserWindow, ipcMain, Notification, screen } from 'electron';
import path from 'node:path';

export interface PcReminder {
  id: string;
  at: number;
  text: string;
}

const LATE_MS = 10 * 60_000; // still ring if the PC was asleep for up to 10 minutes
const SNOOZE_MS = 10 * 60_000;

export class PcAlarms {
  private items: PcReminder[] = [];
  private timer: NodeJS.Timeout | null = null;
  private windows = new Map<BrowserWindow, PcReminder>();

  constructor(
    private readonly root: string,
    private readonly preloadDir: string,
    private readonly save: (items: PcReminder[]) => void,
  ) {
    ipcMain.on('alarm:stop', (e) => this.windowFor(e.sender)?.close());
    ipcMain.on('alarm:snooze', (e) => {
      const win = this.windowFor(e.sender);
      const r = win && this.windows.get(win);
      win?.close();
      if (r) this.add({ id: `s${Date.now().toString(36)}`, at: Date.now() + SNOOZE_MS, text: r.text });
    });
  }

  /** Replace the list with the phone's (validated). */
  set(raw: unknown, persist = true): void {
    const list = Array.isArray(raw) ? raw : [];
    const now = Date.now();
    this.items = list
      .filter((r): r is PcReminder => !!r && typeof r === 'object')
      .map((r) => ({ id: String(r.id).slice(0, 40), at: Number(r.at), text: String(r.text).slice(0, 200) }))
      .filter((r) => r.id && r.text && Number.isFinite(r.at) && r.at > now - LATE_MS)
      .slice(0, 200);
    if (persist) this.save(this.items);
    this.tick();
  }

  list(): PcReminder[] {
    return this.items;
  }

  private add(r: PcReminder): void {
    this.items.push(r);
    this.save(this.items);
    this.tick();
  }

  /** Ring what's due, then sleep until the next one (re-checked every minute: timers drift in sleep). */
  private tick(): void {
    if (this.timer) clearTimeout(this.timer);
    const now = Date.now();
    const due = this.items.filter((r) => r.at <= now);
    if (due.length) {
      this.items = this.items.filter((r) => r.at > now);
      this.save(this.items);
      for (const r of due) if (now - r.at <= LATE_MS) this.ring(r);
    }
    const next = Math.min(...this.items.map((r) => r.at), now + 60_000);
    this.timer = setTimeout(() => this.tick(), Math.max(500, Math.min(next - now, 60_000)));
  }

  private ring(r: PcReminder): void {
    if (Notification.isSupported()) new Notification({ title: `⏰ ${r.text}`, body: 'PocketDesk reminder' }).show();
    const area = screen.getPrimaryDisplay().workArea;
    const w = 380;
    const h = 210;
    const win = new BrowserWindow({
      width: w,
      height: h,
      x: area.x + area.width - w - 16,
      y: area.y + area.height - h - 16,
      frame: false,
      resizable: false,
      alwaysOnTop: true,
      skipTaskbar: false,
      show: false,
      title: 'PocketDesk reminder',
      backgroundColor: '#0b0d12',
      webPreferences: {
        preload: path.join(this.preloadDir, 'alarm.js'),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        autoplayPolicy: 'no-user-gesture-required', // the alarm sound must start by itself
      },
    });
    win.setAlwaysOnTop(true, 'screen-saver');
    void win.loadFile(path.join(this.root, 'static', 'alarm', 'index.html'), {
      query: { text: r.text, time: new Date(r.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) },
    });
    win.once('ready-to-show', () => {
      win.show();
      win.flashFrame(true);
    });
    this.windows.set(win, r);
    win.on('closed', () => this.windows.delete(win));
  }

  private windowFor(sender: Electron.WebContents): BrowserWindow | undefined {
    return [...this.windows.keys()].find((w) => !w.isDestroyed() && w.webContents === sender);
  }
}
