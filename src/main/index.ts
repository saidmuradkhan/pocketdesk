import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  nativeTheme,
  Notification,
  shell,
  systemPreferences,
  Tray,
} from 'electron';
import os from 'node:os';
import path from 'node:path';
import QRCode from 'qrcode';
import crypto from 'node:crypto';
import type { Audio, ClientMsg, NowPlaying, ServerMsg } from '../shared/protocol';
import { openUrl, runAction } from './actions';
import {
  AiBridge,
  claudeHasQuestionHook,
  claudeHookPort,
  claudeHooksInstalled,
  codexHooksInstalled,
  geminiHooksInstalled,
  installClaudeHooks,
  installCodexHooks,
  installGeminiHooks,
  uninstallClaudeHooks,
  uninstallCodexHooks,
  uninstallGeminiHooks,
  writeHookScript,
} from './ai';
import { ChunkTransfers } from './chunks';
import { loadConfig, newToken, saveConfig, type Config } from './config';
import { defaultDeck, sanitizeDeck } from './deck';
import { click, media, moveBy, pressCombo, scroll, toggleButton, typeText } from './input';
import { HomeAssistant, HookStore, isProtectedName, killProcess, listProcesses, processName } from './integrations';
import { getAudio, getNowPlaying, setAudio, stopMediaHelper } from './media';
import { lanAddresses } from './network';
import { haEntities, sanitizePanel } from './panel';
import { RemoteLink } from './remote';
import { PcAlarms } from './alarms';
import { BtLink } from './btlink';
import { BtPairing } from './btpair';
import { ScreenShare } from './screen';
import { Updater } from './updater';
import { LocalServer, type ApiRequest } from './server';
import { readStats } from './system';

if (!app.requestSingleInstanceLock()) app.quit();

const ROOT = app.getAppPath();
const asset = (name: string) => path.join(ROOT, 'assets', name);

let cfg: Config;
let server: LocalServer;
let remote: RemoteLink;
let chunks: ChunkTransfers;
let ai: AiBridge;
let ha: HomeAssistant;
let scr: ScreenShare;
let updater: Updater;
let alarms: PcAlarms;
let bt: BtLink;
let btPair: BtPairing;
const hooks = new HookStore();
let win: BrowserWindow | null = null;
let tray: Tray | null = null;
let quitting = false;
const recentReceived: string[] = [];

const receiveDir = () => path.join(app.getPath('downloads'), 'PocketDesk');
const QR_OPTS = { margin: 1, width: 560, color: { dark: '#0b0d12', light: '#ffffff' } };

/** Phones connected over Wi-Fi plus phones connected through the relay. */
const phoneCount = () => (server?.clientCount ?? 0) + (remote?.clientCount ?? 0) + (bt?.clientCount ?? 0);

function broadcast(m: ServerMsg): void {
  server.broadcast(m);
  remote.broadcast(m);
  bt.broadcast(m);
}

function startBluetooth(): void {
  if (cfg.bluetooth) void bt.start(cfg.token).catch((e) => console.error('[bt]', e));
  else bt.stop();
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
    screen: { enabled: cfg.screenShare, viewing: scr.active },
    bluetooth: { enabled: cfg.bluetooth, status: bt.status, detail: bt.detail, clients: bt.clientCount, pair: btPair.state },
    version: app.getVersion(),
    update: updater.state,
    accessibilityNeeded: process.platform === 'darwin' && !systemPreferences.isTrustedAccessibilityClient(false),
    integrations: {
      ai: {
        claude: claudeHooksInstalled(),
        codex: codexHooksInstalled(),
        gemini: geminiHooksInstalled(),
        sessions: ai.snapshot().sessions.length,
        apiUrl: `http://127.0.0.1:${server.port}/api/ai/ask`,
        apiKey: cfg.aiKey,
      },
      push: {
        url: `http://127.0.0.1:${server.port}/api/push?key=${cfg.pushKey}`,
        lanUrl: `http://${address}:${server.port}/api/push?key=${cfg.pushKey}`,
        fromLan: cfg.pushFromLan,
      },
      ha: { url: cfg.ha.url, hasToken: !!cfg.ha.token },
    },
  };
}

async function pushState(): Promise<void> {
  if (win && !win.isDestroyed()) win.webContents.send('state', await desktopState());
  updateTray();
}

// ---------------------------------------------------------------- phone messages
function handleMessage(msg: ClientMsg, reply: (m: ServerMsg) => void, ws: object, viaRelay: boolean): void {
  if (scr.handle(msg, reply, ws, { allowed: cfg.screenShare, remote: viaRelay })) return;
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
        runAction(btn.action, { haCall: (svc, ent) => ha.call(svc, ent) }).catch((e) =>
          reply({ t: 'error', text: e instanceof Error ? e.message : String(e) }),
        );
        break;
      }
      case 'live':
        if (msg.on) {
          liveSubscribers.add(ws);
          if (lastAudio) reply({ t: 'audio', audio: lastAudio });
          reply({ t: 'np', np: lastNp });
          void pollLive();
        } else liveSubscribers.delete(ws);
        break;
      case 'audio.set': {
        const what = msg.what === 'mic' ? 'mic' : 'vol';
        const value = typeof msg.value === 'number' && isFinite(msg.value) ? msg.value : undefined;
        const mute = msg.mute === 'toggle' || typeof msg.mute === 'boolean' ? msg.mute : undefined;
        void setAudio(what, value, mute)
          .then(() => pollLive(true))
          .catch(() => reply({ t: 'error', text: 'Could not change the volume on this PC' }));
        break;
      }
      case 'procs':
        void listProcesses().then(
          (procs) => reply({ t: 'procs', procs }),
          () => reply({ t: 'error', text: 'Could not list processes' }),
        );
        break;
      case 'proc.kill': {
        const pid = Number(msg.pid);
        void processName(pid).then((name) => {
          try {
            if (!name) throw new Error('That process has already exited');
            if (isProtectedName(name)) throw new Error(`${name} is a system process`);
            killProcess(pid);
            reply({ t: 'toast', text: `Closed ${name}` });
            void listProcesses().then((procs) => reply({ t: 'procs', procs }));
          } catch (e) {
            reply({ t: 'error', text: e instanceof Error ? e.message : String(e) });
          }
        });
        break;
      }
      case 'panel.save': {
        const pages = sanitizePanel(msg.pages);
        if (!pages) throw new Error('Invalid panel layout');
        cfg.panel = pages;
        saveConfig(cfg);
        broadcast({ t: 'panel', pages });
        void pollHa();
        break;
      }
      case 'reminders':
        alarms.set(msg.items);
        break;
      case 'open.url':
        openUrl(String(msg.url).trim().slice(0, 2000));
        break;
      case 'ha.call':
        ha.call(String(msg.service), String(msg.entity)).then(
          () => void pollHa(),
          (e) => reply({ t: 'error', text: e instanceof Error ? e.message : String(e) }),
        );
        break;
      case 'ai.answer':
        if (!ai.answer(String(msg.id), typeof msg.choice === 'string' ? msg.choice : msg.allow ? 'allow' : 'deny', msg.answers)) {
          reply({ t: 'toast', text: 'That request was already answered' });
        }
        break;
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

// ---------------------------------------------------------------- volume, now playing, Home Assistant
// Polled only while a phone shows something that needs it, and broadcast only when it changes.
const liveSubscribers = new Set<object>();
let lastAudio: Audio | null = null;
let lastNp: NowPlaying | null = null;
let liveBusy = false;
let npTicks = 0;
const npKey = (n: NowPlaying | null) => (n ? `${n.title}|${n.artist}|${n.playing}|${n.duration}` : '');

async function pollLive(force = false): Promise<void> {
  if (liveBusy || (!force && liveSubscribers.size === 0)) return;
  liveBusy = true;
  try {
    const [a, np] = await Promise.all([getAudio(), getNowPlaying()]);
    if (force || JSON.stringify(a) !== JSON.stringify(lastAudio)) broadcast({ t: 'audio', audio: a });
    // The position moves every poll: send on track / play-state changes, plus every ~10 s to resync.
    if (npKey(np) !== npKey(lastNp) || ++npTicks % 5 === 0) broadcast({ t: 'np', np });
    lastAudio = a;
    lastNp = np;
  } finally {
    liveBusy = false;
  }
}
setInterval(() => void pollLive(), 2000).unref();

async function pollHa(): Promise<void> {
  if (!ha?.configured || phoneCount() === 0) return;
  const ids = haEntities(cfg.panel);
  if (ids.length) broadcast({ t: 'ha', states: await ha.states(ids) });
}
setInterval(() => void pollHa(), 10_000).unref();

// ---------------------------------------------------------------- local APIs (Claude Code hooks, webhooks)
function sameSecret(given: unknown, expected: string): boolean {
  if (typeof given !== 'string') return false;
  const x = Buffer.from(given);
  const y = Buffer.from(expected);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

async function handleApi(req: ApiRequest): Promise<{ status: number; body?: unknown }> {
  if (req.path.startsWith('/api/ai/')) {
    // Only programs on this computer, with the secret PocketDesk wrote into their settings.
    if (!req.local || !sameSecret(req.headers['x-pocketdesk-key'], cfg.aiKey)) {
      return { status: 403, body: { error: 'Forbidden' } };
    }
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    try {
      switch (req.path) {
        case '/api/ai/claude':
          return { status: 200, body: (await ai.handle(body, 'claude', req.query.get('ask') === '1')) ?? undefined };
        case '/api/ai/hook': {
          const agent = (req.query.get('agent') ?? 'other').replace(/[^a-z0-9_-]/gi, '').slice(0, 30) || 'other';
          return { status: 200, body: (await ai.handle(body, agent)) ?? undefined };
        }
        case '/api/ai/ask':
          return { status: 200, body: { answer: await ai.askApi(body) } };
        case '/api/ai/status':
          ai.statusApi(body);
          return { status: 200, body: { ok: true } };
      }
    } catch (e) {
      return { status: 400, body: { error: e instanceof Error ? e.message : String(e) } };
    }
    return { status: 404, body: { error: 'Not found' } };
  }
  if (req.path === '/api/push') {
    if (!req.local && !cfg.pushFromLan) return { status: 403, body: { error: 'Webhooks from the network are turned off' } };
    if (!sameSecret(req.query.get('key') ?? req.headers['x-pocketdesk-key'], cfg.pushKey)) {
      return { status: 403, body: { error: 'Wrong key' } };
    }
    try {
      const r = hooks.apply(req.body);
      if (r.value) broadcast({ t: 'hooks', hooks: hooks.list() });
      if (r.notify) broadcast({ t: 'notify', ...r.notify });
      return { status: 200, body: { ok: true, phones: phoneCount() } };
    } catch (e) {
      return { status: 400, body: { error: e instanceof Error ? e.message : String(e) } };
    }
  }
  return { status: 404, body: { error: 'Not found' } };
}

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
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#0b0d12' : '#f3f4f8',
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
  const watching = scr?.active;
  tray.setToolTip(
    watching
      ? 'PocketDesk — a phone is viewing your screen'
      : `PocketDesk — ${n === 0 ? 'no phone connected' : `${n} phone${n > 1 ? 's' : ''} connected`}`,
  );
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: n === 0 ? 'No phone connected' : `${n} phone${n > 1 ? 's' : ''} connected`, enabled: false },
      ...(watching
        ? [{ label: '🔴 Stop screen viewing', click: () => scr.stop(undefined, 'Stopped on the PC') }]
        : []),
      ...(updater?.state.status === 'ready'
        ? [{ label: `⬆️ Restart to update to ${updater.state.version}`, click: () => updater.install() }]
        : []),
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
    if (cfg.bluetooth) bt.broadcast({ t: 'revoked' });
    startBluetooth(); // and a new Bluetooth service id
    await pushState();
  });
  ipcMain.handle('ai-agent', async (_e, agent: unknown, on: unknown) => {
    try {
      if (agent === 'claude') {
        if (on) installClaudeHooks(server.port, cfg.aiKey);
        else uninstallClaudeHooks();
      } else if (agent === 'codex' || agent === 'gemini') {
        if (on) writeHookScript(server.port, cfg.aiKey);
        if (agent === 'codex') (on ? installCodexHooks : uninstallCodexHooks)();
        else (on ? installGeminiHooks : uninstallGeminiHooks)();
      }
    } catch (e) {
      dialog.showErrorBox('PocketDesk', e instanceof Error ? e.message : String(e));
    }
    await pushState();
  });
  ipcMain.handle('push-lan', async (_e, on: unknown) => {
    cfg.pushFromLan = !!on;
    saveConfig(cfg);
    await pushState();
  });
  ipcMain.handle('push-regen', async () => {
    cfg.pushKey = newToken();
    saveConfig(cfg);
    await pushState();
  });
  ipcMain.handle('copy-text', (_e, text: unknown) => {
    if (typeof text === 'string') clipboard.writeText(text);
  });
  ipcMain.handle('set-ha', async (_e, url: unknown, token: unknown) => {
    const u = typeof url === 'string' ? url.trim().replace(/\/+$/, '') : '';
    if (u && !/^https?:\/\/\S+$/.test(u)) return 'Enter an address like http://homeassistant.local:8123';
    const t = typeof token === 'string' ? token.trim() : '';
    cfg.ha = u ? { url: u, token: t || cfg.ha.token } : { url: '', token: '' };
    saveConfig(cfg);
    void pollHa();
    await pushState();
    if (!u) return 'Removed';
    try {
      return `Connected to ${await ha.test()}`;
    } catch (e) {
      return e instanceof Error ? e.message : String(e);
    }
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
  ipcMain.handle('set-screen-share', async (_e, on: unknown) => {
    cfg.screenShare = !!on;
    saveConfig(cfg);
    if (!cfg.screenShare) scr.stop(undefined, 'Screen viewing was turned off on the PC');
    await pushState();
  });
  ipcMain.handle('set-bluetooth', async (_e, on: unknown) => {
    cfg.bluetooth = !!on;
    saveConfig(cfg);
    startBluetooth();
    await pushState();
  });
  ipcMain.handle('bt-pair', async (_e, action: unknown) => {
    if (action === 'start') {
      // One Bluetooth search at a time: pause the normal one while pairing.
      bt.stop();
      await btPair.start().catch((e) => console.error('[bt-pair]', e));
    } else if (action === 'confirm') {
      await btPair.confirm();
    } else {
      btPair.cancel();
      startBluetooth();
    }
  });
  ipcMain.handle('update-check', () => updater.check());
  ipcMain.handle('update-install', () => updater.install());
  ipcMain.handle('stop-screen', () => scr.stop(undefined, 'Stopped on the PC'));
  ipcMain.handle('ask-accessibility', () => {
    if (process.platform === 'darwin') systemPreferences.isTrustedAccessibilityClient(true);
  });
  ipcMain.handle('open-external', (_e, url: unknown) => {
    if (typeof url === 'string' && /^https?:\/\//.test(url)) void shell.openExternal(url);
  });
}

// ---------------------------------------------------------------- startup
app.on('second-instance', () => showWindow());
app.on('before-quit', () => {
  quitting = true;
  stopMediaHelper();
});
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
    api: handleApi,
  });
  remote = new RemoteLink();
  ai = new AiBridge(() => phoneCount() > 0);
  ai.on('notify', (title: string, text: string) => broadcast({ t: 'notify', title, text }));
  ai.on('change', () => {
    broadcast({ t: 'ai', ...ai.snapshot() });
    void pushState();
  });
  ha = new HomeAssistant(() => cfg.ha);
  scr = new ScreenShare(ROOT, path.join(__dirname, '..', 'preload'));
  updater = new Updater();
  bt = new BtLink(ROOT, path.join(__dirname, '..', 'preload'));
  btPair = new BtPairing(ROOT, path.join(__dirname, '..', 'preload'), () => ({
    token: cfg.token,
    lan: pairingUrl().url,
    relay: cfg.remote ? remoteUrl() : '',
    host: os.hostname(),
  }));
  btPair.on('change', () => {
    if (btPair.state.status === 'error') startBluetooth(); // pairing gave up: resume the normal search
    void pushState();
  });
  // A phone just got the pairing code over Bluetooth: start the normal Bluetooth connection.
  btPair.on('paired', () => {
    cfg.bluetooth = true;
    saveConfig(cfg);
    startBluetooth();
    void pushState();
  });
  alarms = new PcAlarms(ROOT, path.join(__dirname, '..', 'preload'), (items) => {
    cfg.reminders = items;
    saveConfig(cfg);
  });
  alarms.set(cfg.reminders, false);
  updater.on('change', () => void pushState());
  let wasViewing = false;
  scr.on('change', () => {
    // Make it obvious on the PC whenever someone is watching.
    if (scr.active && !wasViewing && Notification.isSupported()) {
      new Notification({ title: 'PocketDesk', body: 'A phone is viewing your screen. Stop it from the tray icon.' }).show();
    }
    wasViewing = scr.active;
    void pushState();
  });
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
      panel: cfg.panel,
      hooks: hooks.list(),
      ai: ai.snapshot(),
      ha: ha.configured,
      screen: cfg.screenShare,
    });
    if (ha.configured && haEntities(cfg.panel).length) void pollHa();
  };
  // Wi-Fi phones and relay phones are handled the same way.
  for (const link of [server, remote, bt]) {
    const viaRelay = link !== server; // the relay and Bluetooth: slower links, sealed messages
    link.on('message', (m: ClientMsg, r: (m: ServerMsg) => void, p: object) => handleMessage(m, r, p, viaRelay));
    link.on('connect', sayHello);
    link.on('disconnect', (peer: object) => {
      statsSubscribers.delete(peer);
      liveSubscribers.delete(peer);
      chunks.dropPeer(peer);
      scr.stop(peer);
    });
    link.on('clients', () => void pushState());
  }
  remote.on('status', () => void pushState());
  bt.on('status', () => void pushState());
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
  startBluetooth();
  // Keep the agents' hooks pointing at this port (it changes if 7420 is taken) and up to date.
  try {
    const hookPort = claudeHookPort();
    if (hookPort && (hookPort !== server.port || !claudeHasQuestionHook())) installClaudeHooks(server.port, cfg.aiKey);
    if (codexHooksInstalled() || geminiHooksInstalled()) writeHookScript(server.port, cfg.aiKey);
  } catch (e) {
    console.error('[ai] could not update hooks', e);
  }
  const hidden = process.argv.includes('--hidden') || app.getLoginItemSettings().wasOpenedAtLogin;
  if (!hidden) createWindow();
  else if (process.platform === 'darwin') app.dock?.hide();

  // macOS needs Accessibility permission for mouse/keyboard control.
  if (process.platform === 'darwin' && !systemPreferences.isTrustedAccessibilityClient(false)) {
    showWindow();
  }
  console.log(`[PocketDesk] listening on ${pairingUrl().address}:${server.port}`);
});
