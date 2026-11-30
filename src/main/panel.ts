// Desk panel pages: defaults and validation of layouts sent by the phone.
// Default pages fill exactly one screen: 8 cells (4×2 landscape, 2×4 portrait).
import crypto from 'node:crypto';
import type { PanelPage, Widget, WidgetSize, WidgetType } from '../shared/protocol';

const TYPES: WidgetType[] = [
  'clock', 'weather', 'cpu', 'ram', 'gpu', 'net', 'disk', 'battery', 'nowplaying', 'volume',
  'ai', 'pomodoro', 'timer', 'hook', 'ha', 'buttons', 'procs', 'links',
];
const SIZES: WidgetSize[] = ['s', 'w', 'm', 'l'];
const id = () => crypto.randomBytes(5).toString('hex');
const w = (type: WidgetType, size: WidgetSize, opts?: Record<string, string>): Widget => ({ id: id(), type, size, opts });

export function defaultPanel(): PanelPage[] {
  return [
    {
      id: id(),
      name: 'Home',
      widgets: [w('clock', 'm'), w('nowplaying', 'w'), w('cpu', 's'), w('ram', 's')],
    },
    {
      id: id(),
      name: 'System',
      widgets: [w('cpu', 'w'), w('ram', 's'), w('gpu', 's'), w('net', 'w'), w('disk', 's'), w('battery', 's')],
    },
    {
      id: id(),
      name: 'Focus',
      widgets: [w('pomodoro', 'm'), w('ai', 'm')],
    },
  ];
}

export function sanitizePanel(input: unknown): PanelPage[] | null {
  if (!Array.isArray(input) || input.length > 12) return null;
  const s = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '');
  const pages: PanelPage[] = [];
  for (const raw of input) {
    if (!raw || typeof raw !== 'object') return null;
    const p = raw as Record<string, unknown>;
    if (!Array.isArray(p.widgets) || p.widgets.length > 24) return null;
    const widgets: Widget[] = [];
    for (const rw of p.widgets) {
      const x = rw as Record<string, unknown>;
      if (!x || !TYPES.includes(x.type as WidgetType)) continue;
      const opts: Record<string, string> = {};
      if (x.opts && typeof x.opts === 'object') {
        for (const [k, v] of Object.entries(x.opts as Record<string, unknown>).slice(0, 12)) {
          if (/^\w{1,20}$/.test(k)) opts[k] = s(v, k === 'links' ? 4000 : 300);
        }
      }
      widgets.push({
        id: s(x.id, 20) || id(),
        type: x.type as WidgetType,
        size: SIZES.includes(x.size as WidgetSize) ? (x.size as WidgetSize) : 's',
        opts: Object.keys(opts).length ? opts : undefined,
      });
    }
    pages.push({ id: s(p.id, 20) || id(), name: s(p.name, 30) || 'Page', widgets });
  }
  return pages;
}

/** Home Assistant entities shown on the panel, so the PC only polls what's on screen. */
export function haEntities(pages: PanelPage[]): string[] {
  const set = new Set<string>();
  for (const p of pages) for (const x of p.widgets) if (x.type === 'ha' && x.opts?.entity) set.add(x.opts.entity);
  return [...set];
}
