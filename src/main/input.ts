// Mouse, keyboard and media keys via robotjs (native, prebuilt for Windows/macOS/Linux).
import robot from '@jitsi/robotjs';
import type { MediaAction, MouseButton } from '../shared/protocol';

robot.setMouseDelay(0);
robot.setKeyboardDelay(0);

const platform = process.platform;
const isMac = platform === 'darwin';

const ALIASES: Record<string, string> = {
  mod: isMac ? 'command' : 'control',
  cmd: 'command',
  win: 'command',
  super: 'command',
  meta: 'command',
  ctrl: 'control',
  option: 'alt',
  opt: 'alt',
  esc: 'escape',
  del: 'delete',
  return: 'enter',
  pgup: 'pageup',
  pgdn: 'pagedown',
  ins: 'insert',
  space: 'space',
  plus: '+',
};
const MODIFIERS = new Set(['alt', 'command', 'control', 'shift']);
const BUTTONS = new Set<MouseButton>(['left', 'right', 'middle']);

const MEDIA: Record<MediaAction, string> = {
  play: 'audio_play',
  next: 'audio_next',
  prev: 'audio_prev',
  mute: 'audio_mute',
  vol_up: 'audio_vol_up',
  vol_down: 'audio_vol_down',
};

/** Press a combo such as "mod+shift+s", "alt+f4", "enter" or "win". */
export function pressCombo(combo: string, times = 1): void {
  const parts = combo
    .toLowerCase()
    .split(/\s*\+\s*(?=.)/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => ALIASES[p] ?? p);
  const key = parts.pop();
  if (!key) throw new Error('Empty shortcut');
  const mods = parts.filter((p) => MODIFIERS.has(p));
  if (mods.length !== parts.length) throw new Error(`Unknown modifier in "${combo}"`);
  const n = Math.min(Math.max(1, Math.floor(times)), 200);
  for (let i = 0; i < n; i++) {
    try {
      robot.keyTap(key, mods);
    } catch {
      throw new Error(`Unknown key "${key}"`);
    }
  }
}

export function typeText(text: string): void {
  // Normalise line breaks; robotjs types "\n" as Enter.
  const clean = text.replace(/\r\n?/g, '\n').slice(0, 20000);
  if (clean) robot.typeString(clean);
}

export function media(action: MediaAction): void {
  const key = MEDIA[action];
  if (!key) throw new Error('Unknown media action');
  robot.keyTap(key);
}

// Sub-pixel remainders so slow finger movements still move the cursor.
let restX = 0;
let restY = 0;
export function moveBy(dx: number, dy: number): void {
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return;
  restX += dx;
  restY += dy;
  const mx = Math.trunc(restX);
  const my = Math.trunc(restY);
  if (mx === 0 && my === 0) return;
  restX -= mx;
  restY -= my;
  const p = robot.getMousePos();
  robot.moveMouse(p.x + mx, p.y + my);
}

export function click(button: MouseButton, double = false): void {
  if (!BUTTONS.has(button)) return;
  robot.mouseClick(button, double);
}

/** Put the pointer at an absolute screen position (in robotjs units) and optionally click. */
export function pointerAt(x: number, y: number, act: 'move' | 'down' | 'up' | 'click' | 'right' | 'double'): void {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return;
  robot.moveMouse(Math.round(x), Math.round(y));
  if (act === 'down' || act === 'up') robot.mouseToggle(act, 'left');
  else if (act === 'click') robot.mouseClick('left', false);
  else if (act === 'double') robot.mouseClick('left', true);
  else if (act === 'right') robot.mouseClick('right', false);
}

export function toggleButton(button: MouseButton, down: boolean): void {
  if (!BUTTONS.has(button)) return;
  robot.mouseToggle(down ? 'down' : 'up', button);
}

// Scrolling: input is finger movement in CSS pixels ("natural" scrolling — content follows the
// finger). Each OS expects different units and signs, so convert here.
let scrollRestX = 0;
let scrollRestY = 0;
export function scroll(dx: number, dy: number): void {
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return;
  if (platform === 'win32') {
    // WHEEL_DELTA = 120 per notch; positive = up / right.
    scrollRestX += -dx * 3;
    scrollRestY += dy * 3;
  } else if (platform === 'darwin') {
    // Pixel units; positive y = up, positive x = left.
    scrollRestX += dx;
    scrollRestY += dy;
  } else {
    // X11 notches; positive = up / left.
    scrollRestX += dx / 30;
    scrollRestY += dy / 30;
  }
  const sx = Math.trunc(scrollRestX);
  const sy = Math.trunc(scrollRestY);
  if (sx === 0 && sy === 0) return;
  scrollRestX -= sx;
  scrollRestY -= sy;
  robot.scrollMouse(sx, sy);
}
