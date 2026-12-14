import { WebSocketServer, WebSocket } from "ws";
import { and, desc, eq, isNull, inArray } from "drizzle-orm";
import { db, messages, users, messageReactions, channels, blockedWords, workspaces } from "@sparrow/db";
import { verifyToken } from "@sparrow/shared/token";
import type { ClientMessage, ServerMessage, PresenceEntry, ChatMessage, ReactionCount } from "@sparrow/shared";
import { containsBlockedWord, joinMessage } from "@sparrow/shared";

// Realtime gateway: verify the signed token from the API, track presence and
// the channel each client is viewing, persist messages to Postgres, and deliver
// history and live messages per channel.

const PORT = Number(process.env.GATEWAY_PORT ?? 3002);
const SECRET = process.env.GATEWAY_TOKEN_SECRET ?? "dev-secret";
const HISTORY_LIMIT = 50;

// Never let a stray DB error or rejected promise crash the gateway and drop
// every client into a reconnect loop.
process.on("unhandledRejection", (err) => console.error("[sparrow] unhandledRejection", err));
process.on("uncaughtException", (err) => console.error("[sparrow] uncaughtException", err));

interface Session {
  socket: WebSocket;
  userId: string;
  displayName: string;
  role: string;
  channelId: string | null;
}

const sessions = new Map<WebSocket, Session>();
const lastSend = new Map<string, number>();

let bannedWordCache: string[] = [];
let rulesUpdatedAtCache = 0;
let rulesExistCache = false;
async function refreshBannedWords(): Promise<void> {
  try { const rows = await db.select({ word: blockedWords.word }).from(blockedWords); bannedWordCache = rows.map((r) => r.word); }
  catch (err) { console.error("[sparrow] word list refresh failed", err); }
  try {
    const [ws] = await db.select({ rules: workspaces.rules, rulesUpdatedAt: workspaces.rulesUpdatedAt }).from(workspaces).where(eq(workspaces.slug, "main")).limit(1);
    rulesExistCache = !!(ws?.rules && ws.rules.trim());
    rulesUpdatedAtCache = ws?.rulesUpdatedAt ? ws.rulesUpdatedAt.getTime() : 0;
  } catch (err) { console.error("[sparrow] rules refresh failed", err); }
}
void refreshBannedWords();
setInterval(() => void refreshBannedWords(), 20000);

function send(socket: WebSocket, msg: ServerMessage) {
  if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(msg));
}

function broadcast(msg: ServerMessage) {
  for (const { socket } of sessions.values()) send(socket, msg);
}

async function maybeWelcome(userId: string, displayName: string): Promise<void> {
  try {
    const [u] = await db.select({ welcomedAt: users.welcomedAt }).from(users).where(eq(users.id, userId)).limit(1);
    if (u && !u.welcomedAt) await welcomeNewUser(userId, displayName);
  } catch (err) {
    console.error("[sparrow] welcome check failed", err);
  }
}

async function welcomeNewUser(userId: string, displayName: string): Promise<void> {
  try {
    await db.update(users).set({ welcomedAt: new Date() }).where(eq(users.id, userId));
    const [gen] = await db.select({ id: channels.id }).from(channels).where(eq(channels.name, "general")).limit(1);
    if (!gen) return;
    const [row] = await db.insert(messages).values({ channelId: gen.id, authorId: userId, content: joinMessage(displayName), system: true }).returning();
    if (!row) return;
    broadcastToChannel(gen.id, {
      type: "message.new",
      message: { id: row.id, channelId: gen.id, authorId: userId, authorName: displayName, content: row.content, createdAt: row.createdAt.toISOString(), system: true }
    });
    for (const other of sessions.values()) {
      if (other.channelId !== gen.id) send(other.socket, { type: "channel.activity", channelId: gen.id });
    }
  } catch (err) {
    console.error("[sparrow] welcome message failed", err);
  }
}

function broadcastToChannel(channelId: string, msg: ServerMessage) {
  for (const session of sessions.values()) {
    if (session.channelId === channelId) send(session.socket, msg);
  }
}

function presenceList(): PresenceEntry[] {
  const seen = new Map<string, PresenceEntry>();
  for (const s of sessions.values()) seen.set(s.userId, { userId: s.userId, displayName: s.displayName });
  return [...seen.values()];
}

function broadcastPresence() {
  broadcast({ type: "presence.update", online: presenceList() });
}

async function reactionsFor(messageId: string): Promise<ReactionCount[]> {
  const rows = await db.select({ emoji: messageReactions.emoji, userId: messageReactions.userId }).from(messageReactions).where(eq(messageReactions.messageId, messageId));
  const by = new Map<string, string[]>();
  for (const r of rows) { if (!by.has(r.emoji)) by.set(r.emoji, []); by.get(r.emoji)!.push(r.userId); }
  return [...by.entries()].map(([emoji, userIds]) => ({ emoji, count: userIds.length, userIds }));
}

async function loadHistory(channelId: string): Promise<ChatMessage[]> {
  const rows = await db
    .select({
      id: messages.id,
      channelId: messages.channelId,
      authorId: messages.authorId,
      content: messages.content,
      createdAt: messages.createdAt,
      editedAt: messages.editedAt,
      pinnedAt: messages.pinnedAt,
      system: messages.system,
      authorName: users.displayName
    })
    .from(messages)
    .innerJoin(users, eq(messages.authorId, users.id))
    .where(and(eq(messages.channelId, channelId), isNull(messages.deletedAt)))
    .orderBy(desc(messages.createdAt))
    .limit(HISTORY_LIMIT);
  const ids = rows.map((r) => r.id);
  const reacts = ids.length
    ? await db.select({ messageId: messageReactions.messageId, emoji: messageReactions.emoji, userId: messageReactions.userId }).from(messageReactions).where(inArray(messageReactions.messageId, ids))
    : [];
  const byMsg = new Map<string, Map<string, string[]>>();
  for (const r of reacts) {
    if (!byMsg.has(r.messageId)) byMsg.set(r.messageId, new Map());
    const em = byMsg.get(r.messageId)!;
    if (!em.has(r.emoji)) em.set(r.emoji, []);
    em.get(r.emoji)!.push(r.userId);
  }
  const toReactions = (m?: Map<string, string[]>): ReactionCount[] => m ? [...m.entries()].map(([emoji, userIds]) => ({ emoji, count: userIds.length, userIds })) : [];
  return rows.reverse().map((r) => ({
    id: r.id,
    channelId: r.channelId,
    authorId: r.authorId,
    authorName: r.authorName,
    content: r.content,
    createdAt: r.createdAt.toISOString(),
    editedAt: r.editedAt ? r.editedAt.toISOString() : null,
    pinned: !!r.pinnedAt,
    system: !!r.system,
    reactions: toReactions(byMsg.get(r.id))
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
    try {

    if (msg.type === "auth") {
      const payload = verifyToken(msg.token, SECRET);
      if (!payload) {
        send(socket, { type: "auth.error", reason: "invalid or expired token" });
        return;
      }
      const [u] = await db.select({ displayName: users.displayName, role: users.role, banned: users.banned }).from(users).where(eq(users.id, payload.userId));
      if (!u) { send(socket, { type: "auth.error", reason: "account not found" }); return; }
      if (u.banned) { send(socket, { type: "auth.error", reason: "this account has been suspended" }); return; }
      sessions.set(socket, { socket, userId: payload.userId, displayName: u.displayName, role: u.role, channelId: null });
      send(socket, { type: "auth.ok", userId: payload.userId, displayName: u.displayName });
      broadcastPresence();
      void maybeWelcome(payload.userId, u.displayName);
      return;
    }

    const session = sessions.get(socket);
    if (!session) {
      send(socket, { type: "error", reason: "not authenticated" });
      return;
    }

    if (msg.type === "channel.join") {
      try {
        const [ch] = await db.select({ visibility: channels.visibility }).from(channels).where(eq(channels.id, msg.channelId));
        if (ch && ch.visibility === "staff" && session.role !== "admin" && session.role !== "moderator") {
          send(socket, { type: "error", reason: "this channel is staff only" });
          return;
        }
        session.channelId = msg.channelId;
        send(socket, { type: "history", channelId: msg.channelId, messages: await loadHistory(msg.channelId) });
      } catch (err) {
        console.error("[sparrow] history load failed", err);
      }
      return;
    }

    if (msg.type === "typing") {
      for (const other of sessions.values()) {
        if (other.socket !== socket && other.channelId === msg.channelId) {
          send(other.socket, { type: "typing", channelId: msg.channelId, userId: session.userId, displayName: session.displayName });
        }
      }
      return;
    }

    if (msg.type === "presence.ping") {
      send(socket, { type: "presence.update", online: presenceList() });
      return;
    }

    if (msg.type === "message.delete") {
      try {
        const [m] = await db.select({ authorId: messages.authorId }).from(messages).where(eq(messages.id, msg.messageId));
        if (!m) return;
        if (session.role !== "admin" && session.role !== "moderator" && m.authorId !== session.userId) { send(socket, { type: "error", reason: "you can only delete your own messages" }); return; }
        await db.update(messages).set({ deletedAt: new Date() }).where(eq(messages.id, msg.messageId));
        broadcastToChannel(msg.channelId, { type: "message.deleted", channelId: msg.channelId, messageId: msg.messageId });
      } catch (err) {
        console.error("[sparrow] failed to delete message", err);
      }
      return;
    }

    if (msg.type === "message.edit") {
      const content = (msg.content ?? "").trim();
      if (!content) return;
      try {
        const [m] = await db.select({ authorId: messages.authorId, deletedAt: messages.deletedAt }).from(messages).where(eq(messages.id, msg.messageId));
        if (!m || m.deletedAt) return;
        if (m.authorId !== session.userId) { send(socket, { type: "error", reason: "you can only edit your own messages" }); return; }
        const editedAt = new Date();
        await db.update(messages).set({ content, editedAt }).where(eq(messages.id, msg.messageId));
        broadcastToChannel(msg.channelId, { type: "message.edited", channelId: msg.channelId, messageId: msg.messageId, content, editedAt: editedAt.toISOString() });
      } catch (err) {
        console.error("[sparrow] failed to edit message", err);
      }
      return;
    }

    if (msg.type === "message.pin") {
      if (session.role !== "admin" && session.role !== "moderator") { send(socket, { type: "error", reason: "only staff can pin messages" }); return; }
      try {
        await db.update(messages).set({ pinnedAt: msg.pinned ? new Date() : null }).where(eq(messages.id, msg.messageId));
        broadcastToChannel(msg.channelId, { type: "message.pinned", channelId: msg.channelId, messageId: msg.messageId, pinned: msg.pinned });
      } catch (err) { console.error("[sparrow] pin failed", err); }
      return;
    }

    if (msg.type === "message.react") {
      const emoji = (msg.emoji ?? "").trim();
      if (!emoji || emoji.length > 16) return;
      try {
        const [m] = await db.select({ id: messages.id, deletedAt: messages.deletedAt }).from(messages).where(eq(messages.id, msg.messageId));
        if (!m || m.deletedAt) return;
        const [existing] = await db.select({ id: messageReactions.id }).from(messageReactions)
          .where(and(eq(messageReactions.messageId, msg.messageId), eq(messageReactions.userId, session.userId), eq(messageReactions.emoji, emoji)));
        if (existing) await db.delete(messageReactions).where(eq(messageReactions.id, existing.id));
        else await db.insert(messageReactions).values({ messageId: msg.messageId, userId: session.userId, emoji });
        broadcastToChannel(msg.channelId, { type: "message.reactions", channelId: msg.channelId, messageId: msg.messageId, reactions: await reactionsFor(msg.messageId) });
      } catch (err) {
        console.error("[sparrow] react failed", err);
      }
      return;
    }

    if (msg.type === "message.send") {
      const [u] = await db.select({ banned: users.banned, mutedUntil: users.mutedUntil, emailVerified: users.emailVerified, rulesAcceptedAt: users.rulesAcceptedAt }).from(users).where(eq(users.id, session.userId));
      if (u?.banned) { send(socket, { type: "error", reason: "your account has been suspended" }); socket.close(); return; }
      if (!u?.emailVerified) { send(socket, { type: "error", reason: "please verify your email before sending messages" }); return; }
      if (rulesExistCache && (!u?.rulesAcceptedAt || u.rulesAcceptedAt.getTime() < rulesUpdatedAtCache)) { send(socket, { type: "error", reason: "please accept the community rules before posting" }); return; }
      if (u?.mutedUntil && u.mutedUntil.getTime() > Date.now()) { send(socket, { type: "error", reason: "you are currently muted and cannot send messages" }); return; }
      if (containsBlockedWord(msg.content, bannedWordCache)) { send(socket, { type: "error", reason: "your message contains a word that is not allowed here" }); return; }
      if (session.role !== "admin" && session.role !== "moderator") {
        const [ch] = await db.select({ slow: channels.slowModeSeconds, kind: channels.kind }).from(channels).where(eq(channels.id, msg.channelId));
        if (ch?.kind === "announcement") { send(socket, { type: "error", reason: "this is an announcement channel, only staff can post" }); return; }
        const slow = ch?.slow ?? 0;
        if (slow > 0) {
          const key = session.userId + ":" + msg.channelId;
          const waitMs = slow * 1000 - (Date.now() - (lastSend.get(key) ?? 0));
          if (waitMs > 0) { send(socket, { type: "error", reason: `slow mode is on, wait ${Math.ceil(waitMs / 1000)}s` }); return; }
          lastSend.set(key, Date.now());
        }
      }
      try {
        const [row] = await db
          .insert(messages)
          .values({ channelId: msg.channelId, authorId: session.userId, content: msg.content })
          .returning();
        if (!row) return;
        broadcastToChannel(row.channelId, {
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
        for (const other of sessions.values()) {
          if (other.channelId !== row.channelId) send(other.socket, { type: "channel.activity", channelId: row.channelId });
        }
      } catch (err) {
        console.error("[sparrow] failed to save message", err);
        send(socket, { type: "error", reason: "could not send message" });
      }
    }
    } catch (handlerErr) {
      console.error("[sparrow] message handler error", handlerErr);
      try { send(socket, { type: "error", reason: "something went wrong" }); } catch { /* ignore */ }
    }
  });

  socket.on("close", () => {
    if (sessions.delete(socket)) broadcastPresence();
  });
});

console.log(`[sparrow] gateway listening on ws://0.0.0.0:${PORT}`);
