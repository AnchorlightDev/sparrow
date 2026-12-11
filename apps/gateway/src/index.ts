import { WebSocketServer, WebSocket } from "ws";
import { desc, eq } from "drizzle-orm";
import { db, messages, users } from "@sparrow/db";
import { verifyToken } from "@sparrow/shared/token";
import type { ClientMessage, ServerMessage, PresenceEntry, ChatMessage } from "@sparrow/shared";

// Realtime gateway: verify the signed token issued by the API, track presence,
// persist messages to Postgres, and replay recent history from the database on
// join. Standalone service behind a clean protocol so it can be re-implemented
// later without touching the API or clients.

const PORT = Number(process.env.GATEWAY_PORT ?? 3002);
const SECRET = process.env.GATEWAY_TOKEN_SECRET ?? "dev-secret";
const HISTORY_LIMIT = 50;

interface Session {
  socket: WebSocket;
  userId: string;
  displayName: string;
}

const sessions = new Map<WebSocket, Session>();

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

async function loadHistory(): Promise<ChatMessage[]> {
  const rows = await db
    .select({
      id: messages.id,
      channelId: messages.channelId,
      authorId: messages.authorId,
      content: messages.content,
      createdAt: messages.createdAt,
      authorName: users.displayName
    })
    .from(messages)
    .innerJoin(users, eq(messages.authorId, users.id))
    .orderBy(desc(messages.createdAt))
    .limit(HISTORY_LIMIT);
  return rows.reverse().map((r) => ({
    id: r.id,
    channelId: r.channelId,
    authorId: r.authorId,
    authorName: r.authorName,
    content: r.content,
    createdAt: r.createdAt.toISOString()
  }));
}

const wss = new WebSocketServer({ port: PORT, host: "0.0.0.0" });

wss.on("connection", (socket) => {
  socket.on("message", async (raw) => {
    let msg: ClientMessage;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      send(socket, { type: "error", reason: "invalid json" });
      return;
    }

    if (msg.type === "auth") {
      const payload = verifyToken(msg.token, SECRET);
      if (!payload) {
        send(socket, { type: "auth.error", reason: "invalid or expired token" });
        return;
      }
      sessions.set(socket, { socket, userId: payload.userId, displayName: payload.displayName });
      send(socket, { type: "auth.ok", userId: payload.userId, displayName: payload.displayName });
      try {
        send(socket, { type: "history", messages: await loadHistory() });
      } catch (err) {
        console.error("[sparrow] history load failed", err);
      }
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
      try {
        const [row] = await db
          .insert(messages)
          .values({ channelId: msg.channelId, authorId: session.userId, content: msg.content })
          .returning();
        if (!row) return;
        broadcast({
          type: "message.new",
          message: {
            id: row.id,
            channelId: row.channelId,
            authorId: row.authorId,
            authorName: session.displayName,
            content: row.content,
            createdAt: row.createdAt.toISOString()
          }
        });
      } catch (err) {
        console.error("[sparrow] failed to save message", err);
        send(socket, { type: "error", reason: "could not send message" });
      }
    }
  });

  socket.on("close", () => {
    if (sessions.delete(socket)) broadcastPresence();
  });
});

console.log(`[sparrow] gateway listening on ws://0.0.0.0:${PORT}`);
