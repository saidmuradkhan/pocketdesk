// Latest data from the PC, shared by the Panel, Deck and Stats views.
import type {
  AiPrompt,
  AiSession,
  Audio,
  HaState,
  HookValue,
  NowPlaying,
  PanelPage,
  Proc,
  Stats,
} from '../../src/shared/protocol';

export type Topic = 'stats' | 'audio' | 'np' | 'ai' | 'hooks' | 'ha' | 'procs' | 'panel';

export const store = {
  stats: null as Stats | null,
  cpuHist: [] as number[],
  netHist: [] as number[],
  audio: null as Audio | null,
  np: null as NowPlaying | null,
  npAt: 0, // when `np` arrived, to advance the position locally
  ai: { sessions: [] as AiSession[], prompts: [] as AiPrompt[] },
  hooks: [] as HookValue[],
  ha: {} as Record<string, HaState>,
  haReady: false,
  procs: [] as Proc[],
  panel: [] as PanelPage[],
};

const HISTORY = 40;
const listeners = new Map<Topic, Set<() => void>>();

export function on(topic: Topic, fn: () => void): void {
  if (!listeners.has(topic)) listeners.set(topic, new Set());
  listeners.get(topic)!.add(fn);
}

export function emit(topic: Topic): void {
  for (const fn of listeners.get(topic) ?? []) fn();
}

export function pushStats(s: Stats): void {
  store.stats = s;
  store.cpuHist.push(s.cpu);
  store.netHist.push(s.net.rx + s.net.tx);
  if (store.cpuHist.length > HISTORY) store.cpuHist.shift();
  if (store.netHist.length > HISTORY) store.netHist.shift();
  emit('stats');
}

/** Current playback position, estimated between updates from the PC. */
export function npPosition(): number | null {
  const np = store.np;
  if (!np || np.position == null) return null;
  const p = np.playing ? np.position + (Date.now() - store.npAt) / 1000 : np.position;
  return np.duration ? Math.min(np.duration, p) : p;
}

export function sparkline(values: number[], max = 100): string {
  if (values.length < 2) return '';
  const w = 100;
  const h = 28;
  const top = Math.max(max, ...values, 1);
  const step = w / (HISTORY - 1);
  const off = HISTORY - values.length;
  const pts = values.map((v, i) => `${((i + off) * step).toFixed(1)},${(h - (v / top) * h).toFixed(1)}`);
  return `<svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" class="spark" aria-hidden="true">
    <polyline points="${pts.join(' ')}" fill="none" stroke="currentColor" stroke-width="1.6" vector-effect="non-scaling-stroke"/>
  </svg>`;
}

export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export function fmtTime(s: number | null): string {
  if (s == null || !isFinite(s)) return '';
  s = Math.max(0, Math.round(s));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}
