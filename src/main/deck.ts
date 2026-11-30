import crypto from 'node:crypto';
import type { DeckAction, DeckButton } from '../shared/protocol';

const id = () => crypto.randomBytes(6).toString('hex');
const b = (label: string, icon: string, color: string, action: DeckAction): DeckButton => ({
  id: id(),
  label,
  icon,
  color,
  action,
});

/** Starter buttons. Hotkeys use "mod" so they work on both macOS and Windows. */
export function defaultDeck(platform: NodeJS.Platform): DeckButton[] {
  const mac = platform === 'darwin';
  const win = platform === 'win32';
  return [
    b('Copy', '📋', '#3b82f6', { kind: 'hotkey', keys: 'mod+c' }),
    b('Paste', '📥', '#3b82f6', { kind: 'hotkey', keys: 'mod+v' }),
    b('Undo', '↩️', '#3b82f6', { kind: 'hotkey', keys: 'mod+z' }),
    b('Screenshot', '📸', '#a855f7', {
      kind: 'hotkey',
      keys: mac ? 'cmd+shift+4' : win ? 'win+shift+s' : 'printscreen',
    }),
    // Windows ignores a simulated Win+L, so call the lock API directly there.
    win
      ? b('Lock', '🔒', '#ef4444', { kind: 'open', target: 'rundll32.exe user32.dll,LockWorkStation' })
      : b('Lock', '🔒', '#ef4444', { kind: 'hotkey', keys: mac ? 'ctrl+cmd+q' : 'ctrl+alt+l' }),
    b(mac ? 'Mission Ctrl' : 'Task View', '🪟', '#a855f7', {
      kind: 'hotkey',
      keys: mac ? 'ctrl+up' : win ? 'win+tab' : 'super',
    }),
    b('Switch app', '🔀', '#a855f7', { kind: 'hotkey', keys: mac ? 'cmd+tab' : 'alt+tab' }),
    b('Close window', '✖️', '#ef4444', { kind: 'hotkey', keys: mac ? 'cmd+w' : 'alt+f4' }),
    b(mac ? 'Force Quit' : 'Task Manager', '📊', '#f59e0b', {
      kind: 'hotkey',
      keys: mac ? 'cmd+alt+escape' : 'ctrl+shift+escape',
    }),
    b('Calculator', '🧮', '#10b981', {
      kind: 'open',
      target: mac ? 'Calculator' : win ? 'calc' : 'gnome-calculator',
    }),
    b('Browser', '🌐', '#10b981', { kind: 'url', url: 'https://www.google.com' }),
    b('YouTube', '▶️', '#ef4444', { kind: 'url', url: 'https://www.youtube.com' }),
  ];
}

/** Validate deck data coming from the phone before saving it. */
export function sanitizeDeck(input: unknown): DeckButton[] | null {
  if (!Array.isArray(input) || input.length > 120) return null;
  const out: DeckButton[] = [];
  for (const raw of input) {
    if (!raw || typeof raw !== 'object') return null;
    const r = raw as Record<string, unknown>;
    const a = r.action as Record<string, unknown> | undefined;
    if (!a || typeof a.kind !== 'string') return null;
    const str = (v: unknown, max = 2000) => (typeof v === 'string' ? v.slice(0, max) : '');
    let action: DeckAction;
    switch (a.kind) {
      case 'hotkey':
        action = { kind: 'hotkey', keys: str(a.keys, 100) };
        break;
      case 'text':
        action = { kind: 'text', text: str(a.text) };
        break;
      case 'url':
        action = { kind: 'url', url: str(a.url) };
        break;
      case 'open':
        action = { kind: 'open', target: str(a.target, 1000) };
        break;
      case 'media': {
        const m = str(a.action, 20);
        if (!['play', 'next', 'prev', 'mute', 'vol_up', 'vol_down'].includes(m)) return null;
        action = { kind: 'media', action: m as DeckAction extends { action: infer M } ? M : never };
        break;
      }
      case 'macro':
        action = { kind: 'macro', steps: str(a.steps, 4000) };
        break;
      case 'ha':
        action = { kind: 'ha', service: str(a.service, 100), entity: str(a.entity, 200) };
        if (!/^\w+\.\w+$/.test(action.service)) return null;
        break;
      default:
        return null;
    }
    out.push({
      id: str(r.id, 40) || id(),
      label: str(r.label, 40),
      icon: str(r.icon, 16),
      color: /^#[0-9a-f]{6}$/i.test(str(r.color, 7)) ? str(r.color, 7) : undefined,
      action,
    });
  }
  return out;
}
