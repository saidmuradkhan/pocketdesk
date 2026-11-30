// PocketDesk relay: lets a phone reach its computer from anywhere.
//
//  - Serves the phone web app over HTTPS (static assets from dist/web).
//  - /ws/<room>?role=host|client joins a room. One Durable Object per room forwards frames
//    between the PC (host) and its phones (clients).
//
// Everything forwarded is end-to-end encrypted by the apps (see src/shared/e2e.ts); the relay
// never sees the pairing token or any message content. It only knows the room id (a hash).
import { DurableObject } from 'cloudflare:workers';

export interface Env {
  ROOMS: DurableObjectNamespace<Room>;
  ASSETS: Fetcher;
}

const MAX_CLIENTS = 8;
const MAX_FRAME = 1024 * 1024; // keep in sync with RELAY_MAX_FRAME
const ROOM_PATH = /^\/ws\/([0-9a-f]{32})$/;

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    const m = url.pathname.match(ROOM_PATH);
    if (m) {
      if (req.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
        return new Response('Expected a WebSocket', { status: 426 });
      }
      const role = url.searchParams.get('role');
      if (role !== 'host' && role !== 'client') return new Response('Bad role', { status: 400 });
      return env.ROOMS.get(env.ROOMS.idFromName(m[1])).fetch(req);
    }
    if (url.pathname === '/health') return new Response('ok');
    return env.ASSETS.fetch(req);
  },
} satisfies ExportedHandler<Env>;

type Attachment = { role: 'host' } | { role: 'client'; id: string };

export class Room extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Answered by Cloudflare without waking the object: free keep-alives.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  async fetch(req: Request): Promise<Response> {
    const role = new URL(req.url).searchParams.get('role');
    const { 0: client, 1: server } = new WebSocketPair();

    if (role === 'host') {
      // A PC that reconnects replaces its stale connection.
      for (const old of this.ctx.getWebSockets('host')) safeClose(old, 4000, 'Replaced by a new connection');
      this.ctx.acceptWebSocket(server, ['host']);
      server.serializeAttachment({ role: 'host' } satisfies Attachment);
      server.send(JSON.stringify({ sys: 'clients', ids: this.clientIds() }));
      this.toClients(JSON.stringify({ sys: 'host', on: true }));
    } else {
      if (this.ctx.getWebSockets('client').length >= MAX_CLIENTS) {
        return new Response('Too many phones in this room', { status: 429 });
      }
      const id = crypto.randomUUID().replace(/-/g, '').slice(0, 12);
      this.ctx.acceptWebSocket(server, ['client', `c:${id}`]);
      server.serializeAttachment({ role: 'client', id } satisfies Attachment);
      const host = this.host();
      server.send(JSON.stringify({ sys: 'host', on: !!host }));
      host?.send(JSON.stringify({ sys: 'open', id }));
    }
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, msg: string | ArrayBuffer): Promise<void> {
    if (typeof msg !== 'string') return;
    if (msg.length > MAX_FRAME) return safeClose(ws, 1009, 'Message too big');
    const a = ws.deserializeAttachment() as Attachment;

    if (a.role === 'client') {
      this.host()?.send(`m:${a.id}:${msg}`);
      return;
    }
    // From the host: "<clientId>:<payload>" or "*:<payload>".
    const colon = msg.indexOf(':');
    if (colon < 1) return;
    const target = msg.slice(0, colon);
    const payload = msg.slice(colon + 1);
    if (target === '*') this.toClients(payload);
    else for (const c of this.ctx.getWebSockets(`c:${target}`)) trySend(c, payload);
  }

  async webSocketClose(ws: WebSocket, code: number): Promise<void> {
    this.onGone(ws);
    safeClose(ws, code === 1005 || code === 1006 ? 1000 : code, 'Closed');
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    this.onGone(ws);
  }

  private onGone(ws: WebSocket): void {
    const a = ws.deserializeAttachment() as Attachment | null;
    if (!a) return;
    if (a.role === 'client') {
      this.host()?.send(JSON.stringify({ sys: 'close', id: a.id }));
    } else if (!this.ctx.getWebSockets('host').some((h) => h !== ws)) {
      this.toClients(JSON.stringify({ sys: 'host', on: false }));
    }
  }

  private host(): WebSocket | undefined {
    return this.ctx.getWebSockets('host').find((w) => w.readyState === WebSocket.OPEN);
  }

  private clientIds(): string[] {
    const ids: string[] = [];
    for (const w of this.ctx.getWebSockets('client')) {
      const a = w.deserializeAttachment() as Attachment;
      if (a.role === 'client') ids.push(a.id);
    }
    return ids;
  }

  private toClients(data: string): void {
    for (const c of this.ctx.getWebSockets('client')) trySend(c, data);
  }
}

function trySend(ws: WebSocket, data: string): void {
  try {
    ws.send(data);
  } catch {
    /* socket already closing */
  }
}

function safeClose(ws: WebSocket, code: number, reason: string): void {
  try {
    ws.close(code, reason);
  } catch {
    /* already closed */
  }
}
