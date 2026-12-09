import type { IncomingMessage } from 'node:http';
import type { Server as HttpServer } from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';
import { hashToken, parseSessionCookie } from './crypto.ts';
import { db } from './db.ts';

interface ClientMeta {
  ws: WebSocket;
  organizationId: string | null;
  userId: string | null;
}

const clients = new Set<ClientMeta>();
let wss: WebSocketServer | null = null;

export function attachWebSocketServer(httpServer: HttpServer): void {
  wss = new WebSocketServer({ noServer: true });

  httpServer.on('upgrade', (request: IncomingMessage, socket, head) => {
    const reqUrl = request.url || '/';
    // Only handle /ws upgrades; leave any other paths alone
    if (!reqUrl.startsWith('/ws')) {
      return;
    }
    wss?.handleUpgrade(request, socket, head, (ws) => {
      wss?.emit('connection', ws, request);
    });
  });

  wss.on('connection', async (ws: WebSocket, request: IncomingMessage) => {
    const meta: ClientMeta = { ws, organizationId: null, userId: null };
    clients.add(meta);

    try {
      const urlObj = new URL(request.url || '/ws', 'http://localhost');
      const queryToken = urlObj.searchParams.get('token');
      const cookieToken = parseSessionCookie(request.headers.cookie, 'glide_session');
      const token = queryToken || cookieToken;
      if (token) {
        const user = await db.findSessionUser(hashToken(token));
        if (user) {
          meta.organizationId = user.organization_id;
          meta.userId = user.id;
          ws.send(JSON.stringify({ event: 'ws:connected', payload: { organizationId: user.organization_id } }));
        } else {
          ws.send(JSON.stringify({ event: 'ws:unauthenticated', payload: { reason: 'Invalid or expired session' } }));
        }
      } else {
        ws.send(JSON.stringify({ event: 'ws:unauthenticated', payload: { reason: 'Authentication token required' } }));
      }
    } catch {
      ws.send(JSON.stringify({ event: 'ws:unauthenticated', payload: { reason: 'WebSocket auth error' } }));
    }

    ws.on('message', async (raw) => {
      try {
        const msg = JSON.parse(raw.toString()) as { type?: string; token?: string };
        if (msg.type === 'auth' && msg.token) {
          const user = await db.findSessionUser(hashToken(msg.token));
          if (user) {
            meta.organizationId = user.organization_id;
            meta.userId = user.id;
            ws.send(JSON.stringify({ event: 'ws:connected', payload: { organizationId: user.organization_id } }));
          } else {
            ws.send(JSON.stringify({ event: 'ws:unauthenticated', payload: { reason: 'Invalid session token' } }));
            ws.send(JSON.stringify({ event: 'ws:error', payload: { message: 'Invalid session token' } }));
          }
        } else if (msg.type === 'ping') {
          ws.send(JSON.stringify({ event: 'pong', payload: { ts: Date.now() } }));
        }
      } catch {
        // Ignore malformed frames
      }
    });

    ws.on('close', () => {
      clients.delete(meta);
    });

    ws.on('error', () => {
      clients.delete(meta);
    });
  });
}

type BroadcastListener = (organizationId: string, event: string, payload: unknown) => void;
const broadcastListeners = new Set<BroadcastListener>();

export function registerBroadcastListener(listener: BroadcastListener): () => void {
  broadcastListeners.add(listener);
  return () => broadcastListeners.delete(listener);
}

export function broadcastToOrg(organizationId: string, event: string, payload: unknown): void {
  for (const listener of broadcastListeners) {
    try {
      listener(organizationId, event, payload);
    } catch {
      // Ignore cache hook errors
    }
  }
  const frame = JSON.stringify({ event, payload, timestamp: new Date().toISOString() });
  for (const client of clients) {
    if (client.organizationId === organizationId && client.ws.readyState === WebSocket.OPEN) {
      try {
        client.ws.send(frame);
      } catch {
        // Ignore send errors on closing sockets
      }
    }
  }
}

export function getConnectedClientCount(organizationId?: string): number {
  let count = 0;
  for (const client of clients) {
    if (client.ws.readyState === WebSocket.OPEN) {
      if (!organizationId || client.organizationId === organizationId) count++;
    }
  }
  return count;
}
