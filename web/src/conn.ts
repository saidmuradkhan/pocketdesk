import { Box, roomId, Serial } from '../../src/shared/e2e';
import type { ClientMsg, ServerMsg } from '../../src/shared/protocol';

const TOKEN_KEY = 'pocketdesk.token';
const MODE_KEY = 'pocketdesk.mode';

/** 'lan': page served by the PC itself on Wi-Fi. 'remote': page served by the internet relay. */
export type Mode = 'lan' | 'remote';

export interface Pairing {
  token: string;
  mode: Mode;
}

function store(key: string, value: string | null): void {
  try {
    if (value == null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    /* private mode: keep it in memory only */
  }
}

function load(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function readPairing(): Pairing | null {
  // A fresh QR scan puts the token in the URL fragment, which browsers never send to a server.
  const m = location.hash.match(/[#&]t=([\w-]+)/);
  if (m) {
    const mode: Mode = /[#&]r=1\b/.test(location.hash) ? 'remote' : 'lan';
    store(TOKEN_KEY, m[1]);
    store(MODE_KEY, mode);
    history.replaceState(null, '', location.pathname);
    return { token: m[1], mode };
  }
  const token = load(TOKEN_KEY);
  return token ? { token, mode: load(MODE_KEY) === 'remote' ? 'remote' : 'lan' } : null;
}

export function forgetToken(): void {
  store(TOKEN_KEY, null);
  store(MODE_KEY, null);
}

/** 'nohost': connected to the relay, but the computer isn't (PocketDesk closed or PC asleep). */
export type Status = 'connecting' | 'online' | 'offline' | 'nohost' | 'unpaired';

/** WebSocket to the PC (directly or through the relay) with automatic reconnect. */
export class Conn {
  private ws: WebSocket | null = null;
  private retry = 0;
  private timer = 0;
  private failsWithoutOpen = 0;
  private box: Box | null = null;
  private room = '';
  private out = new Serial();
  private inbox = new Serial();
  status: Status = 'connecting';
  onMessage: (m: ServerMsg) => void = () => {};
  onStatus: (s: Status) => void = () => {};
  onOpen: () => void = () => {};

  constructor(
    readonly token: string,
    readonly mode: Mode,
  ) {
    if (mode === 'remote') {
      // Keep the relay connection alive; the relay answers without waking anything up.
      setInterval(() => {
        if (this.ws?.readyState === WebSocket.OPEN) this.ws.send('ping');
      }, 25_000);
    }
  }

  connect(): void {
    clearTimeout(this.timer);
    if (this.ws && this.ws.readyState <= WebSocket.OPEN) return;
    this.set('connecting');
    if (this.mode === 'remote' && !this.box) {
      if (!globalThis.crypto?.subtle) {
        this.set('offline');
        return;
      }
      void Promise.all([Box.create(this.token), roomId(this.token)]).then(([box, room]) => {
        this.box = box;
        this.room = room;
        this.connect();
      });
      return;
    }
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const url =
      this.mode === 'remote'
        ? `${proto}://${location.host}/ws/${this.room}?role=client`
        : `${proto}://${location.host}/ws?token=${encodeURIComponent(this.token)}`;
    const ws = new WebSocket(url);
    this.ws = ws;
    let opened = false;
    ws.onopen = () => {
      opened = true;
      this.retry = 0;
      this.failsWithoutOpen = 0;
      if (this.mode === 'lan') {
        this.set('online');
        this.onOpen();
      }
      // Through the relay we're "online" only once it says the PC is there too.
    };
    ws.onmessage = (e) => {
      if (typeof e.data !== 'string') return;
      if (this.mode === 'lan') {
        try {
          this.onMessage(JSON.parse(e.data));
        } catch {
          /* ignore malformed */
        }
        return;
      }
      this.onRelayFrame(e.data, ws);
    };
    ws.onclose = (e) => {
      if (this.ws !== ws) return;
      this.ws = null;
      if (this.status === 'unpaired') return;
      if (e.code === 4001) return this.set('unpaired');
      if (this.mode === 'lan' && !opened && ++this.failsWithoutOpen >= 4) {
        // Server reachable but keeps refusing us → token was probably revoked.
        void fetch('/manifest.webmanifest', { cache: 'no-store' })
          .then((r) => (r.ok ? this.set('unpaired') : this.schedule()))
          .catch(() => this.schedule());
        return;
      }
      this.schedule();
    };
  }

  private onRelayFrame(data: string, ws: WebSocket): void {
    if (data === 'pong') return;
    if (data.startsWith('{')) {
      try {
        const sys = JSON.parse(data) as { sys?: string; on?: boolean };
        if (sys.sys !== 'host') return;
        if (sys.on) {
          this.set('online');
          this.onOpen();
        } else {
          this.set('nohost');
        }
      } catch {
        /* ignore */
      }
      return;
    }
    const box = this.box!;
    void this.inbox.run(async () => {
      const text = await box.open(data, 'h2c');
      if (text == null || this.ws !== ws) return;
      let msg: ServerMsg;
      try {
        msg = JSON.parse(text);
      } catch {
        return;
      }
      if (msg.t === 'revoked') {
        this.set('unpaired');
        ws.close();
        return;
      }
      this.onMessage(msg);
    });
  }

  private schedule(): void {
    this.set('offline');
    const delay = Math.min(this.mode === 'remote' ? 15000 : 5000, 400 * 2 ** this.retry++);
    this.timer = window.setTimeout(() => this.connect(), delay);
  }

  private set(s: Status): void {
    if (this.status === s) return;
    this.status = s;
    this.onStatus(s);
  }

  send(msg: ClientMsg): boolean {
    const ws = this.ws;
    if (ws?.readyState !== WebSocket.OPEN || this.status !== 'online') return false;
    const text = JSON.stringify(msg);
    if (this.mode === 'lan') {
      ws.send(text);
      return true;
    }
    const box = this.box!;
    void this.out.run(async () => {
      const payload = await box.seal(text, 'c2h');
      if (ws.readyState === WebSocket.OPEN) ws.send(payload);
    });
    return true;
  }

  /** Reconnect right away (e.g. when the phone screen turns back on). */
  kick(): void {
    if (this.status === 'unpaired') return;
    if (!this.ws || this.ws.readyState > WebSocket.OPEN) {
      this.retry = 0;
      this.connect();
    }
  }
}
