import './styles.css';
import { Conn, forgetToken, readPairing, type Pairing, type Status } from './conn';
import { initControls, notify } from './controls';
import { initDeck, setDeck } from './deck';
import { initPanel, panelNeeds, panelShown, setPanel } from './panel';
import { initPad, setPadPlatform } from './pad';
import { androidBrowser, APK_URL, nativeApp } from './native';
import { initReminders, syncReminders } from './reminders';
import { initScreen } from './screen';
import { handleScreenMsg, initScreenView, screenHello, screenOffline, screenShown } from './screenview';
import { renderStats } from './stats';
import { emit, pushStats, store } from './store';
import { abortTransfers, handleTransferMsg, initTransfer, setFiles, setPcClip } from './transfer';
import { $, applyTheme, settings, toast } from './ui';

type Tab = 'panel' | 'deck' | 'pad' | 'screen' | 'stats' | 'transfer';
const TABS: Tab[] = ['panel', 'deck', 'pad', 'screen', 'stats', 'transfer'];

applyTheme();
matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => applyTheme());

// Offer the Android app to Android phones that use a browser tab.
document.querySelectorAll<HTMLAnchorElement>('.get-apk').forEach((a) => {
  a.href = APK_URL;
  a.hidden = !androidBrowser;
});
if (nativeApp) document.body.classList.add('in-app');

const pairing = readPairing();
if (!pairing) {
  $('pair').hidden = false;
} else {
  start(pairing);
}

/** Reload at most once per PC version, so a mismatch can never loop. */
function reloadOnce(version: string): boolean {
  try {
    if (sessionStorage.getItem('pocketdesk.reloadedFor') === version) return false;
    sessionStorage.setItem('pocketdesk.reloadedFor', version);
  } catch {
    return false;
  }
  location.reload();
  return true;
}

function start({ token, mode }: Pairing): void {
  $('app').hidden = false;
  document.body.classList.toggle('remote', mode === 'remote');
  document.body.classList.toggle('bt', mode === 'bt');
  const conn = new Conn(token, mode);
  let tab: Tab = 'deck';
  let host = '';

  const statusText: Record<Status, string> = {
    connecting: 'Connecting…',
    online: 'Connected',
    offline: mode === 'remote' ? 'No internet — retrying…' : mode === 'bt' ? 'Bluetooth is off' : 'Reconnecting…',
    nohost:
      mode === 'bt'
        ? 'Waiting for the computer — turn on Bluetooth in PocketDesk on the PC'
        : 'Computer is offline — is PocketDesk running?',
    unpaired: 'Pairing code changed — scan the QR code again',
  };
  conn.onStatus = (s) => {
    $('dot').className = `dot ${s}`;
    $('status').textContent = s === 'offline' && mode === 'bt' && conn.btError ? conn.btError : statusText[s];
    if (!host) $('host').textContent = s === 'online' ? 'Computer' : 'PocketDesk';
    document.body.classList.toggle('offline', s !== 'online');
    if (s !== 'online') {
      abortTransfers();
      screenOffline();
    }
    // In the app, a revoked pairing code goes straight back to the scan screen.
    if (s === 'unpaired' && nativeApp) setTimeout(() => nativeApp!.forget(), 2500);
  };
  // Ask the PC only for the live data the current tab shows.
  let subs = { stats: false, live: false };
  const syncSubs = (force = false) => {
    const need = panelNeeds();
    const want = {
      stats: tab === 'stats' || (tab === 'panel' && need.stats),
      live: tab === 'deck' || (tab === 'panel' && need.live),
    };
    if (force || want.stats !== subs.stats) conn.send({ t: 'stats', on: want.stats });
    if (force || want.live !== subs.live) conn.send({ t: 'live', on: want.live });
    subs = want;
  };
  conn.onOpen = () => syncSubs(true);
  conn.onMessage = (m) => {
    switch (m.t) {
      case 'hello':
        // The PC was updated while this page stayed open: load the new page it serves.
        if (conn.mode === 'lan' && m.version && m.version !== __APP_VERSION__ && reloadOnce(m.version)) return;
        host = m.host;
        $('host').textContent = m.host;
        setPadPlatform(m.platform);
        setDeck(m.deck);
        setFiles(m.files);
        if (m.clip != null) setPcClip(m.clip);
        store.hooks = m.hooks;
        store.ai = m.ai;
        store.haReady = m.ha;
        setPanel(m.panel);
        emit('hooks');
        emit('ai');
        syncSubs(true);
        screenHello(m.screen);
        syncReminders();
        break;
      case 'panel':
        setPanel(m.pages);
        syncSubs();
        break;
      case 'audio':
        store.audio = m.audio;
        emit('audio');
        break;
      case 'np':
        store.np = m.np;
        store.npAt = Date.now();
        emit('np');
        break;
      case 'procs':
        store.procs = m.procs;
        emit('procs');
        break;
      case 'hooks':
        store.hooks = m.hooks;
        emit('hooks');
        break;
      case 'ha':
        store.ha = { ...store.ha, ...m.states };
        store.haReady = true;
        emit('ha');
        break;
      case 'ai':
        store.ai = { sessions: m.sessions, prompts: m.prompts };
        emit('ai');
        break;
      case 'notify':
        notify(m.title, m.text);
        break;
      case 'deck':
        setDeck(m.buttons);
        break;
      case 'stats':
        pushStats(m.stats);
        if (tab === 'stats') renderStats(m.stats);
        break;
      case 'clip':
        setPcClip(m.text);
        break;
      case 'files':
        setFiles(m.files);
        break;
      case 'toast':
        toast(m.text);
        break;
      case 'error':
        toast(m.text, 'error');
        break;
      default:
        if (!handleScreenMsg(m)) handleTransferMsg(m);
    }
  };

  // Tabs
  const show = (t: Tab) => {
    tab = t;
    syncSubs();
    if (t === 'stats' && store.stats) renderStats(store.stats);
    for (const x of TABS) $(`view-${x}`).hidden = x !== t;
    document.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((b) => {
      b.classList.toggle('active', b.dataset.tab === t);
    });
    document.body.dataset.tab = t;
    $('deck-edit').hidden = t !== 'deck';
    $('deck-only').hidden = t !== 'deck';
    if (t !== 'deck') setDeckOnly(false);
    $('panel-edit').hidden = t !== 'panel';
    panelShown(t === 'panel');
    screenShown(t === 'screen');
    try {
      localStorage.setItem('pocketdesk.tab', t);
    } catch {
      /* ignore */
    }
  };
  document.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((b) => {
    b.onclick = () => show(b.dataset.tab as Tab);
  });
  let saved: string | null = null;
  try {
    saved = localStorage.getItem('pocketdesk.tab');
  } catch {
    /* ignore */
  }
  // Settings
  const sens = $<HTMLInputElement>('sens');
  const scrollSens = $<HTMLInputElement>('scroll-sens');
  const haptics = $<HTMLInputElement>('haptics');
  const autofs = $<HTMLInputElement>('autofs');
  const wakelock = $<HTMLInputElement>('wakelock');
  wakelock.onchange = () => {
    try {
      localStorage.setItem('pocketdesk.wakelock', wakelock.checked ? '1' : '0');
    } catch {
      /* ignore */
    }
    panelShown(tab === 'panel');
  };
  autofs.onchange = () => settings.set('autoFs', autofs.checked ? '1' : '0');
  const theme = $<HTMLSelectElement>('theme');
  theme.onchange = () => applyTheme(theme.value);
  $('settings-btn').onclick = () => {
    sens.value = String(settings.sens);
    scrollSens.value = String(settings.scrollSens);
    haptics.checked = settings.haptics;
    autofs.checked = settings.autoFs;
    theme.value = document.documentElement.dataset.theme ?? '';
    try {
      wakelock.checked = localStorage.getItem('pocketdesk.wakelock') !== '0';
    } catch {
      wakelock.checked = true;
    }
    wakelock.disabled = !('wakeLock' in navigator);
    const dlg = $<HTMLDialogElement>('settings');
    dlg.returnValue = '';
    dlg.showModal();
  };
  sens.oninput = () => settings.set('sens', sens.value);
  scrollSens.oninput = () => settings.set('scrollSens', scrollSens.value);
  haptics.onchange = () => settings.set('haptics', haptics.checked ? '1' : '0');
  $('settings').addEventListener('close', () => {
    if ($<HTMLDialogElement>('settings').returnValue === 'forget' && confirm('Unpair this phone?')) {
      forgetToken();
      if (nativeApp) nativeApp.forget();
      else location.reload();
    }
  });

  // Deck layout options (remembered on this phone).
  const pref = (k: string, def: boolean) => {
    try {
      const v = localStorage.getItem(k);
      return v == null ? def : v === '1';
    } catch {
      return def;
    }
  };
  const setPref = (k: string, on: boolean) => {
    try {
      localStorage.setItem(k, on ? '1' : '0');
    } catch {
      /* ignore */
    }
  };
  const applyDeckPrefs = () => {
    document.body.classList.toggle('no-deck-media', !pref('pocketdesk.deckMedia', true));
    document.body.classList.toggle('no-deck-vol', !pref('pocketdesk.deckVol', true));
  };
  applyDeckPrefs();
  const deckMedia = $<HTMLInputElement>('deck-media');
  const deckVol = $<HTMLInputElement>('deck-vol');
  deckMedia.onchange = () => (setPref('pocketdesk.deckMedia', deckMedia.checked), applyDeckPrefs());
  deckVol.onchange = () => (setPref('pocketdesk.deckVol', deckVol.checked), applyDeckPrefs());
  $('settings-btn').addEventListener('click', () => {
    deckMedia.checked = pref('pocketdesk.deckMedia', true);
    deckVol.checked = pref('pocketdesk.deckVol', true);
  });
  // "Buttons only": hide the header, tab bar, media and volume rows.
  function setDeckOnly(on: boolean): void {
    document.body.classList.toggle('deck-only', on);
    setPref('pocketdesk.deckOnly', on);
  }
  $('deck-only').onclick = () => setDeckOnly(true);
  $('deck-exit').onclick = () => setDeckOnly(false);

  initScreen();
  initDeck(conn);
  initControls(conn);
  initPanel(conn);
  initPad(conn);
  initTransfer(conn);
  initScreenView(conn);
  initReminders(conn);

  // Android app: switch between Wi-Fi / Anywhere and Bluetooth.
  const app = (window as Window & { PocketDeskApp?: { useBluetooth?(on: boolean): void; hasBluetooth?(): boolean } }).PocketDeskApp;
  const btBtn = $<HTMLButtonElement>('bt-switch');
  if (app?.useBluetooth && (mode === 'bt' || app.hasBluetooth?.())) {
    btBtn.hidden = false;
    btBtn.textContent = mode === 'bt' ? '📶 Back to Wi-Fi / Anywhere' : '🔵 Connect over Bluetooth';
    btBtn.onclick = () => app.useBluetooth!(mode !== 'bt');
  }
  show(TABS.includes(saved as Tab) ? (saved as Tab) : 'panel');
  if (tab === 'deck' && pref('pocketdesk.deckOnly', false)) setDeckOnly(true);

  // Reconnect quickly when the phone wakes up or the network comes back.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') conn.kick();
  });
  window.addEventListener('online', () => conn.kick());
  window.addEventListener('pageshow', () => conn.kick());

  conn.connect();
}
