import type { MouseButton } from '../../src/shared/protocol';
import type { Conn } from './conn';
import { $, buzz, settings } from './ui';

interface P {
  x: number;
  y: number;
  sx: number;
  sy: number;
  t: number;
  moved: number;
}

const TAP_MS = 220;
const TAP_SLOP = 10; // px
const DOUBLE_TAP_MS = 300;

let conn: Conn;
const pts = new Map<number, P>();
let maxPts = 0; // max fingers during the current gesture
let gestureStart = 0;
let gestureMoved = 0;
let lastTap = 0;
let dragging = false; // double-tap-and-hold drag
let pendX = 0;
let pendY = 0;
let pendSX = 0;
let pendSY = 0;
let frame = 0;

function flush(): void {
  frame = 0;
  if (pendX || pendY) {
    conn.send({ t: 'move', dx: pendX, dy: pendY });
    pendX = pendY = 0;
  }
  if (pendSX || pendSY) {
    conn.send({ t: 'scroll', dx: pendSX, dy: pendSY });
    pendSX = pendSY = 0;
  }
}
// Through the relay every message costs a round trip on the internet: send at most ~30 a second.
const queue = () => {
  if (frame) return;
  frame = conn.mode === 'remote' ? window.setTimeout(flush, 33) : conn.mode === 'bt' ? window.setTimeout(flush, 40) : requestAnimationFrame(flush);
};

function onDown(e: PointerEvent): void {
  const pad = e.currentTarget as HTMLElement;
  pad.setPointerCapture(e.pointerId);
  if (pts.size === 0) {
    maxPts = 0;
    gestureStart = e.timeStamp;
    gestureMoved = 0;
    // Second tap shortly after a tap → start drag (hold the left button).
    if (e.timeStamp - lastTap < DOUBLE_TAP_MS) {
      dragging = true;
      conn.send({ t: 'button', button: 'left', down: true });
      buzz(15);
    }
  }
  pts.set(e.pointerId, { x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, t: e.timeStamp, moved: 0 });
  maxPts = Math.max(maxPts, pts.size);
  pad.classList.add('touching');
}

function onMove(e: PointerEvent): void {
  const p = pts.get(e.pointerId);
  if (!p) return;
  const dx = e.clientX - p.x;
  const dy = e.clientY - p.y;
  p.x = e.clientX;
  p.y = e.clientY;
  p.moved = Math.max(p.moved, Math.hypot(e.clientX - p.sx, e.clientY - p.sy));
  gestureMoved = Math.max(gestureMoved, p.moved);

  if (pts.size === 1) {
    // Pointer acceleration: faster swipes travel further.
    const dt = Math.max(1, e.timeStamp - (p.t || e.timeStamp));
    p.t = e.timeStamp;
    const speed = Math.hypot(dx, dy) / dt; // px per ms
    const accel = 1 + Math.min(2.5, speed * 0.9);
    pendX += dx * settings.sens * accel;
    pendY += dy * settings.sens * accel;
    queue();
  } else if (pts.size === 2) {
    // Two fingers: average movement → scroll (each finger contributes half).
    pendSX += (dx / 2) * settings.scrollSens;
    pendSY += (dy / 2) * settings.scrollSens;
    queue();
  }
}

function onUp(e: PointerEvent): void {
  if (!pts.delete(e.pointerId)) return;
  if (pts.size > 0) return;
  (e.currentTarget as HTMLElement).classList.remove('touching');
  const short = e.timeStamp - gestureStart < TAP_MS * (maxPts > 1 ? 1.4 : 1);
  const still = gestureMoved < TAP_SLOP;
  if (dragging) {
    dragging = false;
    // Released without moving: the first tap's click + this down/up already make a double-click.
    conn.send({ t: 'button', button: 'left', down: false });
    lastTap = 0;
    return;
  }
  if (short && still) {
    const button: MouseButton = maxPts >= 3 ? 'middle' : maxPts === 2 ? 'right' : 'left';
    conn.send({ t: 'click', button });
    buzz();
    lastTap = button === 'left' ? e.timeStamp : 0;
  } else {
    lastTap = 0;
  }
}

/** Make an element work as a touchpad (the Touchpad tab, and the strip under the Screen view). */
export function attachPad(el: HTMLElement): void {
  el.addEventListener('pointerdown', onDown);
  el.addEventListener('pointermove', onMove);
  el.addEventListener('pointerup', onUp);
  el.addEventListener('pointercancel', onUp);
  el.addEventListener('contextmenu', (e) => e.preventDefault());
}

function holdButton(el: HTMLElement, button: MouseButton): void {
  // Physical-style button: press = down, release = up (so it can drag together with the pad).
  let down = false;
  el.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    el.setPointerCapture(e.pointerId);
    down = true;
    el.classList.add('pressed');
    buzz();
    conn.send({ t: 'button', button, down: true });
  });
  const up = () => {
    if (!down) return;
    down = false;
    el.classList.remove('pressed');
    conn.send({ t: 'button', button, down: false });
  };
  el.addEventListener('pointerup', up);
  el.addEventListener('pointercancel', up);
}

// ------------------------------------------------------------------ keyboard
// Mobile keyboards (Gboard, iOS) don't send reliable key events, so diff the input's text.
/** Turn a hidden textarea into a keyboard for the PC, opened and closed by `btn`. */
export function attachKeyboard(kbd: HTMLTextAreaElement, btn: HTMLElement): void {
  let prevText = '';
  kbd.addEventListener('input', (e) => {
    const cur = kbd.value;
    let i = 0;
    while (i < prevText.length && i < cur.length && prevText[i] === cur[i]) i++;
    const removed = prevText.length - i;
    const added = cur.slice(i);
    if (removed > 0) conn.send({ t: 'key', key: 'backspace', times: removed });
    if (added) conn.send({ t: 'type', text: added });
    prevText = cur;
    // Trim long buffers outside of IME composition so diffs stay cheap.
    if (cur.length > 200 && !(e as InputEvent).isComposing) kbd.value = prevText = '';
  });
  kbd.addEventListener('keydown', (e) => {
    // Enter → send Enter, keep buffer clean. Backspace on an empty buffer still reaches the PC.
    if (e.key === 'Enter') {
      e.preventDefault();
      conn.send({ t: 'key', key: 'enter' });
      kbd.value = prevText = '';
    } else if (e.key === 'Backspace' && kbd.value === '') {
      e.preventDefault();
      conn.send({ t: 'key', key: 'backspace' });
    }
  });
  kbd.addEventListener('blur', () => {
    kbd.value = prevText = '';
    btn.classList.remove('pressed');
  });
  btn.addEventListener('click', () => {
    if (document.activeElement === kbd) kbd.blur();
    else {
      kbd.focus();
      btn.classList.add('pressed');
    }
  });
}

/** Label the OS key for the connected computer. */
export function setPadPlatform(p: string): void {
  $('key-os').textContent = p === 'darwin' ? '⌘' : p === 'win32' ? 'Win' : 'Super';
}

export function initPad(c: Conn): void {
  conn = c;
  attachPad($('pad'));

  holdButton($('btn-left'), 'left');
  holdButton($('btn-right'), 'right');

  attachKeyboard($<HTMLTextAreaElement>('kbd'), $('kbd-btn'));

  document.querySelectorAll<HTMLButtonElement>('[data-key]').forEach((b) => {
    // Keep the soft keyboard open when tapping special keys.
    b.addEventListener('pointerdown', (e) => e.preventDefault());
    b.addEventListener('click', () => {
      buzz();
      conn.send({ t: 'key', key: b.dataset.key! });
    });
  });
}
