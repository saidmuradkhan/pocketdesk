import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { WebSocket, WebSocketServer } from 'ws';
import type { ClientMsg, ServerMsg, SharedFile } from '../shared/protocol';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

export interface ServerOptions {
  webRoot: string;
  receiveDir: string;
  getToken: () => string;
  /** JSON APIs for local tools (Claude Code hooks, webhooks). Returns the status and body to send. */
  api?: (req: ApiRequest) => Promise<{ status: number; body?: unknown }>;
}

export interface ApiRequest {
  path: string;
  query: URLSearchParams;
  headers: http.IncomingHttpHeaders;
  body: unknown;
  /** The request came from this computer (127.0.0.1 / ::1). */
  local: boolean;
}

const MAX_API_BODY = 1024 * 1024;

async function readJson(req: http.IncomingMessage): Promise<unknown> {
  let size = 0;
  const parts: Buffer[] = [];
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_API_BODY) throw Object.assign(new Error('Body too large'), { status: 413 });
    parts.push(chunk as Buffer);
  }
  const text = Buffer.concat(parts).toString('utf8');
  if (!text.trim()) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw Object.assign(new Error('Body must be JSON'), { status: 400 });
  }
}

const isLoopback = (a?: string) => a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1';

interface Shared extends SharedFile {
  path: string;
}

/**
 * Local network server: serves the phone web app, accepts uploads, serves shared files and runs the
 * WebSocket used for live control. Emits:
 *  - 'message' (msg: ClientMsg, reply: (m: ServerMsg) => void)
 *  - 'connect' (reply) — a phone connected and authenticated
 *  - 'clients' (count)
 *  - 'received' (filePath)
 *  - 'files' — the list of files shared with phones changed
 */
export class LocalServer extends EventEmitter {
  private http: http.Server;
  private wss: WebSocketServer;
  private shared = new Map<string, Shared>();
  port = 0;

  constructor(private opts: ServerOptions) {
    super();
    this.http = http.createServer((req, res) => {
      this.handle(req, res).catch((err) => {
        console.error('[http]', err);
        if (!res.headersSent) res.writeHead(500).end('Server error');
        else res.destroy();
      });
    });
    this.wss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });
    this.http.on('upgrade', (req, socket, head) => {
      const url = new URL(req.url ?? '/', 'http://x');
      if (url.pathname !== '/ws' || !this.checkToken(url.searchParams.get('token'))) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }
      this.wss.handleUpgrade(req, socket, head, (ws) => this.onSocket(ws));
    });
    // Drop phones that went away without closing (screen off, Wi-Fi lost).
    setInterval(() => {
      for (const ws of this.wss.clients) {
        const w = ws as WebSocket & { alive?: boolean };
        if (w.alive === false) {
          ws.terminate();
          continue;
        }
        w.alive = false;
        ws.ping();
      }
    }, 15000).unref();
  }

  /** Listen on the first free port starting at `preferred`. */
  async listen(preferred: number): Promise<number> {
    for (let port = preferred; port < preferred + 20; port++) {
      const ok = await new Promise<boolean>((resolve, reject) => {
        const onErr = (e: NodeJS.ErrnoException) => {
          this.http.off('listening', onOk);
          if (e.code === 'EADDRINUSE') resolve(false);
          else reject(e);
        };
        const onOk = () => {
          this.http.off('error', onErr);
          resolve(true);
        };
        this.http.once('error', onErr);
        this.http.once('listening', onOk);
        this.http.listen(port, '0.0.0.0');
      });
      if (ok) {
        this.port = port;
        return port;
      }
    }
    throw new Error('No free port found');
  }

  get clientCount(): number {
    return this.wss.clients.size;
  }

  broadcast(msg: ServerMsg): void {
    const data = JSON.stringify(msg);
    for (const ws of this.wss.clients) if (ws.readyState === WebSocket.OPEN) ws.send(data);
  }

  /** Close every phone connection (used after the pairing code changes). */
  disconnectAll(): void {
    for (const ws of this.wss.clients) ws.close(4001, 'Pairing code changed');
  }

  // ----- shared files (PC → phone) -----
  addShared(filePath: string): SharedFile | null {
    try {
      const st = fs.statSync(filePath);
      if (!st.isFile()) return null;
      const f: Shared = {
        id: crypto.randomBytes(16).toString('base64url'),
        name: path.basename(filePath),
        size: st.size,
        path: filePath,
      };
      this.shared.set(f.id, f);
      this.emit('files');
      return f;
    } catch {
      return null;
    }
  }
  removeShared(id: string): void {
    this.shared.delete(id);
    this.emit('files');
  }
  getShared(id: string): { path: string; name: string } | undefined {
    return this.shared.get(id);
  }
  sharedList(): SharedFile[] {
    return [...this.shared.values()].map(({ id, name, size }) => ({ id, name, size }));
  }

  // ----- internals -----
  private checkToken(given: string | null | undefined): boolean {
    if (!given) return false;
    const a = Buffer.from(given);
    const b = Buffer.from(this.opts.getToken());
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  private onSocket(ws: WebSocket): void {
    const w = ws as WebSocket & { alive?: boolean };
    w.alive = true;
    ws.on('pong', () => (w.alive = true));
    const reply = (m: ServerMsg) => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify(m));
    ws.on('message', (data) => {
      let msg: ClientMsg;
      try {
        msg = JSON.parse(data.toString());
      } catch {
        return;
      }
      if (msg && typeof msg === 'object' && typeof msg.t === 'string') this.emit('message', msg, reply, ws);
    });
    ws.on('close', () => {
      this.emit('disconnect', ws);
      this.emit('clients', this.clientCount);
    });
    this.emit('connect', reply, ws);
    this.emit('clients', this.clientCount);
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://x');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');

    if (this.opts.api && req.method === 'POST' && (url.pathname.startsWith('/api/ai/') || url.pathname === '/api/push')) {
      let out: { status: number; body?: unknown };
      try {
        const body = await readJson(req);
        out = await this.opts.api({ path: url.pathname, query: url.searchParams, headers: req.headers, body, local: isLoopback(req.socket.remoteAddress) });
      } catch (e) {
        const status = (e as { status?: number }).status ?? 500;
        out = { status, body: { error: e instanceof Error ? e.message : String(e) } };
      }
      if (res.destroyed) return;
      if (out.body === undefined) return void res.writeHead(out.status).end();
      res.writeHead(out.status, { 'Content-Type': 'application/json' }).end(JSON.stringify(out.body));
      return;
    }

    if (url.pathname === '/api/upload' && req.method === 'POST') {
      if (!this.checkToken(req.headers['x-token'] as string)) return void res.writeHead(401).end();
      const name = safeName(url.searchParams.get('name') ?? 'file');
      fs.mkdirSync(this.opts.receiveDir, { recursive: true });
      const dest = uniquePath(path.join(this.opts.receiveDir, name));
      const part = dest + '.part';
      try {
        await pipeline(req, fs.createWriteStream(part));
        fs.renameSync(part, dest);
      } catch (e) {
        fs.rmSync(part, { force: true });
        throw e;
      }
      this.emit('received', dest);
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ name: path.basename(dest) }));
      return;
    }

    if (url.pathname.startsWith('/dl/') && req.method === 'GET') {
      // The id is an unguessable 128-bit capability only ever sent over the authenticated socket.
      const f = this.shared.get(url.pathname.slice(4));
      if (!f || !fs.existsSync(f.path)) return void res.writeHead(404).end('Not found');
      const st = fs.statSync(f.path);
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': st.size,
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(f.name)}`,
        'Cache-Control': 'no-store',
      });
      await pipeline(fs.createReadStream(f.path), res);
      return;
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') return void res.writeHead(405).end();

    // Static phone app (single-page: unknown paths fall back to index.html).
    const root = path.resolve(this.opts.webRoot);
    let file = path.resolve(root, '.' + decodeURIComponent(url.pathname));
    if (!file.startsWith(root + path.sep) && file !== root) return void res.writeHead(403).end();
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(root, 'index.html');
    const ext = path.extname(file);
    res.writeHead(200, {
      'Content-Type': MIME[ext] ?? 'application/octet-stream',
      // Vite puts content-hashed bundles in /assets/; everything else must revalidate.
      'Cache-Control': url.pathname.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
    });
    if (req.method === 'HEAD') return void res.end();
    await pipeline(fs.createReadStream(file), res);
  }
}

export function safeName(name: string): string {
  const base = path.basename(name.replace(/\\/g, '/'));
  const clean = base.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/^\.+/, '').slice(0, 180).trim();
  return clean || 'file';
}

export function uniquePath(p: string): string {
  if (!fs.existsSync(p)) return p;
  const { dir, name, ext } = path.parse(p);
  for (let i = 1; ; i++) {
    const candidate = path.join(dir, `${name} (${i})${ext}`);
    if (!fs.existsSync(candidate)) return candidate;
  }
}
