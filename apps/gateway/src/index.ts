import { WebSocketServer, WebSocket } from "ws";
import { randomUUID } from "node:crypto";
import type { ClientMessage, ServerMessage, PresenceEntry, ChatMessage } from "@sparrow/shared";

// In-memory realtime gateway for the scaffold: authenticate, track presence,
// broadcast messages, and replay a short recent-history buffer to anyone who
// joins. Durable history (surviving restarts) comes with the Postgres wiring;
// this is deliberately a standalone service so it can be re-implemented later
// without touching the API or clients.

const PORT = Number(process.env.GATEWAY_PORT ?? 3002);
const HISTORY_LIMIT = 50;

interface Session {
  socket: WebSocket;
  userId: string;
  displayName: string;
}

const sessions = new Map<WebSocket, Session>();
const recent: ChatMessage[] = [];

function send(socket: WebSocket, msg: ServerMessage) {
  if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(msg));
}

function broadcast(msg: ServerMessage) {
  for (const { socket } of sessions.values()) send(socket, msg);
}

function presenceList(): PresenceEntry[] {
  return [...sessions.values()].map((s) => ({ userId: s.userId, displayName: s.displayName }));
}

function broadcastPresence() {
  broadcast({ type: "presence.update", online: presenceList() });
}

// Scaffold auth: the token is "userId:displayName". Replace with a real
// signed token issued by the API once auth lands.
function parseToken(token: string): { userId: string; displayName: string } | null {
  const [userId, displayName] = token.split(":");
  if (!userId) return null;
  return { userId, displayName: displayName || userId };
}

const wss = new WebSocketServer({ port: PORT, host: "0.0.0.0" });

wss.on("connection", (socket) => {
  socket.on("message", (raw) => {
    let msg: ClientMessage;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      send(socket, { type: "error", reason: "invalid json" });
      return;
    }

    if (msg.type === "auth") {
      const parsed = parseToken(msg.token);
      if (!parsed) {
        send(socket, { type: "auth.error", reason: "invalid token" });
        return;
      }
      sessions.set(socket, { socket, ...parsed });
      send(socket, { type: "auth.ok", userId: parsed.userId, displayName: parsed.displayName });
      send(socket, { type: "history", messages: recent });
      broadcastPresence();
      return;
    }

    const session = sessions.get(socket);
    if (!session) {
      send(socket, { type: "error", reason: "not authenticated" });
      return;
    }

    if (msg.type === "presence.ping") {
      send(socket, { type: "presence.update", online: presenceList() });
      return;
    }

    if (msg.type === "message.send") {
      const message: ChatMessage = {
        id: randomUUID(),
        channelId: msg.channelId,
        authorId: session.userId,
        authorName: session.displayName,
        content: msg.content,
        createdAt: new Date().toISOString()
      };
      recent.push(message);
      if (recent.length > HISTORY_LIMIT) recent.shift();
      broadcast({ type: "message.new", message });
    }
  });

  socket.on("close", () => {
    if (sessions.delete(socket)) broadcastPresence();
  });
});

console.log(`[sparrow] gateway listening on ws://0.0.0.0:${PORT}`);
