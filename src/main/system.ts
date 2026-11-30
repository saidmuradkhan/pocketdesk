import si from 'systeminformation';
import type { Stats } from '../shared/protocol';

/** Cache slow probes (GPU / temperature / disk spawn external tools on some OSes). */
function cached<T>(fn: () => Promise<T>, ttlMs: number, fallback: T): () => Promise<T> {
  let value = fallback;
  let at = 0;
  let pending: Promise<void> | null = null;
  return async () => {
    if (Date.now() - at > ttlMs && !pending) {
      pending = fn()
        .then((v) => {
          value = v;
        })
        .catch(() => {})
        .finally(() => {
          at = Date.now();
          pending = null;
        });
      if (at === 0) await pending; // first call waits so stats aren't empty
    }
    return value;
  };
}

const gpu = cached(
  async () => {
    const g = await si.graphics();
    const c =
      g.controllers.find((x) => typeof x.utilizationGpu === 'number') ??
      g.controllers.find((x) => !/microsoft|basic|virtual/i.test(x.model)) ??
      g.controllers[0];
    return c ? { load: typeof c.utilizationGpu === 'number' ? c.utilizationGpu : null, name: c.model } : null;
  },
  5000,
  null as Stats['gpu'],
);

const temp = cached(
  async () => {
    const t = await si.cpuTemperature();
    return typeof t.main === 'number' && t.main > 0 ? t.main : null;
  },
  10000,
  null as number | null,
);

const disk = cached(
  async () => {
    const list = await si.fsSize();
    const main =
      list.find((d) => d.mount === 'C:' || d.mount === '/' || d.mount === '/System/Volumes/Data') ?? list[0];
    return main ? { used: main.used, total: main.size } : null;
  },
  60000,
  null as Stats['disk'],
);

const battery = cached(
  async () => {
    const b = await si.battery();
    return b.hasBattery ? { percent: b.percent, charging: b.isCharging } : null;
  },
  30000,
  null as Stats['battery'],
);

const cpuModel = cached(
  async () => {
    const c = await si.cpu();
    return c.brand.toLowerCase().includes(c.manufacturer.toLowerCase())
      ? c.brand
      : `${c.manufacturer} ${c.brand}`.trim();
  },
  24 * 3600 * 1000,
  '',
);

export async function readStats(): Promise<Stats> {
  const [load, mem, net, g, t, d, b, model] = await Promise.all([
    si.currentLoad(),
    si.mem(),
    si.networkStats().catch(() => []),
    gpu(),
    temp(),
    disk(),
    battery(),
    cpuModel(),
  ]);
  const rx = net.reduce((s, n) => s + (n.rx_sec ?? 0), 0);
  const tx = net.reduce((s, n) => s + (n.tx_sec ?? 0), 0);
  return {
    cpu: Math.round(load.currentLoad),
    cpuModel: model,
    mem: { used: mem.active, total: mem.total },
    gpu: g,
    temp: t,
    disk: d,
    net: { rx: Math.max(0, rx), tx: Math.max(0, tx) },
    battery: b,
    uptime: Math.round(si.time().uptime),
  };
}
