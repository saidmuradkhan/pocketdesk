import './styles.css';
import { Conn, forgetToken, readPairing, type Pairing, type Status } from './conn';
import { initDeck, setDeck } from './deck';
import { initPad, setPadPlatform } from './pad';
import { initScreen } from './screen';
import { renderStats } from './stats';
import { abortTransfers, handleTransferMsg, initTransfer, setFiles, setPcClip } from './transfer';
import { $, settings, toast } from './ui';

type Tab = 'deck' | 'pad' | 'stats' | 'transfer';
const TABS: Tab[] = ['deck', 'pad', 'stats', 'transfer'];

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
    if (s !== 'online') abortTransfers();
  };
  conn.onOpen = () => {
    if (tab === 'stats') conn.send({ t: 'stats', on: true });
  };
  conn.onMessage = (m) => {
    switch (m.t) {
      case 'hello':
        host = m.host;
        $('host').textContent = m.host;
        setPadPlatform(m.platform);
        setDeck(m.deck);
        setFiles(m.files);
        if (m.clip != null) setPcClip(m.clip);
        break;
      case 'deck':
        setDeck(m.buttons);
        break;
      case 'stats':
        renderStats(m.stats);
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
        handleTransferMsg(m);
    }
  };

  // Tabs
  const show = (t: Tab) => {
    if (tab === 'stats' && t !== 'stats') conn.send({ t: 'stats', on: false });
    if (t === 'stats' && tab !== 'stats') conn.send({ t: 'stats', on: true });
    tab = t;
    for (const x of TABS) $(`view-${x}`).hidden = x !== t;
    document.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((b) => {
      b.classList.toggle('active', b.dataset.tab === t);
    });
    document.body.dataset.tab = t;
    $('deck-edit').hidden = t !== 'deck';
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
  show(TABS.includes(saved as Tab) ? (saved as Tab) : 'deck');

  // Settings
  const sens = $<HTMLInputElement>('sens');
  const scrollSens = $<HTMLInputElement>('scroll-sens');
  const haptics = $<HTMLInputElement>('haptics');
  const autofs = $<HTMLInputElement>('autofs');
  autofs.onchange = () => settings.set('autoFs', autofs.checked ? '1' : '0');
  $('settings-btn').onclick = () => {
    sens.value = String(settings.sens);
    scrollSens.value = String(settings.scrollSens);
    haptics.checked = settings.haptics;
    autofs.checked = settings.autoFs;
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
      location.reload();
    }
  });

  initScreen();
  initDeck(conn);
  initPad(conn);
  initTransfer(conn);

  // Reconnect quickly when the phone wakes up or the network comes back.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') conn.kick();
  });
  window.addEventListener('online', () => conn.kick());
  window.addEventListener('pageshow', () => conn.kick());

  conn.connect();
}
