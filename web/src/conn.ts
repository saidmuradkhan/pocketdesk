import type { ClientMsg, ServerMsg } from '../../src/shared/protocol';

const TOKEN_KEY = 'pocketdesk.token';

export function readToken(): string | null {
  // A fresh QR scan puts the token in the URL fragment (never sent to the server in requests).
  const m = location.hash.match(/[#&]t=([\w-]+)/);
  if (m) {
    try {
      localStorage.setItem(TOKEN_KEY, m[1]);
    } catch {
      /* private mode: keep it in memory only */
    }
    history.replaceState(null, '', location.pathname);
    return m[1];
  }
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function forgetToken(): void {
  try {
    localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* ignore */
  }
}

export type Status = 'connecting' | 'online' | 'offline' | 'unpaired';

/** WebSocket with automatic reconnect. */
export class Conn {
  private ws: WebSocket | null = null;
  private retry = 0;
  private timer = 0;
  private failsWithoutOpen = 0;
  status: Status = 'connecting';
  onMessage: (m: ServerMsg) => void = () => {};
  onStatus: (s: Status) => void = () => {};
  onOpen: () => void = () => {};

  constructor(readonly token: string) {}

  connect(): void {
    clearTimeout(this.timer);
    if (this.ws && this.ws.readyState <= WebSocket.OPEN) return;
    this.set('connecting');
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${location.host}/ws?token=${encodeURIComponent(this.token)}`);
    this.ws = ws;
    let opened = false;
    ws.onopen = () => {
      opened = true;
      this.retry = 0;
      this.failsWithoutOpen = 0;
      this.set('online');
      this.onOpen();
    };
    ws.onmessage = (e) => {
      try {
        this.onMessage(JSON.parse(e.data));
      } catch {
        /* ignore malformed */
      }
    };
    ws.onclose = (e) => {
      if (this.ws !== ws) return;
      this.ws = null;
      if (e.code === 4001) return this.set('unpaired');
      if (!opened && ++this.failsWithoutOpen >= 4) {
        // Server reachable but keeps refusing us → token was probably revoked.
        void fetch('/manifest.webmanifest', { cache: 'no-store' })
          .then((r) => (r.ok ? this.set('unpaired') : this.schedule()))
          .catch(() => this.schedule());
        return;
      }
      this.schedule();
    };
  }

  private schedule(): void {
    this.set('offline');
    const delay = Math.min(5000, 400 * 2 ** this.retry++);
    this.timer = window.setTimeout(() => this.connect(), delay);
  }

  private set(s: Status): void {
    if (this.status === s) return;
    this.status = s;
    this.onStatus(s);
  }

  send(msg: ClientMsg): boolean {
    if (this.ws?.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify(msg));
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
