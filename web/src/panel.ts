// Desk panel: swipeable pages of widgets for a phone that sits on the desk.
import type { PanelPage, Widget, WidgetSize, WidgetType } from '../../src/shared/protocol';
import type { Conn } from './conn';
import { bindSlider, draggingVolume, killProc, refreshProcs, reopenPrompts, toggleMute } from './controls';
import { deckButtons, onDeckChange } from './deck';
import { uptime } from './stats';
import { esc, fmtTime, npPosition, on, sparkline, store, type Topic } from './store';
import { $, buzz, fmtBytes, toast } from './ui';

let conn: Conn;
let editing = false;
let current = 0;
let visible = false;

const rid = () => Math.random().toString(36).slice(2, 10);

// ---------------------------------------------------------------- catalog
interface OptField {
  key: string;
  label: string;
  placeholder?: string;
  number?: boolean;
  multiline?: boolean;
}
interface Spec {
  name: string;
  icon: string;
  size: WidgetSize;
  topics: Topic[];
  opts?: OptField[];
  /** Needs options before it shows anything useful. */
  needsOpts?: boolean;
}

const CATALOG: Record<WidgetType, Spec> = {
  clock: { name: 'Clock', icon: '🕒', size: 'm', topics: [] },
  weather: {
    name: 'Weather',
    icon: '⛅',
    size: 'w',
    topics: [],
    needsOpts: true,
    opts: [{ key: 'city', label: 'City', placeholder: 'Baku' }],
  },
  cpu: { name: 'CPU', icon: '🧠', size: 's', topics: ['stats'] },
  ram: { name: 'Memory', icon: '💾', size: 's', topics: ['stats'] },
  gpu: { name: 'GPU', icon: '🎮', size: 's', topics: ['stats'] },
  net: { name: 'Network', icon: '🌐', size: 'w', topics: ['stats'] },
  disk: { name: 'Disk', icon: '💽', size: 's', topics: ['stats'] },
  battery: { name: 'Battery & uptime', icon: '🔋', size: 's', topics: ['stats'] },
  nowplaying: { name: 'Now playing', icon: '🎵', size: 'm', topics: ['np'] },
  volume: { name: 'Volume & mic', icon: '🔊', size: 'w', topics: ['audio'] },
  ai: { name: 'AI sessions', icon: '🤖', size: 'm', topics: ['ai'] },
  pomodoro: {
    name: 'Pomodoro',
    icon: '🍅',
    size: 'm',
    topics: [],
    opts: [
      { key: 'focus', label: 'Focus minutes', placeholder: '25', number: true },
      { key: 'break', label: 'Break minutes', placeholder: '5', number: true },
    ],
  },
  timer: {
    name: 'Timer',
    icon: '⏱️',
    size: 's',
    topics: [],
    opts: [
      { key: 'minutes', label: 'Minutes', placeholder: '10', number: true },
      { key: 'label', label: 'Label', placeholder: 'Tea' },
    ],
  },
  hook: {
    name: 'Webhook value',
    icon: '🪝',
    size: 's',
    topics: ['hooks'],
    needsOpts: true,
    opts: [{ key: 'id', label: 'Value id (the "id" your script sends)', placeholder: 'build' }],
  },
  ha: {
    name: 'Home Assistant',
    icon: '🏠',
    size: 's',
    topics: ['ha'],
    needsOpts: true,
    opts: [
      { key: 'entity', label: 'Entity', placeholder: 'sensor.living_room_temperature' },
      { key: 'service', label: 'On tap, call service (optional)', placeholder: 'light.toggle' },
    ],
  },
  buttons: {
    name: 'Deck buttons',
    icon: '🎛️',
    size: 'w',
    topics: [],
    opts: [{ key: 'n', label: 'How many buttons', placeholder: '4', number: true }],
  },
  procs: { name: 'Top processes', icon: '📋', size: 'm', topics: ['procs'] },
  links: {
    name: 'Links',
    icon: '🔗',
    size: 'm',
    topics: [],
    needsOpts: true,
    opts: [
      {
        key: 'links',
        label: 'One link per line: "Name | address". Tapping one opens it on the PC.',
        placeholder:
          'Lofi radio | https://www.youtube.com/watch?v=jfKfPfyJRdk\nNews | bbc.com/news\nWeather Baku | google.com/search?q=weather+baku',
        multiline: true,
      },
    ],
  },
};

// ---------------------------------------------------------------- links
interface Link {
  name: string;
  url: string;
  icon: string;
  color: string;
}
const SITES: [RegExp, string, string][] = [
  [/music\.youtube|music\.apple\.com|soundcloud\.com/, '🎵', '#f97316'],
  [/youtube\.com|youtu\.be/, '▶️', '#ef4444'],
  [/spotify\.com|^spotify:/, '🎵', '#22c55e'],
  [/maps\.google|google\.[a-z.]+\/maps/, '🗺️', '#10b981'],
  [/docs\.google|drive\.google|notion\.so/, '📄', '#eab308'],
  [/google\.[a-z.]+/, '🔎', '#3b82f6'],
  [/github\.com/, '🐙', '#a855f7'],
  [/netflix\.com|primevideo|disneyplus/, '🎬', '#ef4444'],
  [/twitch\.tv/, '🎮', '#8b5cf6'],
  [/mail\.|gmail|outlook/, '✉️', '#0ea5e9'],
  [/chatgpt\.com|chat\.openai|claude\.ai|gemini\.google/, '🤖', '#d97706'],
];

/** "Name | address" per line; a bare address gets its host name as the label. */
function parseLinks(text: string): Link[] {
  const out: Link[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const bar = line.lastIndexOf('|');
    const url = (bar >= 0 ? line.slice(bar + 1) : line).trim();
    if (!url) continue;
    let name = bar >= 0 ? line.slice(0, bar).trim() : '';
    if (!name) {
      try {
        name = new URL(/^[a-z][a-z0-9+.-]*:/i.test(url) ? url : `https://${url}`).hostname.replace(/^www\./, '');
      } catch {
        name = url;
      }
    }
    const site = SITES.find(([re]) => re.test(url.toLowerCase()));
    out.push({ name, url, icon: site?.[1] ?? '🔗', color: site?.[2] ?? '#6d5dfc' });
  }
  return out.slice(0, 24);
}

const TEMPLATES: { name: string; widgets: [WidgetType, WidgetSize][] }[] = [
  { name: 'Blank', widgets: [] },
  // Each template fills one screen: 8 cells (4×2 in landscape, 2×4 in portrait).
  { name: 'Home', widgets: [['clock', 'm'], ['nowplaying', 'w'], ['cpu', 's'], ['ram', 's']] },
  { name: 'System', widgets: [['cpu', 'w'], ['ram', 's'], ['gpu', 's'], ['net', 'w'], ['disk', 's'], ['battery', 's']] },
  { name: 'Focus', widgets: [['pomodoro', 'm'], ['clock', 'w'], ['nowplaying', 'w']] },
  { name: 'AI coding', widgets: [['ai', 'm'], ['cpu', 's'], ['ram', 's'], ['clock', 'w']] },
  { name: 'Music', widgets: [['nowplaying', 'm'], ['volume', 'w'], ['clock', 'w']] },
  { name: 'Control', widgets: [['buttons', 'm'], ['volume', 'w'], ['procs', 'w']] },
  { name: 'Links', widgets: [['links', 'm'], ['nowplaying', 'w'], ['volume', 'w']] },
];

// ---------------------------------------------------------------- timers & pomodoro (kept on the phone)
interface TimerState {
  endsAt: number | null; // running until
  left: number; // ms left when paused
  mode: 'focus' | 'break';
  rounds: number;
}
const timers: Record<string, TimerState> = (() => {
  try {
    return JSON.parse(localStorage.getItem('pocketdesk.timers') ?? '{}');
  } catch {
    return {};
  }
})();
const saveTimers = () => {
  try {
    localStorage.setItem('pocketdesk.timers', JSON.stringify(timers));
  } catch {
    /* ignore */
  }
};
const optNum = (w: Widget, k: string, def: number) => {
  const v = parseFloat(w.opts?.[k] ?? '');
  return v > 0 ? v : def;
};
function durationOf(w: Widget, mode: 'focus' | 'break'): number {
  if (w.type === 'timer') return optNum(w, 'minutes', 10) * 60_000;
  return (mode === 'focus' ? optNum(w, 'focus', 25) : optNum(w, 'break', 5)) * 60_000;
}
function timerOf(w: Widget): TimerState {
  return (timers[w.id] ??= { endsAt: null, left: durationOf(w, 'focus'), mode: 'focus', rounds: 0 });
}
const remaining = (t: TimerState) => (t.endsAt ? Math.max(0, t.endsAt - Date.now()) : t.left);

function beep(): void {
  try {
    const ctx = new AudioContext();
    for (let i = 0; i < 3; i++) {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.frequency.value = 880;
      g.gain.setValueAtTime(0.2, ctx.currentTime + i * 0.35);
      g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + i * 0.35 + 0.25);
      o.connect(g).connect(ctx.destination);
      o.start(ctx.currentTime + i * 0.35);
      o.stop(ctx.currentTime + i * 0.35 + 0.3);
    }
    setTimeout(() => void ctx.close(), 1500);
  } catch {
    /* no audio */
  }
  if ('vibrate' in navigator) navigator.vibrate([200, 100, 200, 100, 200]);
}

/** Called every second: finish timers that ran out (even on hidden pages). */
function checkTimers(): void {
  for (const page of store.panel) {
    for (const w of page.widgets) {
      if (w.type !== 'timer' && w.type !== 'pomodoro') continue;
      const t = timers[w.id];
      if (!t?.endsAt || t.endsAt > Date.now()) continue;
      beep();
      if (w.type === 'timer') {
        toast(`⏱️ ${w.opts?.label || 'Timer'} is done`);
        timers[w.id] = { endsAt: null, left: durationOf(w, 'focus'), mode: 'focus', rounds: 0 };
      } else {
        const next = t.mode === 'focus' ? 'break' : 'focus';
        toast(next === 'break' ? '🍅 Focus done — take a break' : '🍅 Break over — back to focus');
        timers[w.id] = {
          endsAt: Date.now() + durationOf(w, next),
          left: durationOf(w, next),
          mode: next,
          rounds: t.rounds + (t.mode === 'focus' ? 1 : 0),
        };
      }
      saveTimers();
    }
  }
}

// ---------------------------------------------------------------- weather (Open-Meteo, no key needed)
interface Weather {
  temp: number;
  code: number;
  wind: number;
  max: number;
  min: number;
  at: number;
}
const weather = new Map<string, Weather | 'loading' | 'error'>();
const WEATHER_TTL = 15 * 60_000;

function weatherIcon(code: number): string {
  if (code === 0) return '☀️';
  if (code <= 2) return '🌤️';
  if (code === 3) return '☁️';
  if (code <= 48) return '🌫️';
  if (code <= 57) return '🌦️';
  if (code <= 67) return '🌧️';
  if (code <= 77) return '🌨️';
  if (code <= 82) return '🌧️';
  if (code <= 86) return '🌨️';
  return '⛈️';
}

function ensureWeather(w: Widget): void {
  const lat = w.opts?.lat;
  const lon = w.opts?.lon;
  if (!lat || !lon) return;
  const key = `${lat},${lon}`;
  const cur = weather.get(key);
  if (cur === 'loading' || (cur && cur !== 'error' && Date.now() - cur.at < WEATHER_TTL)) return;
  weather.set(key, 'loading');
  const url =
    `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}` +
    '&current=temperature_2m,weather_code,wind_speed_10m&daily=temperature_2m_max,temperature_2m_min&timezone=auto&forecast_days=1';
  fetch(url)
    .then((r) => r.json())
    .then((j) => {
      weather.set(key, {
        temp: j.current.temperature_2m,
        code: j.current.weather_code,
        wind: j.current.wind_speed_10m,
        max: j.daily.temperature_2m_max[0],
        min: j.daily.temperature_2m_min[0],
        at: Date.now(),
      });
    })
    .catch(() => weather.set(key, 'error'))
    .finally(() => refresh(['weather' as Topic]));
}

async function geocode(city: string): Promise<{ lat: string; lon: string; name: string } | null> {
  const r = await fetch(`https://geocoding-api.open-meteo.com/v1/search?count=1&name=${encodeURIComponent(city)}`);
  const j = await r.json();
  const g = j.results?.[0];
  return g ? { lat: g.latitude.toFixed(3), lon: g.longitude.toFixed(3), name: g.name } : null;
}

// ---------------------------------------------------------------- widget rendering
const pct = (v: number) => `<span class="bar"><i style="width:${Math.min(100, Math.max(0, v)).toFixed(0)}%"></i></span>`;
const level = (v: number | null) => (v == null ? '' : v >= 85 ? 'hot' : v >= 60 ? 'warm' : '');
const empty = (text: string) => `<div class="w-empty muted">${esc(text)}</div>`;

function body(w: Widget): string {
  const s = store.stats;
  switch (w.type) {
    case 'clock': {
      const d = new Date();
      const hm = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      return `<div class="w-clock"><span class="big">${hm}</span>
        <span class="w-sub">${d.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' })}</span></div>`;
    }
    case 'weather': {
      if (!w.opts?.lat) return empty('Tap ⚙ in edit mode to choose a city');
      ensureWeather(w);
      const x = weather.get(`${w.opts.lat},${w.opts.lon}`);
      if (!x || x === 'loading') return empty('Loading weather…');
      if (x === 'error') return empty('Weather unavailable');
      return `<div class="w-row"><span class="w-emoji">${weatherIcon(x.code)}</span>
        <div><span class="big">${Math.round(x.temp)}°</span>
        <span class="w-sub">${esc(w.opts.name || w.opts.city || '')} · ${Math.round(x.min)}° / ${Math.round(x.max)}° · 💨 ${Math.round(x.wind)} km/h</span></div></div>`;
    }
    case 'cpu':
      if (!s) return empty('Waiting for the PC…');
      return `<span class="w-label">CPU</span><span class="big ${level(s.cpu)}">${Math.round(s.cpu)}%</span>
        <span class="w-sub">${esc(s.cpuModel)}${s.temp != null ? ` · ${Math.round(s.temp)}°C` : ''}</span>${sparkline(store.cpuHist)}`;
    case 'ram': {
      if (!s) return empty('Waiting for the PC…');
      const p = (s.mem.used / s.mem.total) * 100;
      return `<span class="w-label">Memory</span><span class="big ${level(p)}">${Math.round(p)}%</span>
        <span class="w-sub">${fmtBytes(s.mem.used)} of ${fmtBytes(s.mem.total)}</span>${pct(p)}`;
    }
    case 'gpu':
      if (!s) return empty('Waiting for the PC…');
      if (!s.gpu) return empty('No GPU data');
      return `<span class="w-label">GPU</span><span class="big ${level(s.gpu.load)}">${s.gpu.load == null ? '—' : Math.round(s.gpu.load) + '%'}</span>
        <span class="w-sub">${esc(s.gpu.name)}</span>${s.gpu.load == null ? '' : pct(s.gpu.load)}`;
    case 'net':
      if (!s) return empty('Waiting for the PC…');
      return `<span class="w-label">Network</span><span class="big">↓ ${fmtBytes(s.net.rx)}/s</span>
        <span class="w-sub">↑ ${fmtBytes(s.net.tx)}/s</span>${sparkline(store.netHist, 1)}`;
    case 'disk': {
      if (!s?.disk) return empty(s ? 'No disk data' : 'Waiting for the PC…');
      const p = (s.disk.used / s.disk.total) * 100;
      return `<span class="w-label">Disk</span><span class="big ${level(p)}">${Math.round(p)}%</span>
        <span class="w-sub">${fmtBytes(s.disk.total - s.disk.used)} free</span>${pct(p)}`;
    }
    case 'battery':
      if (!s) return empty('Waiting for the PC…');
      return s.battery
        ? `<span class="w-label">Battery</span><span class="big">${Math.round(s.battery.percent)}%</span>
           <span class="w-sub">${s.battery.charging ? 'Charging' : 'On battery'} · up ${uptime(s.uptime)}</span>${pct(s.battery.percent)}`
        : `<span class="w-label">Uptime</span><span class="big">${uptime(s.uptime)}</span><span class="w-sub">No battery</span>`;
    case 'nowplaying': {
      const np = store.np;
      const controls = `<div class="w-controls">
        <button data-act="media" data-v="prev" aria-label="Previous">⏮</button>
        <button data-act="media" data-v="play" aria-label="Play / pause">${np?.playing ? '⏸' : '▶️'}</button>
        <button data-act="media" data-v="next" aria-label="Next">⏭</button></div>`;
      if (!np) return `<span class="w-label">Now playing</span>${empty('Nothing playing')}${controls}`;
      const pos = npPosition();
      const prog = np.duration && pos != null ? (pos / np.duration) * 100 : null;
      return `<span class="w-label">${esc(np.app || 'Now playing')}</span>
        <span class="w-title">${esc(np.title)}</span>
        <span class="w-sub">${esc([np.artist, np.album].filter(Boolean).join(' · '))}</span>
        ${prog == null ? '' : `${pct(prog)}<span class="w-sub small" data-np-time>${fmtTime(pos)} / ${fmtTime(np.duration)}</span>`}
        ${controls}`;
    }
    case 'volume': {
      const a = store.audio;
      if (!a || a.vol == null) return empty('Volume isn’t available on this PC');
      return `<span class="w-label">Volume</span>
        <div class="w-vol"><button data-act="mute" data-v="vol" aria-label="Mute speakers">${a.muted ? '🔇' : '🔊'}</button>
        <input type="range" min="0" max="100" value="${Math.round(a.vol * 100)}" data-slider="vol" aria-label="Volume" />
        <span class="w-sub">${a.muted ? 'muted' : Math.round(a.vol * 100) + '%'}</span></div>
        ${
          a.mic == null
            ? ''
            : `<button class="w-mic ${a.micMuted ? 'off' : ''}" data-act="mute" data-v="mic">${a.micMuted ? '🚫 Mic muted' : '🎙️ Mic on'}</button>`
        }`;
    }
    case 'ai': {
      const { sessions, prompts } = store.ai;
      const ask = prompts.length
        ? `<button class="w-ask" data-act="ai-open">⚠️ ${prompts.length} waiting for your answer</button>`
        : '';
      if (!sessions.length) {
        return `<span class="w-label">AI sessions</span>${ask}${empty('No AI session yet. Connect Claude Code, Codex or Gemini in the PocketDesk window on the PC.')}`;
      }
      const label = { working: 'working', waiting: 'needs you', idle: 'idle' };
      return `<span class="w-label">AI sessions</span>${ask}<ul class="w-list">${sessions
        .slice(0, 5)
        .map(
          (x) => `<li><span class="st ${x.state}"></span><b>${esc(x.project)}</b>
            <span class="muted small">${label[x.state]}</span><span class="w-sub">${esc(x.detail)}</span></li>`,
        )
        .join('')}</ul>`;
    }
    case 'pomodoro':
    case 'timer': {
      const t = timerOf(w);
      const running = !!t.endsAt;
      const title =
        w.type === 'timer' ? esc(w.opts?.label || 'Timer') : t.mode === 'focus' ? `🍅 Focus · round ${t.rounds + 1}` : '☕ Break';
      return `<span class="w-label">${title}</span><span class="big mono" data-time>${fmtTime(remaining(t) / 1000)}</span>
        <div class="w-controls">
          <button data-act="t-go">${running ? '⏸' : '▶️'}</button>
          <button data-act="t-reset" aria-label="Reset">↺</button>
          ${w.type === 'pomodoro' ? '<button data-act="t-skip" aria-label="Skip">⏭</button>' : ''}
        </div>`;
    }
    case 'hook': {
      const v = store.hooks.find((h) => h.id === w.opts?.id);
      if (!w.opts?.id) return empty('Tap ⚙ in edit mode to choose a value');
      if (!v) return `<span class="w-label">${esc(w.opts.id)}</span>${empty('No value received yet')}`;
      const ago = Math.round((Date.now() - v.at) / 60000);
      return `<span class="w-label">${esc(v.title)}</span><span class="big">${esc(v.value)}<small>${esc(v.unit)}</small></span>
        <span class="w-sub">${ago < 1 ? 'just now' : `${ago} min ago`}</span>`;
    }
    case 'ha': {
      if (!store.haReady) return empty('Set up Home Assistant in the PocketDesk window on the PC');
      const id = w.opts?.entity;
      if (!id) return empty('Tap ⚙ in edit mode to choose an entity');
      const st = store.ha[id];
      const on = st && ['on', 'open', 'playing', 'home', 'unlocked'].includes(st.state);
      return `<button class="w-ha ${on ? 'on' : ''}" data-act="ha" ${w.opts?.service ? '' : 'disabled'}>
        <span class="w-label">${esc(st?.name ?? id)}</span>
        <span class="big">${esc(st ? st.state : '…')}<small>${esc(st?.unit ?? '')}</small></span></button>`;
    }
    case 'buttons': {
      const n = optNum(w, 'n', 4);
      const list = deckButtons().slice(0, n);
      if (!list.length) return empty('No deck buttons');
      return `<div class="w-buttons">${list
        .map(
          (b) => `<button data-act="run" data-v="${esc(b.id)}" style="--c:${esc(b.color ?? '#6d5dfc')}">
            <span>${esc(b.icon)}</span><small>${esc(b.label)}</small></button>`,
        )
        .join('')}</div>`;
    }
    case 'links': {
      const links = parseLinks(w.opts?.links ?? '');
      if (!links.length) return empty('Tap ⚙ in edit mode to add links');
      return `<div class="w-links">${links
        .map(
          (l, i) => `<button data-act="link" data-v="${i}" style="--c:${l.color}" title="${esc(l.url)}">
            <span>${l.icon}</span><small>${esc(l.name)}</small></button>`,
        )
        .join('')}</div>`;
    }
    case 'procs': {
      if (!store.procs.length) return `<span class="w-label">Top processes</span>${empty('Loading…')}`;
      return `<span class="w-label">Top processes</span><ul class="w-list">${store.procs
        .slice(0, 6)
        .map(
          (p) => `<li class="w-proc"><b>${esc(p.name)}</b><span class="muted small">${p.cpu.toFixed(1)}% · ${fmtBytes(p.mem)}</span>
            <button class="icon" data-act="kill" data-v="${p.pid}" data-name="${esc(p.name)}" aria-label="Close">✕</button></li>`,
        )
        .join('')}</ul>`;
    }
  }
}

function widgetEl(w: Widget, pageIndex: number, i: number, count: number): HTMLElement {
  const el = document.createElement('div');
  el.className = `widget size-${w.size} w-${w.type}`;
  el.dataset.id = w.id;
  el.dataset.type = w.type;
  const b = document.createElement('div');
  b.className = 'w-body';
  b.innerHTML = body(w);
  el.append(b);
  if (editing) {
    const spec = CATALOG[w.type];
    const bar = document.createElement('div');
    bar.className = 'w-edit';
    bar.innerHTML = `<span class="w-edit-name">${spec.icon} ${esc(spec.name)}</span>
      <div class="row">
        <button data-edit="left" ${i === 0 ? 'disabled' : ''} aria-label="Move left">◀</button>
        <button data-edit="right" ${i === count - 1 ? 'disabled' : ''} aria-label="Move right">▶</button>
        <button data-edit="size" aria-label="Change size">⤢ ${w.size.toUpperCase()}</button>
        ${spec.opts ? '<button data-edit="opts" aria-label="Options">⚙</button>' : ''}
        <button data-edit="del" class="danger" aria-label="Remove">✕</button>
      </div>`;
    bar.dataset.page = String(pageIndex);
    el.append(bar);
  }
  const slider = b.querySelector<HTMLInputElement>('[data-slider]');
  if (slider) bindSlider(slider, slider.dataset.slider as 'vol' | 'mic');
  return el;
}

// ---------------------------------------------------------------- pages
function render(): void {
  const wrap = $('pages');
  const pages = store.panel;
  wrap.replaceChildren(
    ...pages.map((p, pi) => {
      const sec = document.createElement('section');
      sec.className = 'page';
      sec.dataset.index = String(pi);
      const grid = document.createElement('div');
      grid.className = 'grid';
      if (!p.widgets.length) {
        grid.innerHTML = `<div class="w-empty muted page-empty">${editing ? 'Tap “＋ Widget” to add one' : 'Empty page — tap the grid icon at the top to add widgets'}</div>`;
      }
      grid.append(...p.widgets.map((w, i) => widgetEl(w, pi, i, p.widgets.length)));
      sec.append(grid);
      return sec;
    }),
  );
  wrap.classList.toggle('editing', editing);
  $('panel-tools').hidden = !editing;
  $('panel-edit').classList.toggle('on', editing);
  layout();
  requestAnimationFrame(fitAll);
  current = Math.min(current, Math.max(0, pages.length - 1));
  wrap.scrollLeft = current * wrap.clientWidth;
  renderDots();
}

function renderDots(): void {
  const dots = $('page-dots');
  dots.replaceChildren(
    ...store.panel.map((p, i) => {
      const d = document.createElement('button');
      d.className = i === current ? 'on' : '';
      d.setAttribute('aria-label', p.name);
      d.title = p.name;
      d.onclick = () => goTo(i);
      return d;
    }),
  );
  dots.dataset.name = store.panel[current]?.name ?? '';
}

function goTo(i: number): void {
  const wrap = $('pages');
  wrap.scrollTo({ left: i * wrap.clientWidth, behavior: 'smooth' });
}

/** Fit 2×4 cells (portrait) or 4×2 (landscape) on each page. */
function layout(): void {
  const wrap = $('pages');
  const w = wrap.clientWidth;
  const h = wrap.clientHeight;
  if (!w || !h) return;
  const landscape = w > h;
  const cols = landscape ? 4 : 2;
  const rows = landscape ? 2 : 4;
  const gap = 10;
  const pad = 12;
  // Cells always share the screen; content that doesn't fit is scaled down by fit().
  const row = Math.max(48, Math.floor((h - pad * 2 - gap * (rows - 1)) / rows));
  wrap.style.setProperty('--cols', String(cols));
  wrap.style.setProperty('--row', `${row}px`);
}

/**
 * Shrink a widget's content until it fits its box, so nothing is cut off on small phones.
 * Measured with top alignment, because centred overflow isn't counted in scrollHeight.
 */
function fit(b: HTMLElement): void {
  b.style.setProperty('--k', '1');
  b.style.justifyContent = 'flex-start';
  let k = 1;
  for (let i = 0; i < 3; i++) {
    const over = Math.max(b.scrollHeight / Math.max(1, b.clientHeight), b.scrollWidth / Math.max(1, b.clientWidth));
    if (over <= 1.01) break;
    k = Math.max(0.4, k / over);
    b.style.setProperty('--k', k.toFixed(3));
  }
  b.style.justifyContent = '';
}

function fitAll(): void {
  document.querySelectorAll<HTMLElement>('#pages .w-body').forEach(fit);
}

/** Re-render the widgets that show data from these topics. */
function refresh(topics: Topic[] | 'tick'): void {
  if (!visible) return;
  const set = topics === 'tick' ? null : new Set<string>(topics);
  document.querySelectorAll<HTMLElement>('#pages .widget').forEach((el) => {
    const type = el.dataset.type as WidgetType;
    const w = findWidget(el.dataset.id!)?.w;
    if (!w) return;
    const b = el.querySelector<HTMLElement>('.w-body')!;
    if (set) {
      const deps = type === 'weather' ? ['weather'] : CATALOG[type].topics;
      if (!deps.some((t) => set.has(t))) return;
      if (type === 'volume' && draggingVolume) return;
      b.innerHTML = body(w);
      const slider = b.querySelector<HTMLInputElement>('[data-slider]');
      if (slider) bindSlider(slider, slider.dataset.slider as 'vol' | 'mic');
      fit(b);
      return;
    }
    // Every second: only what moves with time.
    if (type === 'clock' || type === 'hook') {
      b.innerHTML = body(w);
      if (type === 'hook') fit(b);
    }
    else if (type === 'pomodoro' || type === 'timer') {
      const t = b.querySelector('[data-time]');
      if (t) t.textContent = fmtTime(remaining(timerOf(w)) / 1000);
    } else if (type === 'nowplaying' && store.np?.playing) {
      const t = b.querySelector('[data-np-time]');
      const pos = npPosition();
      if (t) t.textContent = `${fmtTime(pos)} / ${fmtTime(store.np.duration)}`;
      const bar = b.querySelector<HTMLElement>('.bar i');
      if (bar && store.np.duration && pos != null) bar.style.width = `${(pos / store.np.duration) * 100}%`;
    }
  });
}

function findWidget(id: string): { page: PanelPage; w: Widget; i: number } | null {
  for (const page of store.panel) {
    const i = page.widgets.findIndex((w) => w.id === id);
    if (i >= 0) return { page, w: page.widgets[i], i };
  }
  return null;
}

function save(): void {
  if (!conn.send({ t: 'panel.save', pages: store.panel })) toast('Not connected — changes are not saved', 'error');
  render();
}

// ---------------------------------------------------------------- editing dialogs
type DialogResult = Record<string, string> | null;

function dialog(title: string, okText: string, html: string, onOpen?: (form: HTMLFormElement) => void): Promise<DialogResult> {
  return new Promise((resolve) => {
    const dlg = $<HTMLDialogElement>('widget-dlg');
    const form = $<HTMLFormElement>('widget-form');
    $('widget-title').textContent = title;
    $('widget-ok').textContent = okText;
    $('widget-body').innerHTML = html;
    onOpen?.(form);
    dlg.returnValue = '';
    dlg.addEventListener(
      'close',
      () => {
        if (dlg.returnValue !== 'ok') return resolve(null);
        const out: Record<string, string> = {};
        new FormData(form).forEach((v, k) => (out[k] = String(v)));
        resolve(out);
      },
      { once: true },
    );
    dlg.showModal();
  });
}

async function addWidget(): Promise<void> {
  const page = store.panel[current];
  if (!page) return;
  const picks = (Object.keys(CATALOG) as WidgetType[])
    .map(
      (t, i) => `<label class="pick"><input type="radio" name="type" value="${t}" ${i === 0 ? 'checked' : ''} />
        <span>${CATALOG[t].icon}</span>${esc(CATALOG[t].name)}</label>`,
    )
    .join('');
  const r = await dialog(`Add to “${page.name}”`, 'Add', `<div class="picks">${picks}</div>`);
  if (!r?.type) return;
  const type = r.type as WidgetType;
  const w: Widget = { id: rid(), type, size: CATALOG[type].size };
  page.widgets.push(w);
  if (CATALOG[type].needsOpts) {
    if (!(await editOpts(w))) {
      page.widgets.pop();
      return render();
    }
  }
  save();
}

async function editOpts(w: Widget): Promise<boolean> {
  const spec = CATALOG[w.type];
  if (!spec.opts) return true;
  let hint = '';
  if (w.type === 'hook') {
    hint = store.hooks.length
      ? `<p class="muted small">Received so far: ${store.hooks.map((h) => `<code>${esc(h.id)}</code>`).join(', ')}</p>`
      : '<p class="muted small">Send a value first: see “Webhooks” in the PocketDesk window on the PC.</p>';
  }
  const fields = spec.opts
    .map((f) =>
      f.multiline
        ? `<label>${esc(f.label)}<textarea name="${f.key}" rows="7" autocapitalize="off" spellcheck="false"
            placeholder="${esc(f.placeholder ?? '')}">${esc(w.opts?.[f.key] ?? '')}</textarea></label>`
        : `<label>${esc(f.label)}<input name="${f.key}" value="${esc(w.opts?.[f.key] ?? '')}"
            placeholder="${esc(f.placeholder ?? '')}" ${f.number ? 'inputmode="decimal"' : 'autocapitalize="off"'} /></label>`,
    )
    .join('');
  const r = await dialog(`${spec.icon} ${spec.name}`, 'Save', hint + fields);
  if (!r) return false;
  const opts: Record<string, string> = { ...(w.opts ?? {}) };
  for (const f of spec.opts) opts[f.key] = (r[f.key] ?? '').trim();
  if (w.type === 'weather') {
    if (!opts.city) return false;
    try {
      const g = await geocode(opts.city);
      if (!g) {
        toast(`Couldn't find “${opts.city}”`, 'error');
        return false;
      }
      Object.assign(opts, { lat: g.lat, lon: g.lon, name: g.name });
    } catch {
      toast('No internet on the phone to look up the city', 'error');
      return false;
    }
  }
  if (w.type === 'timer' || w.type === 'pomodoro') delete timers[w.id];
  w.opts = opts;
  return true;
}

async function addPage(): Promise<void> {
  const picks = TEMPLATES.map(
    (t, i) => `<label class="pick"><input type="radio" name="tpl" value="${i}" ${i === 1 ? 'checked' : ''} />${esc(t.name)}
      <small class="muted">${t.widgets.map(([x]) => CATALOG[x].icon).join(' ')}</small></label>`,
  ).join('');
  const r = await dialog('New page', 'Create', `<label>Name<input name="name" placeholder="My page" maxlength="30" /></label><div class="picks">${picks}</div>`);
  if (!r) return;
  const tpl = TEMPLATES[+r.tpl] ?? TEMPLATES[0];
  store.panel.push({
    id: rid(),
    name: r.name?.trim() || tpl.name,
    widgets: tpl.widgets.map(([type, size]) => ({ id: rid(), type, size })),
  });
  current = store.panel.length - 1;
  save();
}

function onEditClick(e: MouseEvent): boolean {
  const btn = (e.target as HTMLElement).closest<HTMLElement>('[data-edit]');
  if (!btn) return false;
  const id = btn.closest<HTMLElement>('.widget')?.dataset.id;
  const found = id ? findWidget(id) : null;
  if (!found) return true;
  const { page, w, i } = found;
  const sizes: WidgetSize[] = ['s', 'w', 'm', 'l'];
  switch (btn.dataset.edit) {
    case 'left':
    case 'right': {
      const j = btn.dataset.edit === 'left' ? i - 1 : i + 1;
      if (j < 0 || j >= page.widgets.length) return true;
      [page.widgets[i], page.widgets[j]] = [page.widgets[j], page.widgets[i]];
      break;
    }
    case 'size':
      w.size = sizes[(sizes.indexOf(w.size) + 1) % sizes.length];
      break;
    case 'opts':
      void editOpts(w).then((ok) => ok && save());
      return true;
    case 'del':
      page.widgets.splice(i, 1);
      break;
  }
  save();
  return true;
}

function onWidgetClick(e: MouseEvent): void {
  if (editing) {
    onEditClick(e);
    return;
  }
  const el = (e.target as HTMLElement).closest<HTMLElement>('[data-act]');
  if (!el) return;
  const w = findWidget(el.closest<HTMLElement>('.widget')?.dataset.id ?? '')?.w;
  const v = el.dataset.v ?? '';
  buzz();
  switch (el.dataset.act) {
    case 'media':
      conn.send({ t: 'media', action: v as 'play' | 'next' | 'prev' });
      break;
    case 'mute':
      toggleMute(v as 'vol' | 'mic');
      break;
    case 'run':
      conn.send({ t: 'deck.run', id: v });
      break;
    case 'kill':
      killProc(+v, el.dataset.name ?? 'this process');
      break;
    case 'ai-open':
      reopenPrompts();
      break;
    case 'link': {
      const l = parseLinks(w?.opts?.links ?? '')[+v];
      if (l && conn.send({ t: 'open.url', url: l.url })) toast(`Opening ${l.name} on the PC`);
      break;
    }
    case 'ha':
      if (w?.opts?.service && w.opts.entity) conn.send({ t: 'ha.call', service: w.opts.service, entity: w.opts.entity });
      break;
    case 't-go':
    case 't-reset':
    case 't-skip': {
      if (!w) return;
      const t = timerOf(w);
      if (el.dataset.act === 't-go') {
        if (t.endsAt) {
          t.left = remaining(t);
          t.endsAt = null;
        } else t.endsAt = Date.now() + t.left;
      } else if (el.dataset.act === 't-reset') {
        timers[w.id] = { endsAt: null, left: durationOf(w, 'focus'), mode: 'focus', rounds: 0 };
      } else {
        const next = t.mode === 'focus' ? 'break' : 'focus';
        timers[w.id] = { endsAt: null, left: durationOf(w, next), mode: next, rounds: t.rounds + (t.mode === 'focus' ? 1 : 0) };
      }
      saveTimers();
      const b = el.closest<HTMLElement>('.widget')!.querySelector<HTMLElement>('.w-body')!;
      b.innerHTML = body(w);
      fit(b);
      break;
    }
  }
}

// ---------------------------------------------------------------- wake lock
let wakeLock: { release(): Promise<void> } | null = null;
async function keepAwake(on: boolean): Promise<void> {
  const nav = navigator as Navigator & { wakeLock?: { request(type: 'screen'): Promise<{ release(): Promise<void> }> } };
  let want = on;
  try {
    want = on && localStorage.getItem('pocketdesk.wakelock') !== '0';
  } catch {
    /* default on */
  }
  if (want && !wakeLock && nav.wakeLock && document.visibilityState === 'visible') {
    try {
      wakeLock = await nav.wakeLock.request('screen');
      (wakeLock as unknown as EventTarget).addEventListener?.('release', () => (wakeLock = null));
    } catch {
      /* not allowed (e.g. battery saver) */
    }
  } else if (!want && wakeLock) {
    await wakeLock.release().catch(() => {});
    wakeLock = null;
  }
}

// ---------------------------------------------------------------- public API
export function setPanel(pages: PanelPage[]): void {
  store.panel = pages;
  // Don't yank the page away from someone who's editing on this phone; their save wins.
  if (!editing || !document.querySelector('#widget-dlg[open]')) render();
}

export function panelShown(on: boolean): void {
  visible = on;
  void keepAwake(on);
  if (on) {
    render();
    if (store.panel.some((p) => p.widgets.some((w) => w.type === 'procs'))) refreshProcs();
  } else if (editing) {
    editing = false;
  }
}

/** Topics the current panel needs from the PC (so the PC only polls what's on screen). */
export function panelNeeds(): { stats: boolean; live: boolean } {
  const types = new Set(store.panel.flatMap((p) => p.widgets.map((w) => w.type)));
  return {
    stats: ['cpu', 'ram', 'gpu', 'net', 'disk', 'battery'].some((t) => types.has(t as WidgetType)),
    live: types.has('nowplaying') || types.has('volume'),
  };
}

export function initPanel(c: Conn): void {
  conn = c;
  const wrap = $('pages');
  wrap.addEventListener('click', onWidgetClick);
  wrap.addEventListener(
    'scroll',
    () => {
      const i = Math.round(wrap.scrollLeft / Math.max(1, wrap.clientWidth));
      if (i !== current) {
        current = i;
        renderDots();
      }
    },
    { passive: true },
  );
  new ResizeObserver(() => {
    layout();
    wrap.scrollLeft = current * wrap.clientWidth;
    requestAnimationFrame(fitAll);
  }).observe(wrap);

  $('panel-edit').onclick = () => {
    editing = !editing;
    render();
  };
  $('panel-done').onclick = () => {
    editing = false;
    render();
  };
  $('panel-add-widget').onclick = () => void addWidget();
  $('panel-add-page').onclick = () => void addPage();
  $('panel-rename').onclick = () => {
    const p = store.panel[current];
    if (!p) return;
    const name = prompt('Page name', p.name)?.trim();
    if (name) {
      p.name = name.slice(0, 30);
      save();
    }
  };
  $('panel-del-page').onclick = () => {
    const p = store.panel[current];
    if (!p) return;
    if (store.panel.length === 1) return toast('Keep at least one page');
    if (!confirm(`Delete the page “${p.name}”?`)) return;
    store.panel.splice(current, 1);
    current = Math.max(0, current - 1);
    save();
  };

  for (const t of ['stats', 'audio', 'np', 'ai', 'hooks', 'ha', 'procs'] as Topic[]) on(t, () => refresh([t]));
  on('panel', () => render());
  onDeckChange(() => refresh(['buttons' as Topic]));
  CATALOG.buttons.topics = ['buttons' as Topic];

  // One clock for everything that moves: clocks, timers, track position.
  setInterval(() => {
    checkTimers();
    refresh('tick');
  }, 1000);
  // Keep the top-process widget fresh while the panel is on screen.
  setInterval(() => {
    if (visible && store.panel[current]?.widgets.some((w) => w.type === 'procs')) refreshProcs();
  }, 5000);
  document.addEventListener('visibilitychange', () => void keepAwake(visible));
}
