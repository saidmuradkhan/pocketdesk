import './styles.css';
import { Conn, forgetToken, readPairing, type Pairing, type Status } from './conn';
import { initControls, notify } from './controls';
import { initDeck, setDeck } from './deck';
import { initPanel, panelNeeds, panelShown, setPanel } from './panel';
import { initPad, setPadPlatform } from './pad';
import { androidBrowser, APK_URL, nativeApp } from './native';
import { initScreen } from './screen';
import { handleScreenMsg, initScreenView, screenHello, screenOffline, screenShown } from './screenview';
import { renderStats } from './stats';
import { emit, pushStats, store } from './store';
import { abortTransfers, handleTransferMsg, initTransfer, setFiles, setPcClip } from './transfer';
import { $, settings, toast } from './ui';

type Tab = 'panel' | 'deck' | 'pad' | 'screen' | 'stats' | 'transfer';
const TABS: Tab[] = ['panel', 'deck', 'pad', 'screen', 'stats', 'transfer'];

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

function start({ token, mode }: Pairing): void {
  $('app').hidden = false;
  document.body.classList.toggle('remote', mode === 'remote');
  const conn = new Conn(token, mode);
  let tab: Tab = 'deck';
  let host = '';

  const statusText: Record<Status, string> = {
    connecting: 'Connecting…',
    online: 'Connected',
    offline: mode === 'remote' ? 'No internet — retrying…' : 'Reconnecting…',
    nohost: 'Computer is offline — is PocketDesk running?',
    unpaired: 'Pairing code changed — scan the QR code again',
  };
  conn.onStatus = (s) => {
    $('dot').className = `dot ${s}`;
    $('status').textContent = statusText[s];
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
  $('settings-btn').onclick = () => {
    sens.value = String(settings.sens);
    scrollSens.value = String(settings.scrollSens);
    haptics.checked = settings.haptics;
    autofs.checked = settings.autoFs;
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

  initScreen();
  initDeck(conn);
  initControls(conn);
  initPanel(conn);
  initPad(conn);
  initTransfer(conn);
  initScreenView(conn);
  show(TABS.includes(saved as Tab) ? (saved as Tab) : 'panel');

  // Reconnect quickly when the phone wakes up or the network comes back.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') conn.kick();
  });
  window.addEventListener('online', () => conn.kick());
  window.addEventListener('pageshow', () => conn.kick());

  conn.connect();
}
