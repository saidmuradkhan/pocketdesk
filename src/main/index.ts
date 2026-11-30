import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  shell,
  systemPreferences,
  Tray,
} from 'electron';
import os from 'node:os';
import path from 'node:path';
import QRCode from 'qrcode';
import type { ClientMsg, ServerMsg } from '../shared/protocol';
import { runAction } from './actions';
import { ChunkTransfers } from './chunks';
import { loadConfig, newToken, saveConfig, type Config } from './config';
import { defaultDeck, sanitizeDeck } from './deck';
import { click, media, moveBy, pressCombo, scroll, toggleButton, typeText } from './input';
import { lanAddresses } from './network';
import { RemoteLink } from './remote';
import { LocalServer } from './server';
import { readStats } from './system';

if (!app.requestSingleInstanceLock()) app.quit();

const ROOT = app.getAppPath();
const asset = (name: string) => path.join(ROOT, 'assets', name);

let cfg: Config;
let server: LocalServer;
let remote: RemoteLink;
let chunks: ChunkTransfers;
let win: BrowserWindow | null = null;
let tray: Tray | null = null;
let quitting = false;
const recentReceived: string[] = [];

const receiveDir = () => path.join(app.getPath('downloads'), 'PocketDesk');
const QR_OPTS = { margin: 1, width: 560, color: { dark: '#0b0d12', light: '#ffffff' } };

/** Phones connected over Wi-Fi plus phones connected through the relay. */
const phoneCount = () => (server?.clientCount ?? 0) + (remote?.clientCount ?? 0);

function broadcast(m: ServerMsg): void {
  server.broadcast(m);
  remote.broadcast(m);
}

/** Pairing link for "Anywhere" mode. The token stays in the fragment, so the relay never sees it. */
function remoteUrl(): string {
  return cfg.relayUrl ? `${cfg.relayUrl}/#t=${cfg.token}&r=1` : '';
}

/** Accept https relays (or http on this machine, for local testing); keep only the origin. */
function normalizeRelay(input: string): string | null {
  try {
    const u = new URL(input.trim());
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
    if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) return null;
    return u.origin;
  } catch {
    return null;
  }
}

function startRemote(): void {
  if (cfg.remote && cfg.relayUrl) void remote.start(cfg.relayUrl, cfg.token);
  else remote.stop();
}

function pairingUrl(): { url: string; address: string } {
  const all = lanAddresses();
  const address = all.find((a) => a.address === cfg.address)?.address ?? all[0]?.address ?? '127.0.0.1';
  return { url: `http://${address}:${server.port}/#t=${cfg.token}`, address };
}

async function desktopState() {
  const { url, address } = pairingUrl();
  return {
    url,
    address,
    addresses: lanAddresses(),
    displayUrl: `http://${address}:${server.port}`,
    qr: await QRCode.toDataURL(url, QR_OPTS),
    clients: phoneCount(),
    remote: {
      enabled: cfg.remote,
      status: remote.status,
      error: remote.error,
      relayUrl: cfg.relayUrl,
      displayUrl: cfg.relayUrl.replace(/^https?:\/\//, ''),
      qr: cfg.remote && cfg.relayUrl ? await QRCode.toDataURL(remoteUrl(), QR_OPTS) : null,
      clients: remote.clientCount,
    },
    clipboardSync: cfg.clipboardSync,
    autoStart: app.getLoginItemSettings().openAtLogin,
    receiveDir: receiveDir(),
    received: recentReceived.map((p) => path.basename(p)),
    shared: server.sharedList(),
    accessibilityNeeded: process.platform === 'darwin' && !systemPreferences.isTrustedAccessibilityClient(false),
  };
}

async function pushState(): Promise<void> {
  if (win && !win.isDestroyed()) win.webContents.send('state', await desktopState());
  updateTray();
}

// ---------------------------------------------------------------- phone messages
function handleMessage(msg: ClientMsg, reply: (m: ServerMsg) => void, ws: object): void {
  if (chunks.handle(msg, reply, ws)) return;
  try {
    switch (msg.t) {
      case 'move':
        moveBy(+msg.dx, +msg.dy);
        break;
      case 'click':
        click(msg.button, !!msg.double);
        break;
      case 'button':
        toggleButton(msg.button, !!msg.down);
        break;
      case 'scroll':
        scroll(+msg.dx, +msg.dy);
        break;
      case 'type':
        if (typeof msg.text === 'string') typeText(msg.text);
        break;
      case 'key':
        if (typeof msg.key === 'string') pressCombo(msg.key, msg.times ?? 1);
        break;
      case 'media':
        media(msg.action);
        break;
      case 'deck.run': {
        const btn = cfg.deck.find((b) => b.id === msg.id);
        if (!btn) throw new Error('Button not found');
        runAction(btn.action);
        break;
      }
      case 'deck.save': {
        const deck = sanitizeDeck(msg.buttons);
        if (!deck) throw new Error('Invalid deck');
        cfg.deck = deck;
        saveConfig(cfg);
        broadcast({ t: 'deck', buttons: cfg.deck });
        break;
      }
      case 'deck.reset':
        cfg.deck = defaultDeck(process.platform);
        saveConfig(cfg);
        broadcast({ t: 'deck', buttons: cfg.deck });
        break;
      case 'clip.set':
        if (typeof msg.text === 'string') {
          lastClip = msg.text;
          void clipboard.writeText(msg.text).then(
            () => reply({ t: 'toast', text: 'Copied to PC clipboard' }),
            () => reply({ t: 'error', text: 'Could not write the PC clipboard' }),
          );
        }
        break;
      case 'stats':
        if (msg.on) statsSubscribers.add(ws);
        else statsSubscribers.delete(ws);
        break;
    }
  } catch (e) {
    reply({ t: 'error', text: e instanceof Error ? e.message : String(e) });
  }
}

// ---------------------------------------------------------------- live stats
const statsSubscribers = new Set<object>();
let statsBusy = false;
setInterval(async () => {
  if (!server || statsSubscribers.size === 0 || statsBusy) return;
  statsBusy = true;
  try {
    broadcast({ t: 'stats', stats: await readStats() });
  } catch (e) {
    console.error('[stats]', e);
  } finally {
    statsBusy = false;
  }
}, 1500).unref();

// ---------------------------------------------------------------- clipboard watcher
let lastClip = '';
setInterval(async () => {
  if (!server || !cfg?.clipboardSync || phoneCount() === 0) return;
  const text = await clipboard.readText().catch(() => '');
  if (text && text !== lastClip) {
    lastClip = text;
    broadcast({ t: 'clip', text: text.slice(0, 100000) });
  }
}, 800).unref();

// ---------------------------------------------------------------- window & tray
function createWindow(): void {
  if (win && !win.isDestroyed()) {
    win.show();
    win.focus();
    return;
  }
  win = new BrowserWindow({
    width: 440,
    height: 700,
    minWidth: 380,
    minHeight: 560,
    title: 'PocketDesk',
    backgroundColor: '#0b0d12',
    icon: asset('icon.png'),
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  win.loadFile(path.join(ROOT, 'static', 'desktop', 'index.html'));
  win.once('ready-to-show', () => win?.show());
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.on('close', (e) => {
    if (!quitting) {
      e.preventDefault();
      win?.hide();
      if (process.platform === 'darwin') app.dock?.hide();
    }
  });
  if (process.platform === 'darwin') void app.dock?.show();
}

function updateTray(): void {
  if (!tray) return;
  const n = phoneCount();
  tray.setToolTip(`PocketDesk — ${n === 0 ? 'no phone connected' : `${n} phone${n > 1 ? 's' : ''} connected`}`);
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: n === 0 ? 'No phone connected' : `${n} phone${n > 1 ? 's' : ''} connected`, enabled: false },
      { type: 'separator' },
      { label: 'Show pairing QR code', click: () => showWindow() },
      { label: 'Open received files', click: () => void openReceiveDir() },
      { type: 'separator' },
      { label: 'Quit PocketDesk', click: () => { quitting = true; app.quit(); } },
    ]),
  );
}

function showWindow(): void {
  createWindow();
  if (process.platform === 'darwin') void app.dock?.show();
}

async function openReceiveDir(): Promise<void> {
  const { mkdirSync } = await import('node:fs');
  mkdirSync(receiveDir(), { recursive: true });
  await shell.openPath(receiveDir());
}

function createTray(): void {
  const img =
    process.platform === 'darwin'
      ? nativeImage.createFromPath(asset('trayTemplate.png'))
      : nativeImage.createFromPath(asset('tray.png'));
  if (process.platform === 'darwin') img.setTemplateImage(true);
  tray = new Tray(img);
  tray.on('click', () => showWindow());
  updateTray();
}

// ---------------------------------------------------------------- IPC from desktop window
function registerIpc(): void {
  ipcMain.handle('state', () => desktopState());
  ipcMain.handle('share-dialog', async () => {
    const r = await dialog.showOpenDialog(win!, { properties: ['openFile', 'multiSelections'] });
    for (const p of r.filePaths) server.addShared(p);
    await pushState();
  });
  ipcMain.handle('share-paths', async (_e, paths: unknown) => {
    if (Array.isArray(paths)) for (const p of paths) if (typeof p === 'string') server.addShared(p);
    await pushState();
  });
  ipcMain.handle('unshare', async (_e, id: unknown) => {
    if (typeof id === 'string') server.removeShared(id);
    await pushState();
  });
  ipcMain.handle('open-received', () => openReceiveDir());
  ipcMain.handle('set-clipboard-sync', async (_e, on: unknown) => {
    cfg.clipboardSync = !!on;
    saveConfig(cfg);
    await pushState();
  });
  ipcMain.handle('set-auto-start', async (_e, on: unknown) => {
    app.setLoginItemSettings({ openAtLogin: !!on, args: ['--hidden'] });
    await pushState();
  });
  ipcMain.handle('set-address', async (_e, address: unknown) => {
    if (typeof address === 'string') {
      cfg.address = address;
      saveConfig(cfg);
    }
    await pushState();
  });
  ipcMain.handle('regen-token', async () => {
    await remote.revoke();
    cfg.token = newToken();
    saveConfig(cfg);
    server.disconnectAll();
    startRemote(); // new token → new room
    await pushState();
  });
  ipcMain.handle('set-remote', async (_e, on: unknown) => {
    cfg.remote = !!on && !!cfg.relayUrl;
    saveConfig(cfg);
    startRemote();
    await pushState();
  });
  ipcMain.handle('set-relay-url', async (_e, url: unknown) => {
    const relay = typeof url === 'string' ? normalizeRelay(url) : null;
    if (!relay) return false;
    cfg.relayUrl = relay;
    saveConfig(cfg);
    startRemote();
    await pushState();
    return true;
  });
  ipcMain.handle('ask-accessibility', () => {
    if (process.platform === 'darwin') systemPreferences.isTrustedAccessibilityClient(true);
  });
  ipcMain.handle('open-external', (_e, url: unknown) => {
    if (typeof url === 'string' && /^https?:\/\//.test(url)) void shell.openExternal(url);
  });
}

// ---------------------------------------------------------------- startup
app.on('second-instance', () => showWindow());
app.on('before-quit', () => (quitting = true));
app.on('window-all-closed', () => {
  /* keep running in the tray */
});
app.on('activate', () => showWindow());

app.whenReady().then(async () => {
  cfg = loadConfig();
  server = new LocalServer({
    webRoot: path.join(ROOT, 'dist', 'web'),
    receiveDir: receiveDir(),
    getToken: () => cfg.token,
  });
  remote = new RemoteLink();
  chunks = new ChunkTransfers({
    receiveDir,
    getShared: (id) => server.getShared(id),
    onReceived: (p) => server.emit('received', p),
  });
  const sayHello = async (reply: (m: ServerMsg) => void) => {
    const clip = cfg.clipboardSync ? await clipboard.readText().catch(() => '') : '';
    reply({
      t: 'hello',
      host: os.hostname(),
      platform: process.platform,
      version: app.getVersion(),
      deck: cfg.deck,
      files: server.sharedList(),
      clip: clip ? clip.slice(0, 100000) : null,
    });
  };
  // Wi-Fi phones and relay phones are handled the same way.
  for (const link of [server, remote]) {
    link.on('message', handleMessage);
    link.on('connect', sayHello);
    link.on('disconnect', (peer: object) => {
      statsSubscribers.delete(peer);
      chunks.dropPeer(peer);
    });
    link.on('clients', () => void pushState());
  }
  remote.on('status', () => void pushState());
  server.on('files', () => broadcast({ t: 'files', files: server.sharedList() }));
  server.on('received', (p: string) => {
    recentReceived.unshift(p);
    recentReceived.splice(8);
    void pushState();
  });

  try {
    await server.listen(cfg.port);
  } catch (e) {
    dialog.showErrorBox('PocketDesk', `Could not start the local server: ${e}`);
    app.quit();
    return;
  }

  registerIpc();
  createTray();
  startRemote();
  const hidden = process.argv.includes('--hidden') || app.getLoginItemSettings().wasOpenedAtLogin;
  if (!hidden) createWindow();
  else if (process.platform === 'darwin') app.dock?.hide();

  // macOS needs Accessibility permission for mouse/keyboard control.
  if (process.platform === 'darwin' && !systemPreferences.isTrustedAccessibilityClient(false)) {
    showWindow();
  }
  console.log(`[PocketDesk] listening on ${pairingUrl().address}:${server.port}`);
});
