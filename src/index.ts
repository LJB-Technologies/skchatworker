import { DurableObject } from "cloudflare:workers";

export interface Env {
  ROOMS: DurableObjectNamespace<ChatRoomDO>;
}

type IncomingPayload = {
  sender?: unknown;
  skid?: unknown;
  text?: unknown;
  pfp?: unknown;
};

function sanitizePfp(raw: unknown): string {
  if (typeof raw !== "string") return "";
  // Keep data URLs reasonably small so WebSocket frames don't bloat
  if (raw.startsWith("data:image/") && raw.length <= 45_000) {
    return raw;
  }
  return "";
}

export class ChatRoomDO extends DurableObject<Env> {
  async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return new Response("Expected WebSocket", { status: 426 });
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);

    // Hibernation API: keeps the socket open while idle without billing active duration
    this.ctx.acceptWebSocket(server);

    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message !== "string") return;

    let parsed: IncomingPayload;
    try {
      parsed = JSON.parse(message) as IncomingPayload;
    } catch {
      return;
    }

    const text = String(parsed.text ?? "").trim().slice(0, 220);
    if (!text) return;

    const event = JSON.stringify({
      type: "message",
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      sender: String(parsed.sender ?? "Player").trim().slice(0, 40) || "Player",
      skid: String(parsed.skid ?? "").slice(0, 64),
      text,
      pfp: sanitizePfp(parsed.pfp),
      ts: Date.now(),
    });

    for (const peer of this.ctx.getWebSockets()) {
      try {
        peer.send(event);
      } catch {
        // Ignore closed/stale sockets
      }
    }
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string, wasClean: boolean): Promise<void> {
    ws.close(code, reason);
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    try {
      ws.close(1011, "WebSocket error");
    } catch {
      // Ignore
    }
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const match = url.pathname.match(/^\/room\/([A-Za-z0-9_.-]{1,128})$/);
    if (!match) {
      return new Response("Not found", { status: 404 });
    }

    const roomId = match[1];
    const id = env.ROOMS.idFromName(roomId);
    const stub = env.ROOMS.get(id);
    return stub.fetch(request);
  },
};
