// Automatic updates from GitHub Releases (electron-updater reads latest*.yml from the release).
// Windows and Linux download in the background and install on restart. The macOS build isn't
// code-signed, so macOS can't replace it by itself: there we only say an update exists and open
// the download page.
import { app, shell } from 'electron';
import { autoUpdater } from 'electron-updater';
import { EventEmitter } from 'node:events';

export interface UpdateState {
  status: 'off' | 'idle' | 'checking' | 'latest' | 'downloading' | 'ready' | 'available' | 'error';
  version: string; // the new version, when there is one
  percent: number;
  error: string;
}

const RELEASES = 'https://github.com/saidmuradkhan/pocketdesk/releases/latest';
const EVERY_MS = 30 * 60_000; // GitHub allows far more checks than this
const selfInstall = process.platform !== 'darwin';

/** Emits 'change' whenever the state changes. */
export class Updater extends EventEmitter {
  state: UpdateState = { status: app.isPackaged ? 'idle' : 'off', version: '', percent: 0, error: '' };

  constructor() {
    super();
    if (!app.isPackaged) return; // development build: nothing to update
    autoUpdater.autoDownload = selfInstall;
    autoUpdater.autoInstallOnAppQuit = selfInstall;
    autoUpdater.logger = null;
    autoUpdater.on('checking-for-update', () => this.set({ status: 'checking', error: '' }));
    autoUpdater.on('update-not-available', () => this.set({ status: 'latest' }));
    autoUpdater.on('update-available', (info) =>
      this.set({ status: selfInstall ? 'downloading' : 'available', version: info.version, percent: 0 }),
    );
    autoUpdater.on('download-progress', (p) => this.set({ status: 'downloading', percent: Math.round(p.percent) }));
    autoUpdater.on('update-downloaded', (info) => this.set({ status: 'ready', version: info.version }));
    autoUpdater.on('error', (e) => {
      // Offline or GitHub unreachable: try again at the next interval, keep a found update visible.
      if (this.state.status === 'ready' || this.state.status === 'available') return;
      this.set({ status: 'error', error: e?.message?.split('\n')[0] ?? 'Update check failed' });
    });
    setTimeout(() => this.check(), 15_000);
    setInterval(() => this.check(), EVERY_MS).unref();
  }

  check(): void {
    if (this.state.status === 'off' || this.state.status === 'downloading' || this.state.status === 'ready') return;
    autoUpdater.checkForUpdates().catch(() => {
      /* reported through the 'error' event */
    });
  }

  /** "Restart to update" (Windows / Linux) or "Download" (macOS). */
  install(): void {
    if (this.state.status === 'ready') autoUpdater.quitAndInstall(false, true);
    else if (this.state.status === 'available') void shell.openExternal(RELEASES);
  }

  private set(p: Partial<UpdateState>): void {
    this.state = { ...this.state, ...p };
    this.emit('change');
  }
}
