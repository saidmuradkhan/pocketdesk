// Connection from this PC to the internet relay ("Anywhere" mode). The PC joins its room as the
// host; each phone in the room appears as a peer and gets the same events as a Wi-Fi phone:
//  - 'connect' (reply, peer), 'message' (msg, reply, peer), 'disconnect' (peer)
//  - 'clients' (count), 'status' (status)
import { EventEmitter } from 'node:events';
import WebSocket from 'ws';
import { Box, RELAY_MAX_FRAME, roomId, Serial } from '../shared/e2e';
import type { ClientMsg, ServerMsg } from '../shared/protocol';

export type RemoteStatus = 'off' | 'connecting' | 'online' | 'error';

interface Peer {
  id: string;
  reply: (m: ServerMsg) => void;
}

export class RemoteLink extends EventEmitter {
  status: RemoteStatus = 'off';
  error = '';
  private ws: WebSocket | null = null;
  private box: Box | null = null;
  private room = '';
  private base = '';
  private gen = 0;
  private retry = 0;
  private timer: NodeJS.Timeout | undefined;
  private lastSeen = 0;
  private peers = new Map<string, Peer>();
  private out = new Serial();
  private inbox = new Serial();

  constructor() {
    super();
    // Keep-alive: the relay answers "ping" itself, so this costs nothing there.
    setInterval(() => {
      const ws = this.ws;
      if (!ws || ws.readyState !== WebSocket.OPEN) return;
      if (Date.now() - this.lastSeen > 70_000) return void ws.terminate();
      ws.send('ping');
    }, 25_000).unref();
  }

  get clientCount(): number {
    return this.peers.size;
  }

  /** Connect (or reconnect with a new token / relay). */
  async start(relayUrl: string, token: string): Promise<void> {
    this.stop();
    const gen = this.gen;
    this.base = relayUrl.replace(/\/+$/, '');
    const [box, room] = await Promise.all([Box.create(token), roomId(token)]);
    if (gen !== this.gen) return; // stopped or restarted meanwhile
    this.box = box;
    this.room = room;
    this.connect(gen);
  }

  stop(): void {
    this.gen++;
    clearTimeout(this.timer);
    const ws = this.ws;
    this.ws = null;
    ws?.close(1000, 'Remote access turned off');
    this.dropPeers();
    this.error = '';
    this.setStatus('off');
  }

  /** Tell every remote phone the pairing code is no longer valid, then wait until it's sent. */
  async revoke(): Promise<void> {
    if (!this.peers.size) return;
    this.broadcast({ t: 'revoked' });
    await this.out.run(() => new Promise((r) => setTimeout(r, 300)));
  }

  broadcast(msg: ServerMsg): void {
    if (this.peers.size) this.sendTo('*', msg);
  }

  private connect(gen: number): void {
    this.setStatus('connecting');
    const url = `${this.base.replace(/^http/, 'ws')}/ws/${this.room}?role=host`;
    const ws = new WebSocket(url, { maxPayload: RELAY_MAX_FRAME * 2, handshakeTimeout: 15_000 });
    this.ws = ws;
    ws.on('open', () => {
      this.retry = 0;
      this.error = '';
      this.lastSeen = Date.now();
      this.setStatus('online');
    });
    ws.on('message', (data) => {
      this.lastSeen = Date.now();
      this.onFrame(data.toString());
    });
    ws.on('unexpected-response', (_req, res) => {
      this.error = `Relay answered ${res.statusCode}`;
    });
    ws.on('error', (e) => {
      this.error = e.message || 'Could not reach the relay';
    });
    ws.on('close', () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.dropPeers();
      if (gen !== this.gen) return;
      this.setStatus(this.error ? 'error' : 'connecting');
      const delay = Math.min(30_000, 1000 * 2 ** this.retry++);
      this.timer = setTimeout(() => gen === this.gen && this.connect(gen), delay);
    });
  }

  private onFrame(s: string): void {
    if (s === 'pong') return;
    if (s.startsWith('{')) {
      let sys: { sys?: string; id?: string; ids?: string[] };
      try {
        sys = JSON.parse(s);
      } catch {
        return;
      }
      if (sys.sys === 'clients') for (const id of sys.ids ?? []) this.addPeer(id);
      else if (sys.sys === 'open' && sys.id) this.addPeer(sys.id);
      else if (sys.sys === 'close' && sys.id) this.removePeer(sys.id);
      return;
    }
    if (!s.startsWith('m:')) return;
    const colon = s.indexOf(':', 2);
    if (colon < 0) return;
    const peer = this.addPeer(s.slice(2, colon));
    const payload = s.slice(colon + 1);
    const box = this.box;
    if (!box) return;
    void this.inbox.run(async () => {
      const text = await box.open(payload, 'c2h');
      if (text == null) return; // not from a phone that knows our pairing code
      let msg: ClientMsg;
      try {
        msg = JSON.parse(text);
      } catch {
        return;
      }
      if (msg && typeof msg === 'object' && typeof msg.t === 'string' && this.peers.get(peer.id) === peer) {
        this.emit('message', msg, peer.reply, peer);
      }
    });
  }

  private addPeer(id: string): Peer {
    let peer = this.peers.get(id);
    if (peer) return peer;
    const p: Peer = { id, reply: (m) => this.sendTo(id, m) };
    this.peers.set(id, p);
    this.emit('connect', p.reply, p);
    this.emit('clients', this.clientCount);
    return p;
  }

  private removePeer(id: string): void {
    const peer = this.peers.get(id);
    if (!peer) return;
    this.peers.delete(id);
    this.emit('disconnect', peer);
    this.emit('clients', this.clientCount);
  }

  private dropPeers(): void {
    for (const id of [...this.peers.keys()]) this.removePeer(id);
  }

  private sendTo(target: string, msg: ServerMsg): void {
    const box = this.box;
    const ws = this.ws;
    if (!box || !ws) return;
    const text = JSON.stringify(msg);
    void this.out.run(async () => {
      const payload = await box.seal(text, 'h2c');
      if (ws.readyState === WebSocket.OPEN) ws.send(`${target}:${payload}`);
    });
  }

  private setStatus(s: RemoteStatus): void {
    if (this.status === s) return;
    this.status = s;
    this.emit('status', s);
  }
}
