import type { Stats } from '../../src/shared/protocol';
import { $, fmtBytes } from './ui';

const HISTORY = 40;
const cpuHist: number[] = [];

function sparkline(values: number[]): string {
  if (values.length < 2) return '';
  const w = 100;
  const h = 28;
  const step = w / (HISTORY - 1);
  const off = HISTORY - values.length;
  const pts = values.map((v, i) => `${((i + off) * step).toFixed(1)},${(h - (v / 100) * h).toFixed(1)}`);
  return `<svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" class="spark" aria-hidden="true">
    <polyline points="${pts.join(' ')}" fill="none" stroke="currentColor" stroke-width="1.6" vector-effect="non-scaling-stroke"/>
  </svg>`;
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

function tile(label: string, value: string, sub = '', pct: number | null = null, extra = ''): string {
  const level = pct == null ? '' : pct >= 85 ? 'hot' : pct >= 60 ? 'warm' : '';
  return `<div class="tile ${level}">
    <span class="tile-label">${esc(label)}</span>
    <span class="tile-value">${value}</span>
    ${sub ? `<span class="tile-sub">${esc(sub)}</span>` : ''}
    ${pct == null ? '' : `<span class="bar"><i style="width:${Math.min(100, Math.max(0, pct)).toFixed(0)}%"></i></span>`}
    ${extra}
  </div>`;
}

function uptime(s: number): string {
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`;
}

export function renderStats(s: Stats): void {
  cpuHist.push(s.cpu);
  if (cpuHist.length > HISTORY) cpuHist.shift();
  const memPct = (s.mem.used / s.mem.total) * 100;
  const parts = [
    tile('CPU', `${s.cpu}%`, s.cpuModel, s.cpu, sparkline(cpuHist)),
    tile('Memory', `${memPct.toFixed(0)}%`, `${fmtBytes(s.mem.used)} of ${fmtBytes(s.mem.total)}`, memPct),
  ];
  if (s.gpu) {
    parts.push(
      tile('GPU', s.gpu.load == null ? '—' : `${Math.round(s.gpu.load)}%`, s.gpu.name, s.gpu.load),
    );
  }
  if (s.temp != null) parts.push(tile('CPU temp', `${Math.round(s.temp)}°C`, '', Math.min(100, s.temp)));
  if (s.disk) {
    const p = (s.disk.used / s.disk.total) * 100;
    parts.push(tile('Disk', `${p.toFixed(0)}%`, `${fmtBytes(s.disk.total - s.disk.used)} free`, p));
  }
  parts.push(tile('Network', `↓ ${fmtBytes(s.net.rx)}/s`, `↑ ${fmtBytes(s.net.tx)}/s`));
  if (s.battery) {
    parts.push(
      tile('Battery', `${Math.round(s.battery.percent)}%`, s.battery.charging ? 'Charging' : 'On battery'),
    );
  }
  parts.push(tile('Uptime', uptime(s.uptime)));
  $('stats').innerHTML = parts.join('');
}
