// Pairing a phone over Bluetooth, for when there is no Wi-Fi or internet to scan the QR code with.
//
// The phone advertises a fixed pairing service. Both sides make an ECDH (P-256) key pair, swap
// public keys and derive the same 6-digit code, which both screens show. Only after the user
// confirms on the PC that the codes match does the PC send its pairing code, encrypted with a key
// from the ECDH secret. Someone in between would see different codes on the two screens
// (the same "numeric comparison" idea Bluetooth uses), so they can't get the pairing code.
import type { webcrypto } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { BtScanner } from './btscan';

export const PAIR_SERVICE = 'b7a1c0de-0000-4d50-8000-706f636b6574';
const TIMEOUT_MS = 3 * 60_000;

export interface PairState {
  status: 'idle' | 'searching' | 'code' | 'sending' | 'done' | 'error';
  code: string;
  phone: string;
  error: string;
  detail: string; // the last Bluetooth step, to see where it stops
}

/** What the phone gets: everything it needs to connect, over Bluetooth and later over Wi-Fi. */
export interface PairPayload {
  token: string;
  lan: string; // pairing link on the local network
  relay: string; // pairing link for Anywhere mode ('' when it's off)
  host: string;
}

const te = new TextEncoder();
const subtle = () => globalThis.crypto.subtle;
const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64');
const unb64 = (s: string) => new Uint8Array(Buffer.from(s, 'base64'));
const cat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) out.set(p, (o += p.length) - p.length);
  return out;
};

/** The numbers both screens show: SHA-256 over the secret and both public keys. */
export async function pairCode(shared: Uint8Array, pcKey: Uint8Array, phoneKey: Uint8Array): Promise<string> {
  const h = new Uint8Array(await subtle().digest('SHA-256', cat(te.encode('pocketdesk/pair/v1'), shared, pcKey, phoneKey)));
  const n = ((h[0] << 24) | (h[1] << 16) | (h[2] << 8) | h[3]) >>> 0;
  return String(n % 1_000_000).padStart(6, '0');
}

/** AES-GCM key for the pairing code, from the ECDH secret. */
export async function pairKey(shared: Uint8Array): Promise<CryptoKey> {
  const raw = await subtle().digest('SHA-256', cat(te.encode('pocketdesk/pair/key/v1'), shared));
  return subtle().importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

/** Emits 'change' when the state changes and 'paired' (phone name) when done. */
export class BtPairing extends EventEmitter {
  state: PairState = { status: 'idle', code: '', phone: '', error: '', detail: '' };
  private scanner: BtScanner | null = null;
  private keys: webcrypto.CryptoKeyPair | null = null;
  private pcKey: Uint8Array | null = null;
  private shared: Uint8Array | null = null;
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly root: string,
    private readonly preloadDir: string,
    private readonly payload: () => PairPayload,
  ) {
    super();
  }

  async start(): Promise<void> {
    this.cancel();
    this.keys = (await subtle().generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits'])) as webcrypto.CryptoKeyPair;
    this.pcKey = new Uint8Array(await subtle().exportKey('raw', this.keys.publicKey));
    const scanner = new BtScanner(this.root, this.preloadDir, PAIR_SERVICE, {
      connected: () => scanner.send(JSON.stringify({ t: 'pair1', pk: b64(this.pcKey!) })),
      disconnected: () => {
        if (this.scanner === scanner && this.state.status !== 'done') this.set({ status: 'searching', code: '', phone: '' });
      },
      message: (text) => void this.onMessage(text).catch((e) => this.fail(e instanceof Error ? e.message : String(e))),
      log: (text) => this.set({ detail: text }),
    }, 'pair');
    this.scanner = scanner;
    this.set({ status: 'searching', code: '', phone: '', error: '', detail: '' });
    this.timer = setTimeout(() => this.fail('No phone found. Try again, and tap “Pair over Bluetooth” in the Android app.'), TIMEOUT_MS);
    await scanner.start();
  }

  /** The user checked that both screens show the same code. */
  async confirm(): Promise<void> {
    if (this.state.status !== 'code' || !this.shared || !this.scanner) return;
    this.set({ status: 'sending' });
    const key = await pairKey(this.shared);
    const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
    const ct = new Uint8Array(await subtle().encrypt({ name: 'AES-GCM', iv }, key, te.encode(JSON.stringify(this.payload()))));
    this.scanner.send(JSON.stringify({ t: 'pair3', box: b64(cat(iv, ct)) }));
  }

  cancel(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const s = this.scanner;
    this.scanner = null;
    s?.stop();
    this.keys = null;
    this.pcKey = null;
    this.shared = null;
    if (this.state.status !== 'done' && this.state.status !== 'error') this.set({ status: 'idle', code: '', phone: '', error: '' });
  }

  private async onMessage(text: string): Promise<void> {
    let m: { t?: string; pk?: string; name?: string; ok?: boolean };
    try {
      m = JSON.parse(text);
    } catch {
      return;
    }
    if (m.t === 'pair2' && typeof m.pk === 'string' && this.keys && this.pcKey) {
      const phoneKey = unb64(m.pk);
      if (phoneKey.length !== 65 || phoneKey[0] !== 4) throw new Error('The phone sent an invalid key');
      const pub = await subtle().importKey('raw', phoneKey, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
      this.shared = new Uint8Array(await subtle().deriveBits({ name: 'ECDH', public: pub }, this.keys.privateKey, 256));
      const code = await pairCode(this.shared, this.pcKey, phoneKey);
      this.set({ status: 'code', code, phone: String(m.name ?? 'Android phone').slice(0, 60) });
    } else if (m.t === 'pair4' && m.ok && this.state.status === 'sending') {
      const phone = this.state.phone;
      if (this.timer) clearTimeout(this.timer);
      this.timer = null;
      this.set({ status: 'done', code: '' });
      // Let the phone close the pairing link, then switch to the normal Bluetooth connection.
      setTimeout(() => {
        const s = this.scanner;
        this.scanner = null;
        s?.stop();
        this.emit('paired', phone);
      }, 800);
    }
  }

  private fail(error: string): void {
    this.cancel();
    this.set({ status: 'error', code: '', error });
  }

  private set(p: Partial<PairState>): void {
    this.state = { ...this.state, ...p };
    this.emit('change');
  }
}
