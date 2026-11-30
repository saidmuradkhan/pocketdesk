// File transfer over the message channel, used when the phone talks to the PC through the relay
// (there is no direct HTTP connection then). Files move in numbered chunks with a small window of
// unacknowledged chunks, so a slow phone connection never piles data up in the relay.
import fs from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { Serial } from '../shared/e2e';
import {
  CHUNK_SIZE,
  CHUNK_WINDOW,
  MAX_RELAY_DOWNLOAD,
  MAX_RELAY_UPLOAD,
  type ClientMsg,
  type ServerMsg,
} from '../shared/protocol';
import { safeName, uniquePath } from './server';

type Reply = (m: ServerMsg) => void;

interface Upload {
  fh: FileHandle;
  part: string;
  dest: string;
  size: number;
  got: number;
  seq: number;
}

interface Download {
  fh: FileHandle;
  size: number;
  offset: number;
  seq: number;
  acked: number;
  pumping: boolean;
  reply: Reply;
}

interface PeerState {
  serial: Serial;
  ups: Map<string, Upload>;
  dls: Map<string, Download>;
}

export interface ChunkOptions {
  receiveDir: () => string;
  getShared: (id: string) => { path: string; name: string } | undefined;
  onReceived: (filePath: string) => void;
}

export class ChunkTransfers {
  private peers = new Map<object, PeerState>();

  constructor(private opts: ChunkOptions) {}

  /** Returns true when the message belonged to a file transfer. */
  handle(msg: ClientMsg, reply: Reply, peer: object): boolean {
    if (!msg.t.startsWith('up.') && !msg.t.startsWith('dl.')) return false;
    const st = this.state(peer);
    // Keep each phone's transfer steps in order: chunk writes are async.
    void st.serial.run(() => this.step(msg, reply, st)).catch((e) => console.error('[chunks]', e));
    return true;
  }

  /** Clean up when a phone disconnects mid-transfer. */
  dropPeer(peer: object): void {
    const st = this.peers.get(peer);
    if (!st) return;
    this.peers.delete(peer);
    void st.serial.run(async () => {
      for (const up of st.ups.values()) await discard(up);
      for (const dl of st.dls.values()) await dl.fh.close().catch(() => {});
    });
  }

  private state(peer: object): PeerState {
    let st = this.peers.get(peer);
    if (!st) {
      st = { serial: new Serial(), ups: new Map(), dls: new Map() };
      this.peers.set(peer, st);
    }
    return st;
  }

  private async step(msg: ClientMsg, reply: Reply, st: PeerState): Promise<void> {
    switch (msg.t) {
      case 'up.start': {
        const id = String(msg.id);
        const size = Number(msg.size);
        if (st.ups.has(id)) return;
        if (!Number.isSafeInteger(size) || size < 0 || size > MAX_RELAY_UPLOAD) {
          return reply({ t: 'up.err', id, text: 'File is too big to send over the internet (max 2 GB)' });
        }
        const dir = this.opts.receiveDir();
        fs.mkdirSync(dir, { recursive: true });
        const dest = uniquePath(path.join(dir, safeName(String(msg.name))));
        const part = dest + '.part';
        const fh = await fs.promises.open(part, 'w');
        st.ups.set(id, { fh, part, dest, size, got: 0, seq: 0 });
        return;
      }
      case 'up.chunk': {
        const up = st.ups.get(msg.id);
        if (!up) return;
        const bytes = Buffer.from(String(msg.data), 'base64url');
        if (msg.seq !== up.seq || up.got + bytes.length > up.size) {
          st.ups.delete(msg.id);
          await discard(up);
          return reply({ t: 'up.err', id: msg.id, text: 'Transfer got out of sync' });
        }
        await up.fh.write(bytes);
        up.got += bytes.length;
        reply({ t: 'up.ack', id: msg.id, seq: up.seq++ });
        return;
      }
      case 'up.end': {
        const up = st.ups.get(msg.id);
        if (!up) return;
        st.ups.delete(msg.id);
        if (up.got !== up.size) {
          await discard(up);
          return reply({ t: 'up.err', id: msg.id, text: 'File arrived incomplete' });
        }
        await up.fh.close();
        // Another upload may have taken the name meanwhile.
        const dest = fs.existsSync(up.dest) ? uniquePath(up.dest) : up.dest;
        fs.renameSync(up.part, dest);
        this.opts.onReceived(dest);
        reply({ t: 'up.done', id: msg.id, name: path.basename(dest) });
        return;
      }
      case 'up.abort': {
        const up = st.ups.get(msg.id);
        if (!up) return;
        st.ups.delete(msg.id);
        await discard(up);
        return;
      }
      case 'dl.get': {
        const req = String(msg.req);
        const f = this.opts.getShared(String(msg.file));
        if (!f || !fs.existsSync(f.path)) return reply({ t: 'dl.err', req, text: 'File is no longer shared' });
        const fh = await fs.promises.open(f.path, 'r');
        const { size } = await fh.stat();
        if (size > MAX_RELAY_DOWNLOAD) {
          await fh.close();
          return reply({ t: 'dl.err', req, text: 'File is too big to download over the internet (max 512 MB)' });
        }
        const dl: Download = { fh, size, offset: 0, seq: 0, acked: 0, pumping: false, reply };
        st.dls.set(req, dl);
        reply({ t: 'dl.start', req, name: f.name, size });
        void this.pump(req, dl, st);
        return;
      }
      case 'dl.ack': {
        const dl = st.dls.get(msg.req);
        if (!dl) return;
        dl.acked = Math.max(dl.acked, Number(msg.seq) + 1);
        void this.pump(msg.req, dl, st);
        return;
      }
      case 'dl.abort': {
        const dl = st.dls.get(msg.req);
        if (!dl) return;
        st.dls.delete(msg.req);
        await dl.fh.close().catch(() => {});
        return;
      }
    }
  }

  /** Send chunks while fewer than CHUNK_WINDOW are waiting for an ack. */
  private async pump(req: string, dl: Download, st: PeerState): Promise<void> {
    if (dl.pumping) return;
    dl.pumping = true;
    try {
      while (st.dls.get(req) === dl && dl.offset < dl.size && dl.seq - dl.acked < CHUNK_WINDOW) {
        const buf = Buffer.alloc(Math.min(CHUNK_SIZE, dl.size - dl.offset));
        const { bytesRead } = await dl.fh.read(buf, 0, buf.length, dl.offset);
        if (bytesRead <= 0) throw new Error('File changed while sending');
        dl.offset += bytesRead;
        dl.reply({ t: 'dl.chunk', req, seq: dl.seq++, data: buf.subarray(0, bytesRead).toString('base64url') });
      }
      if (st.dls.get(req) === dl && dl.offset >= dl.size) {
        st.dls.delete(req);
        await dl.fh.close();
        dl.reply({ t: 'dl.end', req });
      }
    } catch (e) {
      st.dls.delete(req);
      await dl.fh.close().catch(() => {});
      dl.reply({ t: 'dl.err', req, text: e instanceof Error ? e.message : String(e) });
    } finally {
      dl.pumping = false;
    }
  }
}

async function discard(up: Upload): Promise<void> {
  await up.fh.close().catch(() => {});
  fs.rmSync(up.part, { force: true });
}
