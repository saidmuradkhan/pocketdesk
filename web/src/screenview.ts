// "Screen" tab: watch the PC's monitor and use it by touch.
// Video comes over WebRTC (direct, smooth). If no direct path is found within a few seconds,
// the PC sends JPEG frames over the existing connection instead (works everywhere, slower).
//
// Gestures: tap = click · two quick taps = double-click · long-press = right-click
// one-finger drag = drag with the left button · pinch = zoom · two fingers = scroll (pan when zoomed)
import { ICE_SERVERS, type PtrAction, type ScreenInfo, type ServerMsg } from '../../src/shared/protocol';
import type { Conn } from './conn';
import { attachKeyboard, attachPad } from './pad';
import { $, buzz, settings } from './ui';

type Mode = 'rtc' | 'jpeg';

let conn: Conn;
let shown = false;
let mode: Mode = 'rtc';
let rtcFailed = false; // a direct connection didn't work on this network: go straight to JPEG
let pc: RTCPeerConnection | null = null;
let fallback: ReturnType<typeof setTimeout> | undefined;
let display = '';
let running = false;
// From the PC's hello: true / false (turned off), undefined = PC app too old for screen view.
let available: boolean | undefined;
let helloSeen = false;

// Picture size and how it's placed on the stage.
let vw = 0;
let vh = 0;
let baseW = 0;
let baseH = 0;
let zoom = 1;
let ox = 0;
let oy = 0;

const stage = () => $('scr-stage');
const box = () => $('scr-box');
const video = () => $<HTMLVideoElement>('scr-video');
const img = () => $<HTMLImageElement>('scr-img');

function message(text: string, retry = false): void {
  $('scr-msg').hidden = !text;
  $('scr-msg-text').textContent = text;
  $('scr-retry').hidden = !retry;
}

function info(text: string): void {
  $('scr-info').textContent = text;
}

// ------------------------------------------------------------------ session
function begin(m: Mode): void {
  closePeer();
  if (conn.mode === 'bt') return message('Screen view needs Wi-Fi or Anywhere: Bluetooth is too slow for video. The touchpad below still works.');
  if (!helloSeen) return message('Connecting…');
  if (available === undefined) return message('Update PocketDesk on the computer to see its screen here.');
  if (!available) return message('Screen viewing is turned off in PocketDesk on the computer.', true);
  if (m === 'rtc' && (rtcFailed || !('RTCPeerConnection' in window))) m = 'jpeg';
  mode = m;
  running = true;
  message(m === 'rtc' ? 'Connecting to the screen…' : 'Connecting to the screen (compatibility mode)…');
  info('');
  if (m === 'rtc') {
    openPeer();
    fallback = setTimeout(() => {
      rtcFailed = true;
      begin('jpeg');
    }, 9000);
  }
  if (!conn.send({ t: 'scr.start', display: display || undefined, mode: m })) {
    running = false;
    message('Not connected to the PC', true);
  }
}

function end(text: string, retry: boolean): void {
  if (running) conn.send({ t: 'scr.stop' });
  running = false;
  closePeer();
  message(text, retry);
}

function openPeer(): void {
  const p = new RTCPeerConnection({ iceServers: ICE_SERVERS });
  pc = p;
  p.onicecandidate = (e) => {
    if (e.candidate && pc === p) conn.send({ t: 'scr.ice', cand: e.candidate.toJSON() as never });
  };
  p.ontrack = (e) => {
    const v = video();
    v.srcObject = e.streams[0] ?? new MediaStream([e.track]);
    v.hidden = false;
    img().hidden = true;
    void v.play().catch(() => {});
  };
  let lost: ReturnType<typeof setTimeout> | undefined;
  p.onconnectionstatechange = () => {
    if (pc !== p) return;
    const s = p.connectionState;
    if (s === 'connected') {
      clearTimeout(fallback);
      clearTimeout(lost);
      info('Direct · HD');
    } else if (s === 'failed') {
      rtcFailed = true;
      begin('jpeg');
    } else if (s === 'disconnected') {
      lost = setTimeout(() => pc === p && p.connectionState !== 'connected' && begin('jpeg'), 5000);
    }
  };
}

function closePeer(): void {
  clearTimeout(fallback);
  if (pc) pc.close();
  pc = null;
  const v = video();
  v.srcObject = null;
}

/** Screen messages from the PC. */
export function handleScreenMsg(m: ServerMsg): boolean {
  switch (m.t) {
    case 'scr.ready':
      display = m.display;
      fillDisplays(m.displays);
      return true;
    case 'scr.offer':
      if (pc) void answer(pc, m.sdp);
      return true;
    case 'scr.ice':
      if (pc) void pc.addIceCandidate(m.cand).catch(() => {});
      return true;
    case 'scr.frame': {
      if (!running || mode !== 'jpeg') return true;
      conn.send({ t: 'scr.ack' });
      const i = img();
      i.src = `data:image/jpeg;base64,${m.data}`;
      if (i.hidden) {
        i.hidden = false;
        video().hidden = true;
        message('');
        info('Compatibility mode');
      }
      setSize(m.w, m.h);
      return true;
    }
    case 'scr.end':
      running = false;
      closePeer();
      message(m.text, true);
      return true;
  }
  return false;
}

async function answer(p: RTCPeerConnection, sdp: string): Promise<void> {
  try {
    await p.setRemoteDescription({ type: 'offer', sdp });
    const a = await p.createAnswer();
    await p.setLocalDescription(a);
    if (pc === p) conn.send({ t: 'scr.answer', sdp: p.localDescription!.sdp });
  } catch {
    rtcFailed = true;
    begin('jpeg');
  }
}

function fillDisplays(list: ScreenInfo[]): void {
  const sel = $<HTMLSelectElement>('scr-display');
  sel.replaceChildren(
    ...list.map((d) => {
      const o = document.createElement('option');
      o.value = d.id;
      o.textContent = d.label + (d.primary && list.length > 1 ? ' (main)' : '');
      o.selected = d.id === display;
      return o;
    }),
  );
  sel.hidden = list.length < 2;
}

/** The tab became visible / hidden. */
export function screenShown(on: boolean): void {
  if (on === shown) return;
  shown = on;
  if (on) begin('rtc');
  else end('', false);
}

/** The PC said hello (first connect or reconnect): resume if the tab is open. */
export function screenHello(screen: boolean | undefined): void {
  helloSeen = true;
  available = screen;
  if (shown) begin('rtc');
}

/** The connection dropped. */
export function screenOffline(): void {
  if (!running) return;
  running = false;
  helloSeen = false;
  closePeer();
  message('Connection lost — reconnecting…');
}

// ------------------------------------------------------------------ layout
function setSize(w: number, h: number): void {
  if (w === vw && h === vh) return;
  vw = w;
  vh = h;
  layout(true);
}

function layout(reset = false): void {
  const st = stage();
  const W = st.clientWidth;
  const H = st.clientHeight;
  if (!vw || !vh || !W || !H) return;
  const s = Math.min(W / vw, H / vh);
  baseW = vw * s;
  baseH = vh * s;
  if (reset) zoom = 1;
  clampPan();
  apply();
}

function clampPan(): void {
  const st = stage();
  const W = st.clientWidth;
  const H = st.clientHeight;
  const w = baseW * zoom;
  const h = baseH * zoom;
  ox = w <= W ? (W - w) / 2 : Math.min(0, Math.max(W - w, ox));
  oy = h <= H ? (H - h) / 2 : Math.min(0, Math.max(H - h, oy));
}

function apply(): void {
  const b = box();
  b.style.width = `${baseW * zoom}px`;
  b.style.height = `${baseH * zoom}px`;
  b.style.transform = `translate(${ox}px, ${oy}px)`;
  $('scr-zoom').hidden = zoom < 1.02;
}

/** Finger position (client px) → 0..1 on the PC monitor, or null outside the picture. */
function toScreen(x: number, y: number): { x: number; y: number } | null {
  if (!baseW) return null;
  const r = stage().getBoundingClientRect();
  const nx = (x - r.left - ox) / (baseW * zoom);
  const ny = (y - r.top - oy) / (baseH * zoom);
  if (nx < 0 || ny < 0 || nx > 1 || ny > 1) return null;
  return { x: nx, y: ny };
}

function ptr(act: PtrAction, at: { x: number; y: number } | null): void {
  if (at && running) conn.send({ t: 'scr.ptr', x: at.x, y: at.y, act });
}

// ------------------------------------------------------------------ gestures
interface Pt {
  x: number;
  y: number;
}
const pts = new Map<number, Pt>();

type Gesture =
  | { kind: 'one'; sx: number; sy: number; at: Pt | null; moved: boolean; dragging: boolean; long: boolean; timer: number }
  | { kind: 'two'; d0: number; mx0: number; my0: number; zoom0: number; ox0: number; oy0: number; mode: '' | 'zoom' | 'scroll'; lx: number; ly: number }
  | { kind: 'done' };
let g: Gesture | null = null;
let lastTap: { t: number; x: number; y: number; at: Pt } | null = null;

let moveQueued: Pt | null = null;
function queueMove(p: Pt): void {
  const first = !moveQueued;
  moveQueued = p;
  if (first)
    requestAnimationFrame(() => {
      if (moveQueued) ptr('move', toScreen(moveQueued.x, moveQueued.y));
      moveQueued = null;
    });
}

function two(): { mx: number; my: number; d: number } {
  const [a, b] = [...pts.values()];
  return { mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2, d: Math.hypot(a.x - b.x, a.y - b.y) };
}

function onDown(e: PointerEvent): void {
  stage().setPointerCapture(e.pointerId);
  pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (pts.size === 1) {
    const at = toScreen(e.clientX, e.clientY);
    const gg: Gesture = { kind: 'one', sx: e.clientX, sy: e.clientY, at, moved: false, dragging: false, long: false, timer: 0 };
    gg.timer = window.setTimeout(() => {
      // Long-press: right-click where the finger is.
      if (g === gg && !gg.moved) {
        gg.long = true;
        buzz(20);
        ptr('right', gg.at);
      }
    }, 550);
    g = gg;
  } else if (pts.size === 2) {
    if (g?.kind === 'one') {
      clearTimeout(g.timer);
      if (g.dragging) ptr('up', g.at);
    }
    const t = two();
    g = { kind: 'two', d0: t.d, mx0: t.mx, my0: t.my, zoom0: zoom, ox0: ox, oy0: oy, mode: '', lx: t.mx, ly: t.my };
  }
}

function onMove(e: PointerEvent): void {
  if (!pts.has(e.pointerId)) return;
  pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (g?.kind === 'one') {
    if (!g.moved && Math.hypot(e.clientX - g.sx, e.clientY - g.sy) > 10) {
      g.moved = true;
      clearTimeout(g.timer);
      if (!g.long && g.at) {
        // Drag: press at the start point, then follow the finger.
        g.dragging = true;
        ptr('down', g.at);
      }
    }
    if (g.dragging) {
      g.at = toScreen(e.clientX, e.clientY) ?? g.at;
      queueMove({ x: e.clientX, y: e.clientY });
    }
  } else if (g?.kind === 'two' && pts.size === 2) {
    const t = two();
    if (!g.mode) {
      const pinch = Math.abs(t.d - g.d0) > 24;
      const pan = Math.hypot(t.mx - g.mx0, t.my - g.my0) > 12;
      if (pinch || pan) {
        g.mode = pinch || zoom > 1.02 ? 'zoom' : 'scroll';
        // Scroll whatever is under the fingers.
        if (g.mode === 'scroll') ptr('move', toScreen(t.mx, t.my));
      }
    }
    if (g.mode === 'zoom') {
      const r = stage().getBoundingClientRect();
      zoom = Math.min(6, Math.max(1, (g.zoom0 * t.d) / Math.max(1, g.d0)));
      const k = zoom / g.zoom0;
      // Keep the point between the fingers in place while zooming, and follow their movement.
      ox = t.mx - r.left - (g.mx0 - r.left - g.ox0) * k;
      oy = t.my - r.top - (g.my0 - r.top - g.oy0) * k;
      clampPan();
      apply();
    } else if (g.mode === 'scroll') {
      const dx = (t.mx - g.lx) * settings.scrollSens;
      const dy = (t.my - g.ly) * settings.scrollSens;
      if (dx || dy) conn.send({ t: 'scroll', dx, dy });
    }
    g.lx = t.mx;
    g.ly = t.my;
  }
}

function onUp(e: PointerEvent): void {
  if (!pts.delete(e.pointerId)) return;
  if (g?.kind === 'one') {
    clearTimeout(g.timer);
    if (g.dragging) {
      if (moveQueued) ptr('move', toScreen(moveQueued.x, moveQueued.y));
      moveQueued = null;
      ptr('up', toScreen(e.clientX, e.clientY) ?? g.at);
    } else if (!g.long && !g.moved && g.at && e.type === 'pointerup') {
      // Tap. A second tap close by re-clicks the same spot so the PC sees a double-click.
      const now = performance.now();
      buzz();
      if (lastTap && now - lastTap.t < 350 && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 28) {
        ptr('click', lastTap.at);
        lastTap = null;
      } else {
        ptr('click', g.at);
        lastTap = { t: now, x: e.clientX, y: e.clientY, at: g.at };
      }
    }
    g = null;
  } else if (g) {
    // A two-finger gesture ends when the first finger lifts; ignore the rest until all are up.
    g = pts.size ? { kind: 'done' } : null;
  }
}

export function initScreenView(c: Conn): void {
  conn = c;
  const st = stage();
  st.addEventListener('pointerdown', onDown);
  st.addEventListener('pointermove', onMove);
  st.addEventListener('pointerup', onUp);
  st.addEventListener('pointercancel', onUp);
  st.addEventListener('contextmenu', (e) => e.preventDefault());
  new ResizeObserver(() => layout(true)).observe(st);
  video().addEventListener('resize', () => setSize(video().videoWidth, video().videoHeight));
  video().addEventListener('loadedmetadata', () => {
    setSize(video().videoWidth, video().videoHeight);
    message('');
  });
  $('scr-zoom').onclick = () => {
    zoom = 1;
    clampPan();
    apply();
  };
  $<HTMLSelectElement>('scr-display').onchange = (e) => {
    display = (e.target as HTMLSelectElement).value;
    vw = vh = 0;
    begin('rtc');
  };
  $('scr-retry').onclick = () => begin('rtc');
  attachKeyboard($<HTMLTextAreaElement>('scr-kbd-input'), $('scr-kbd'));

  // Touchpad strip under the picture (remembered on this phone).
  attachPad($('scr-pad'));
  const showPad = (on: boolean) => {
    $('scr-pad').hidden = !on;
    $('scr-pad-btn').classList.toggle('pressed', on);
    try {
      localStorage.setItem('pocketdesk.scrPad', on ? '1' : '0');
    } catch {
      /* ignore */
    }
  };
  let padOn = true;
  try {
    padOn = localStorage.getItem('pocketdesk.scrPad') !== '0';
  } catch {
    /* ignore */
  }
  showPad(padOn);
  $('scr-pad-btn').onclick = () => showPad($('scr-pad').hidden === true);
}
