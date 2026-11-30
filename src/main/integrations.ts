// Optional integrations: Home Assistant, incoming webhooks and the process list.
import si from 'systeminformation';
import type { HaState, HookValue, Proc } from '../shared/protocol';

// ---------------------------------------------------------------- Home Assistant
export interface HaConfig {
  url: string; // e.g. http://homeassistant.local:8123
  token: string; // long-lived access token (never sent to the phone)
}

export class HomeAssistant {
  constructor(private cfg: () => HaConfig) {}

  get configured(): boolean {
    const c = this.cfg();
    return !!(c.url && c.token);
  }

  private async req(path: string, init: RequestInit = {}): Promise<Response> {
    const c = this.cfg();
    if (!c.url || !c.token) throw new Error('Home Assistant is not set up on the PC');
    const res = await fetch(`${c.url.replace(/\/+$/, '')}${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${c.token}`, 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(6000),
    });
    if (res.status === 401) throw new Error('Home Assistant rejected the access token');
    if (!res.ok) throw new Error(`Home Assistant answered ${res.status}`);
    return res;
  }

  async call(service: string, entity: string): Promise<void> {
    const [domain, name] = service.split('.');
    if (!domain || !name || !/^\w+$/.test(domain) || !/^\w+$/.test(name)) throw new Error('Service must look like light.toggle');
    await this.req(`/api/services/${domain}/${name}`, {
      method: 'POST',
      body: JSON.stringify(entity ? { entity_id: entity } : {}),
    });
  }

  async states(ids: string[]): Promise<Record<string, HaState>> {
    const out: Record<string, HaState> = {};
    await Promise.all(
      ids.slice(0, 30).map(async (id) => {
        if (!/^\w+\.[\w-]+$/.test(id)) return;
        try {
          const s = (await (await this.req(`/api/states/${id}`)).json()) as {
            state: string;
            attributes?: { friendly_name?: string; unit_of_measurement?: string };
          };
          out[id] = {
            state: String(s.state),
            name: s.attributes?.friendly_name ?? id,
            unit: s.attributes?.unit_of_measurement ?? '',
          };
        } catch {
          out[id] = { state: 'unavailable', name: id, unit: '' };
        }
      }),
    );
    return out;
  }

  /** Quick check for the desktop window's "Test" button. */
  async test(): Promise<string> {
    const j = (await (await this.req('/api/config')).json()) as { location_name?: string; version?: string };
    return `${j.location_name ?? 'Home Assistant'} ${j.version ?? ''}`.trim();
  }
}

// ---------------------------------------------------------------- webhooks
/**
 * Values and notifications pushed to the PC by scripts, CI, a home server…
 *   POST /api/push?key=<webhook key>
 *   { "id": "build", "title": "CI", "value": "passing", "unit": "" }   → updates a Webhook widget
 *   { "notify": "Backup finished", "title": "NAS" }                    → notification on the phone
 */
export class HookStore {
  private values = new Map<string, HookValue>();

  list(): HookValue[] {
    return [...this.values.values()].sort((a, b) => a.id.localeCompare(b.id));
  }

  /** Returns what changed, or throws a message for the caller. */
  apply(body: unknown): { value?: HookValue; notify?: { title: string; text: string } } {
    if (!body || typeof body !== 'object') throw new Error('Send a JSON object');
    const b = body as Record<string, unknown>;
    const s = (v: unknown, max: number) => (v == null ? '' : String(v).slice(0, max));
    const out: { value?: HookValue; notify?: { title: string; text: string } } = {};
    if (b.notify != null) out.notify = { title: s(b.title, 80) || 'Webhook', text: s(b.notify, 300) };
    if (b.id != null) {
      const id = s(b.id, 40);
      if (!/^[\w.-]+$/.test(id)) throw new Error('id may only contain letters, digits, "_", "-" and "."');
      if (!this.values.has(id) && this.values.size >= 100) throw new Error('Too many webhook values (max 100)');
      const v: HookValue = { id, title: s(b.title, 60) || id, value: s(b.value, 60), unit: s(b.unit, 12), at: Date.now() };
      this.values.set(id, v);
      out.value = v;
    }
    if (!out.value && !out.notify) throw new Error('Send "id" and "value", or "notify"');
    return out;
  }
}

// ---------------------------------------------------------------- processes
const PROTECTED = new Set(['system', 'system idle process', 'idle', 'registry', 'smss.exe', 'csrss.exe', 'wininit.exe', 'services.exe', 'lsass.exe', 'winlogon.exe', 'launchd', 'kernel_task', 'init', 'systemd']);

export async function listProcesses(): Promise<Proc[]> {
  const { list } = await si.processes();
  return list
    .filter((p) => p.pid > 4 && !PROTECTED.has(p.name.toLowerCase()))
    .map((p) => ({ pid: p.pid, name: p.name, cpu: Math.round((p.cpu || 0) * 10) / 10, mem: (p.memRss || 0) * 1024 }))
    .sort((a, b) => b.cpu - a.cpu || b.mem - a.mem)
    .slice(0, 40);
}

export function killProcess(pid: number): void {
  if (!Number.isInteger(pid) || pid <= 4 || pid === process.pid || pid === process.ppid) {
    throw new Error('This process cannot be closed from the phone');
  }
  process.kill(pid);
}

export async function processName(pid: number): Promise<string | null> {
  const { list } = await si.processes();
  return list.find((p) => p.pid === pid)?.name ?? null;
}

export function isProtectedName(name: string): boolean {
  return PROTECTED.has(name.toLowerCase());
}
