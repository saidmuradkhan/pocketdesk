// End-to-end encryption for the internet relay. Shared by the desktop app (Node) and the phone
// (browser), so it only uses Web Crypto and other APIs that exist in both.
//
// The pairing token from the QR code never reaches the relay (it lives in the URL fragment).
// From it both sides derive:
//  - a room id: SHA-256 of the token, so the relay can route messages without knowing the token;
//  - an AES-256-GCM key: HKDF of the token, so the relay only ever sees ciphertext.
// Each direction uses its own additional data, so a message can't be reflected back to its sender.

export type Direction = 'c2h' | 'h2c'; // client (phone) → host (PC), and back

const te = new TextEncoder();
const td = new TextDecoder();
const subtle = () => globalThis.crypto.subtle;

export async function roomId(token: string): Promise<string> {
  const hash = new Uint8Array(await subtle().digest('SHA-256', te.encode(`pocketdesk/room/v1/${token}`)));
  return [...hash.slice(0, 16)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export class Box {
  private constructor(private key: CryptoKey) {}

  static async create(token: string): Promise<Box> {
    const ikm = await subtle().importKey('raw', te.encode(token), 'HKDF', false, ['deriveKey']);
    const key = await subtle().deriveKey(
      { name: 'HKDF', hash: 'SHA-256', salt: te.encode('pocketdesk/salt/v1'), info: te.encode('pocketdesk/e2e/v1') },
      ikm,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt'],
    );
    return new Box(key);
  }

  /** Encrypt a string; returns base64url(iv ‖ ciphertext ‖ tag). */
  async seal(text: string, dir: Direction): Promise<string> {
    const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
    const ct = new Uint8Array(
      await subtle().encrypt({ name: 'AES-GCM', iv, additionalData: te.encode(dir) }, this.key, te.encode(text)),
    );
    const out = new Uint8Array(12 + ct.length);
    out.set(iv);
    out.set(ct, 12);
    return toB64(out);
  }

  /** Decrypt; returns null when the message was tampered with or used another key. */
  async open(payload: string, dir: Direction): Promise<string | null> {
    try {
      const bytes = fromB64(payload);
      if (bytes.length < 12 + 16) return null;
      const pt = await subtle().decrypt(
        { name: 'AES-GCM', iv: bytes.subarray(0, 12), additionalData: te.encode(dir) },
        this.key,
        bytes.subarray(12),
      );
      return td.decode(pt);
    } catch {
      return null;
    }
  }
}

/**
 * Runs async steps one after another. Web Crypto is async, and without this a quick burst of
 * messages (file chunks, key presses) could be encrypted or decrypted out of order.
 */
export class Serial {
  private tail: Promise<unknown> = Promise.resolve();
  run<T>(step: () => Promise<T>): Promise<T> {
    const next = this.tail.then(step, step);
    this.tail = next.catch(() => undefined);
    return next;
  }
}

// ---- base64url, without Buffer (browser) or atob/btoa edge cases on large inputs
export function toB64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromB64(s: string): Uint8Array<ArrayBuffer> {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// ---- relay wire format (plain text frames around the encrypted payloads)
// relay → host:   "m:<clientId>:<payload>"  |  '{"sys":"clients","ids":[…]}'  |  '{"sys":"open","id":…}'  |  '{"sys":"close","id":…}'
// host → relay:   "<clientId>:<payload>"  or  "*:<payload>" (all phones)
// relay ↔ phone:  "<payload>"  |  '{"sys":"host","on":true|false}'
// "ping" is answered with "pong" by the relay itself (keeps idle connections alive for free).
export const RELAY_MAX_FRAME = 1024 * 1024;
