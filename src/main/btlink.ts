// Bluetooth: the phone (Android app) is a Bluetooth LE device and the PC connects to it with the
// Web Bluetooth API of a hidden window (btscan.ts). No Wi-Fi or internet is needed.
//
// The phone advertises a service whose UUID is derived from the pairing code (the same SHA-256
// room id the relay uses), so the PC only finds phones paired with it. Messages are sealed with
// the same AES-GCM keys as Anywhere mode: the Bluetooth link itself needs no pairing, and nothing
// readable goes over the air. A phone without the pairing code gets it from btpair.ts.
import { EventEmitter } from 'node:events';
import { Box, roomId, Serial } from '../shared/e2e';
import type { ClientMsg, ServerMsg } from '../shared/protocol';
import { BtScanner } from './btscan';

export type BtStatus = 'off' | 'searching' | 'connected';

interface Peer {
  id: string;
  reply: (m: ServerMsg) => void;
}

/** The 32 hex digits of the room id as a 128-bit UUID string (8-4-4-4-12). */
export const serviceUuid = (room: string) =>
  `${room.slice(0, 8)}-${room.slice(8, 12)}-${room.slice(12, 16)}-${room.slice(16, 20)}-${room.slice(20, 32)}`;

/** Emits 'connect' (reply, peer), 'message' (msg, reply, peer), 'disconnect' (peer), 'clients', 'status'. */
export class BtLink extends EventEmitter {
  status: BtStatus = 'off';
  /** The last Bluetooth step or error, shown in the desktop window. */
  detail = '';
  private scanner: BtScanner | null = null;
  private box: Box | null = null;
  private peer: Peer | null = null;
  private inbox = new Serial();
  private out = new Serial();
  private gen = 0;

  constructor(
    private readonly root: string,
    private readonly preloadDir: string,
  ) {
    super();
  }

  get clientCount(): number {
    return this.peer ? 1 : 0;
  }

  async start(token: string): Promise<void> {
    this.stop();
    const gen = this.gen;
    const [box, room] = await Promise.all([Box.create(token), roomId(token)]);
    if (gen !== this.gen) return;
    this.box = box;
    const scanner = new BtScanner(this.root, this.preloadDir, serviceUuid(room), {
      connected: () => this.onConnected(),
      disconnected: () => {
        this.dropPeer();
        if (this.scanner) this.setStatus('searching');
      },
      message: (payload) => this.onPayload(payload),
      log: (text) => {
        this.detail = text;
        this.emit('status', this.status);
      },
    }, 'connect');
    this.scanner = scanner;
    this.setStatus('searching');
    await scanner.start();
  }

  stop(): void {
    this.gen++;
    const s = this.scanner;
    this.scanner = null;
    s?.stop();
    this.dropPeer();
    this.box = null;
    this.setStatus('off');
  }

  broadcast(m: ServerMsg): void {
    this.peer?.reply(m);
  }

  private onConnected(): void {
    if (this.peer) return;
    const peer: Peer = { id: `bt-${Date.now().toString(36)}`, reply: (m) => this.send(m) };
    this.peer = peer;
    this.setStatus('connected');
    this.emit('connect', peer.reply, peer);
    this.emit('clients', this.clientCount);
  }

  private onPayload(payload: string): void {
    const box = this.box;
    const peer = this.peer;
    if (!box || !peer) return;
    void this.inbox.run(async () => {
      const text = await box.open(payload, 'c2h');
      if (text == null || this.peer !== peer) return; // not sealed with our pairing code
      let msg: ClientMsg;
      try {
        msg = JSON.parse(text);
      } catch {
        return;
      }
      if (msg && typeof msg === 'object' && typeof msg.t === 'string') this.emit('message', msg, peer.reply, peer);
    });
  }

  private send(m: ServerMsg): void {
    const box = this.box;
    const scanner = this.scanner;
    if (!box || !scanner || !this.peer) return;
    const text = JSON.stringify(m);
    void this.out.run(async () => scanner.send(await box.seal(text, 'h2c')));
  }

  private dropPeer(): void {
    const peer = this.peer;
    if (!peer) return;
    this.peer = null;
    this.emit('disconnect', peer);
    this.emit('clients', this.clientCount);
  }

  private setStatus(s: BtStatus): void {
    if (this.status === s) return;
    this.status = s;
    this.emit('status', s);
  }
}
