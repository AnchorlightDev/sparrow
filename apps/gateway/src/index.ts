import { createServer } from "node:http";
import { WebSocketServer, WebSocket } from "ws";
import { and, eq, gt, inArray, isNull, ne, sql } from "drizzle-orm";
import {
  db, client, apps, appSettings, attachments, auditLog, blockedWords, blocks, channels, eventReplies, events, memberships, messageReactions, messages, nestEmojis, polls, pollVotes, readStates, reports, sessions as signIns, users, workspaces,
  groupReactions, loadAccess, loadMessage, loadMessages, loadPoll, notifyPeople, peopleToNotify, peopleToPing, threadSummary, type Access, type Notice
} from "@sparrow/db";
import { tokenSecret, verifyToken } from "@sparrow/shared/token";
import type { AutoMod, BusEvent, ClientMessage, PresenceEntry, PresenceStatus, ServerMessage, SystemList } from "@sparrow/shared";
import {
  BUS_CHANNEL, MAX_ATTACHMENTS, MAX_POLL_QUESTION, isAviaryStaff, isPremium, messageTooLong, PRESENCE_STATUSES,
  AUTOMOD_DEFAULT, SYSTEM_LIST_EMPTY, SpamGuard, builtInWords, canPostIn, canViewChannel, cleanAutoMod, cleanPoll, cleanSystemList, containsBlockedWord, customEmojiName, hasPerm, isEmoji, isShouting, joinMessage, linkProblem, mentionsSite, parseMentions, stickerLabel, plainText
} from "@sparrow/shared";

// Realtime gateway: verify the signed token from the API, track presence and
// the channel each client is viewing, persist messages to Postgres, and deliver
// history and live messages per channel. Every action looks the channel up in
// the database: ids sent by a client are never trusted to be ones it may use.
// What a person may do depends on the nest the channel is in, so always go
// through permsIn, canSee and mayPost rather than reading a role directly.

const PORT = Number(process.env.GATEWAY_PORT ?? 3002);
const SECRET = tokenSecret();
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

// Never let a stray DB error or rejected promise crash the gateway and drop
// every client into a reconnect loop.
process.on("unhandledRejection", (err) => console.error("[sparrow] unhandledRejection", err));
process.on("uncaughtException", (err) => console.error("[sparrow] uncaughtException", err));

interface Session {
  socket: WebSocket;
  signIn: string; // row in the sessions table
  userId: string;
  displayName: string;
  nests: Map<string, Access>; // by nest id, including ones they are banned from
  status: PresenceStatus;
  customStatus: string | null;
  idle: boolean;
  focused: boolean; // Sparrow is in front of them on this device
  heard: number; // when this device last sent anything
  channelId: string | null;
}
type Channel = typeof channels.$inferSelect;

const sessions = new Map<WebSocket, Session>();
const lastSend = new Map<string, number>();

// ---------- cached settings ----------
let blockedEverywhere: string[] = [];
let system: SystemList = SYSTEM_LIST_EMPTY;
let blockedIn = new Map<string, string[]>();
let automod = new Map<string, AutoMod>();
const guard = new SpamGuard();
let rulesUpdatedAt = new Map<string, number>(); // nests with rules, and when they last changed

async function refreshSettings(): Promise<void> {
  try {
    const [words, nests, [stored]] = await Promise.all([
      db.select({ word: blockedWords.word, nest: blockedWords.workspaceId }).from(blockedWords),
      db.select({ id: workspaces.id, rules: workspaces.rules, automod: workspaces.automod, at: workspaces.rulesUpdatedAt }).from(workspaces),
      db.select().from(appSettings).where(eq(appSettings.key, "system_list"))
    ]);
    system = cleanSystemList(stored?.value);
    blockedEverywhere = words.filter((w) => !w.nest).map((w) => w.word);
    blockedIn = new Map(nests.map((n) => [n.id, words.filter((w) => w.nest === n.id).map((w) => w.word)]));
    automod = new Map(nests.map((n) => [n.id, cleanAutoMod(n.automod)]));
    rulesUpdatedAt = new Map(nests.filter((n) => n.rules?.trim()).map((n) => [n.id, n.at?.getTime() ?? 1]));
    await refreshAccess();
  } catch (err) { console.error("[sparrow] settings refresh failed", err); }
}

// Reload what connected people may do. Runs after every change the API reports,
// and on a timer in case one was missed.
async function refreshAccess(only?: string): Promise<void> {
  const ids = only ? [only] : [...new Set([...sessions.values()].map((s) => s.userId))];
  const rows = await loadAccess({ userIds: ids });
  for (const s of sessions.values()) if (ids.includes(s.userId)) s.nests = new Map(rows.filter((r) => r.userId === s.userId).map((r) => [r.workspaceId, r]));
}

const rulesFor = (nest: string) => automod.get(nest) ?? AUTOMOD_DEFAULT;
// Words blocked everywhere count even where the nest has its own filter off.
function isBlocked(text: string, nest: string): boolean {
  const rules = rulesFor(nest);
  return containsBlockedWord(text, [...blockedEverywhere, ...(rules.words ? blockedIn.get(nest) ?? [] : [])], builtInWords(rules, system));
}

// ---------- access ----------
const inNest = (s: Session, nest: string) => !!s.nests.get(nest)?.active;
const permsIn = (s: Session, ch: { workspaceId: string }) => s.nests.get(ch.workspaceId)?.perms ?? [];
const canSee = (s: Session, ch: Channel) => { const a = s.nests.get(ch.workspaceId); return !!a?.active && canViewChannel(a, ch); };
const mayPost = (s: Session, ch: Channel) => { const a = s.nests.get(ch.workspaceId); return !!a?.active && canPostIn(a, ch); };

// ---------- sending ----------
function send(socket: WebSocket, msg: ServerMessage) {
  if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(msg));
}
function broadcast(msg: ServerMessage) { for (const { socket } of sessions.values()) send(socket, msg); }
function toNest(nest: string, msg: ServerMessage) { for (const s of sessions.values()) if (inNest(s, nest)) send(s.socket, msg); }
function toChannel(channelId: string, msg: ServerMessage, except?: WebSocket) {
  for (const s of sessions.values()) if (s.channelId === channelId && s.socket !== except) send(s.socket, msg);
}

// Everyone who can see a channel, not only those looking at it, because the list
// of channels shows the latest message in each.
function toViewers(channel: Channel, msg: ServerMessage) {
  for (const s of sessions.values()) if (canSee(s, channel)) send(s.socket, msg);
}

// Reading a channel on one device keeps the others quiet about it. A phone that
// drops off without saying so stops counting after two missed check-ins.
const isReading = (userId: string, channelId: string) => [...sessions.values()].some((s) => s.userId === userId && s.channelId === channelId && s.focused && !s.idle && Date.now() - s.heard < 60_000);

// ---------- presence ----------
// A person with several devices is as present as their most active one.
// Invisible people are simply left out, so nobody can tell them from offline.
type Present = { entry: PresenceEntry; nests: string[] };
function present(): Present[] {
  const seen = new Map<string, Present>();
  for (const s of sessions.values()) {
    if (s.status === "invisible") continue;
    const status = s.status === "online" && s.idle ? "idle" : s.status;
    const prev = seen.get(s.userId);
    if (!prev || (prev.entry.status === "idle" && status === "online")) {
      seen.set(s.userId, { entry: { userId: s.userId, displayName: s.displayName, status, customStatus: s.customStatus }, nests: [...s.nests.values()].filter((n) => n.active).map((n) => n.workspaceId) });
    }
  }
  return [...seen.values()];
}
// You only learn who is around in the nests you share with them.
function sendPresence(s: Session, all = present()) {
  send(s.socket, { type: "presence.update", online: all.filter((p) => p.entry.userId === s.userId || p.nests.some((n) => inNest(s, n))).map((p) => p.entry) });
}
function broadcastPresence() { const all = present(); for (const s of sessions.values()) sendPresence(s, all); }

// ---------- lookups ----------
async function channelById(id: unknown): Promise<Channel | null> {
  if (typeof id !== "string" || !UUID.test(id)) return null;
  const [ch] = await db.select().from(channels).where(eq(channels.id, id)).limit(1);
  return ch ?? null;
}

// A live message plus its channel, but only if this person may see it.
async function visibleMessage(session: Session, id: unknown) {
  if (typeof id !== "string" || !UUID.test(id)) return null;
  const [m] = await db.select().from(messages).where(and(eq(messages.id, id), isNull(messages.deletedAt))).limit(1);
  if (!m) return null;
  const channel = await channelById(m.channelId);
  return channel && canSee(session, channel) ? { message: m, channel } : null;
}

// Why this person cannot post right now, or null if they can. Applies to
// sending, editing and reacting alike, so a mute cannot be sidestepped.
async function postingBlock(session: Session, nest: string): Promise<string | null> {
  const [[u], [access]] = await Promise.all([
    db.select({ banned: users.banned, mutedUntil: users.mutedUntil, verified: users.emailVerified }).from(users).where(eq(users.id, session.userId)),
    loadAccess({ userIds: [session.userId], workspaceId: nest })
  ]);
  if (!u || u.banned) return "your account has been suspended";
  if (!u.verified) return "please verify your email before sending messages";
  if (!access?.active) return "that nest is not available";
  if ((access.rulesAcceptedAt?.getTime() ?? 0) < (rulesUpdatedAt.get(nest) ?? 0)) return "please accept this nest's rules before posting";
  if ([u.mutedUntil, access.mutedUntil].some((t) => t && t.getTime() > Date.now())) return "you are currently muted and cannot send messages";
  return null;
}

// The nest's modules. Returns why the message is refused, or null. Blocked words
// are for everyone. For the rest, people who manage messages are trusted.
async function automaticCheck(session: Session, channel: Channel, content: string, editing = false): Promise<string | null> {
  const rules = rulesFor(channel.workspaceId);
  const word = isBlocked(content, channel.workspaceId) ? "your message contains a word that is not allowed here"
    : mentionsSite(content, system.sites) ? "links to that site are not allowed on Sparrow" : null;
  if (hasPerm(permsIn(session, channel), "manage_messages")) return word;
  const key = `${session.userId}:${channel.workspaceId}`;
  const reason = word ?? linkProblem(content, rules, system) ?? (
    rules.caps && isShouting(content) ? "that is mostly capitals. Please write it without shouting"
    : rules.spam && !editing && guard.isSpam(key, content) ? "that looks like spam. Wait a moment before sending more"
    : null);
  if (!reason || !rules.muteMinutes || !guard.strike(key)) return reason;
  await db.update(memberships).set({ mutedUntil: new Date(Date.now() + rules.muteMinutes * 60_000) }).where(and(eq(memberships.userId, session.userId), eq(memberships.workspaceId, channel.workspaceId)));
  const [u] = await db.select({ username: users.username }).from(users).where(eq(users.id, session.userId));
  await db.insert(auditLog).values({ workspaceId: channel.workspaceId, action: "automod.mute", target: u?.username ? `@${u.username}` : session.displayName, detail: `${rules.muteMinutes} minutes, last reason: ${reason}` });
  return `${reason}. You are muted for ${rules.muteMinutes >= 60 ? `${rules.muteMinutes / 60} ${rules.muteMinutes === 60 ? "hour" : "hours"}` : `${rules.muteMinutes} minutes`}`;
}

// ---------- welcome ----------
// Announce someone in each nest they have joined but not been welcomed to yet.
async function maybeWelcome(session: Session): Promise<void> {
  for (const nest of [...session.nests.values()].filter((n) => n.active && !n.welcomedAt)) {
    try {
      const [claimed] = await db.update(memberships).set({ welcomedAt: new Date() }).where(and(eq(memberships.userId, session.userId), eq(memberships.workspaceId, nest.workspaceId), isNull(memberships.welcomedAt))).returning();
      if (!claimed) continue;
      nest.welcomedAt = claimed.welcomedAt;
      const [general] = await db.select().from(channels).where(and(eq(channels.workspaceId, nest.workspaceId), eq(channels.name, "general"), ne(channels.kind, "thread"))).limit(1);
      if (!general) continue;
      const [row] = await db.insert(messages).values({ channelId: general.id, authorId: session.userId, content: joinMessage(session.displayName), system: true }).returning({ id: messages.id });
      await deliver(general, row!.id, session, new Set());
      toNest(nest.workspaceId, { type: "roster.changed" });
    } catch (err) { console.error("[sparrow] welcome message failed", err); }
  }
}

// ---------- delivery ----------
// A phone that locks or loses signal cannot say it stopped reading. So someone
// who seems to be reading is given a moment, and told if they did not see it.
const READ_GRACE_MS = Number(process.env.READ_GRACE_MS ?? 12_000);
async function tellIfUnread(people: string[], channelId: string, messageId: string, notice: Notice, authorId: string): Promise<void> {
  try {
    const seen = await db.select({ id: readStates.userId }).from(readStates).innerJoin(messages, eq(messages.id, messageId))
      .where(and(eq(readStates.channelId, channelId), inArray(readStates.userId, people), sql`${readStates.lastReadAt} >= ${messages.createdAt}`));
    const [there] = await db.select({ id: messages.id }).from(messages).where(and(eq(messages.id, messageId), isNull(messages.deletedAt)));
    if (there) await notifyPeople(people.filter((p) => !seen.some((s) => s.id === p)), notice, { authorId });
  } catch (err) { console.error("[sparrow] could not check who read a message", err); }
}
// Send a saved message to everyone looking at the channel, and an unread nudge
// to everyone else who is allowed to know the channel exists.
async function deliver(channel: Channel, messageId: string, author: { userId: string; socket?: WebSocket }, mentioned: Set<string>, nonce?: string): Promise<void> {
  const message = await loadMessage(messageId, SECRET);
  if (!message) return;
  const preview = ((message.system ? message.content : plainText(message.content)) || message.card?.title || stickerLabel(message.sticker?.name) || message.attachments?.[0]?.filename || "").slice(0, 120);
  const wanted = await peopleToNotify(channel, author.userId, mentioned).catch((err) => { console.error("[sparrow] could not work out who to notify", err); return mentioned; });
  for (const s of sessions.values()) {
    if (!canSee(s, channel)) continue;
    const notify = wanted.has(s.userId);
    const reply = s.socket === author.socket && nonce ? { nonce } : null; // the sender always hears back, wherever they are looking
    if (s.channelId === channel.id || reply) send(s.socket, { type: "message.new", message, ...reply, ...(notify ? { notify } : {}) });
    else if (s.userId !== author.userId) send(s.socket, { type: "channel.activity", nestId: channel.workspaceId, channelId: channel.id, mention: mentioned.has(s.userId), notify, ...(message.system ? { system: true } : {}), authorId: author.userId, authorName: message.authorName, preview, messageId: message.id, at: message.createdAt });
  }
  // Not waited for: a slow push service must not hold up the chat.
  const notice: Notice = { title: message.system ? `New member: ${message.authorName}` : `${message.authorName} in #${channel.name}`, body: preview || "Sent a file", tag: channel.id, nestId: channel.workspaceId, channelId: channel.id, ...(message.system ? {} : { from: message.authorName }), place: `#${channel.name}` };
  const reading = [...wanted].filter((id) => !mentioned.has(id) && isReading(id, channel.id));
  void notifyPeople([...wanted].filter((id) => !reading.includes(id)), notice, { authorId: author.userId });
  if (reading.length) setTimeout(() => void tellIfUnread(reading, channel.id, message.id, notice, author.userId), READ_GRACE_MS).unref();
  if (channel.parentId && channel.parentMessageId) {
    const thread = await threadSummary(channel.parentMessageId);
    if (thread) toChannel(channel.parentId, { type: "message.thread", channelId: channel.parentId, messageId: channel.parentMessageId, thread });
  }
}

// Who a message should ping, limited to people who can open the channel.
async function resolvePings(session: Session, channel: Channel, content: string, replyAuthor: string | null): Promise<{ ids: Set<string>; pingsAll: boolean }> {
  const found = parseMentions(content);
  const mayPingAll = hasPerm(permsIn(session, channel), "mention_everyone");
  const everyone = found.everyone && mayPingAll;
  const here = found.here && mayPingAll;
  const ids = await peopleToPing(channel, session.userId, { everyone, usernames: found.usernames, person: replyAuthor, ...(here ? { online: new Set(present().map((p) => p.entry.userId)) } : {}) });
  return { ids, pingsAll: everyone || here };
}

// Most messages fit the free limit, so who has Songbird is only looked up for the rest.
async function tooLong(session: Session, content: string, before?: string): Promise<string | null> {
  const problem = messageTooLong(content, false, before);
  if (!problem) return null;
  const [u] = await db.select({ premiumUntil: users.premiumUntil, paidUntil: users.paidUntil, appRole: users.appRole }).from(users).where(eq(users.id, session.userId));
  return u && (isPremium(u) || isAviaryStaff(u.appRole)) ? messageTooLong(content, true, before) : problem;
}

async function handleSend(session: Session, msg: Extract<ClientMessage, { type: "message.send" }>): Promise<void> {
  const nonce = typeof msg.nonce === "string" ? msg.nonce.slice(0, 64) : undefined;
  const refuse = (reason: string) => send(session.socket, { type: "error", reason, ...(nonce ? { nonce } : {}) });

  const content = typeof msg.content === "string" ? msg.content.trim() : "";
  const fileIds = [...new Set(Array.isArray(msg.attachmentIds) ? msg.attachmentIds.filter((x) => typeof x === "string" && UUID.test(x)) : [])];
  const hiddenIds = Array.isArray(msg.hiddenIds) ? fileIds.filter((id) => msg.hiddenIds!.includes(id)) : [];
  const stickerId = typeof msg.stickerId === "string" && UUID.test(msg.stickerId) ? msg.stickerId : null;
  if (!content && ((!fileIds.length && !stickerId) || msg.poll)) return refuse("write something first");
  const long = await tooLong(session, content);
  if (long) return refuse(long);
  const poll = msg.poll === undefined ? null : cleanPoll(msg.poll);
  if (typeof poll === "string") return refuse(poll);
  if (poll && content.length > MAX_POLL_QUESTION) return refuse(`a poll's question can be up to ${MAX_POLL_QUESTION} characters`);
  if (poll && (fileIds.length || stickerId)) return refuse("a poll is sent on its own, without files or a sticker");
  const words = poll ? [content, ...poll.options].join("\n") : content; // everything the filters should read
  if (fileIds.length > MAX_ATTACHMENTS) return refuse(`you can attach up to ${MAX_ATTACHMENTS} files`);

  const channel = await channelById(msg.channelId);
  if (!channel || !canSee(session, channel)) return refuse("that channel is not available");
  if (!mayPost(session, channel)) return refuse(channel.postRoles ? "only some roles can post in this channel" : "this is an announcement channel. Only staff can post");
  const block = await postingBlock(session, channel.workspaceId);
  if (block) return refuse(block);

  const [sticker] = stickerId ? await db.select({ id: nestEmojis.id, name: nestEmojis.name }).from(nestEmojis)
    .where(and(eq(nestEmojis.id, stickerId), eq(nestEmojis.workspaceId, channel.workspaceId), eq(nestEmojis.kind, "sticker"))) : [];
  if (stickerId && !sticker) return refuse("that sticker is no longer available");

  const caught = await automaticCheck(session, channel, words || stickerLabel(sticker?.name));
  if (caught) return refuse(caught);

  let replyAuthor: string | null = null;
  let replyToId: string | null = null;
  if (typeof msg.replyToId === "string" && UUID.test(msg.replyToId)) {
    const [parent] = await db.select({ id: messages.id, authorId: messages.authorId }).from(messages)
      .where(and(eq(messages.id, msg.replyToId), eq(messages.channelId, channel.id), isNull(messages.deletedAt)));
    if (!parent) return refuse("the message you are replying to was deleted");
    replyToId = parent.id;
    if (msg.replyPing !== false) replyAuthor = parent.authorId;
  }

  let slow = "";
  if (channel.slowModeSeconds > 0 && !hasPerm(permsIn(session, channel), "manage_messages")) {
    const key = `${session.userId}:${channel.id}`;
    const waitMs = channel.slowModeSeconds * 1000 - (Date.now() - (lastSend.get(key) ?? 0));
    if (waitMs > 0) return refuse(`slow mode is on. Wait ${Math.ceil(waitMs / 1000)} more second${waitMs > 1000 ? "s" : ""}`);
    lastSend.set(key, Date.now());
    slow = key;
  }

  const pings = await resolvePings(session, channel, content, replyAuthor);
  let id: string;
  try {
    id = await db.transaction(async (tx) => {
      // One at a time in a channel, so two people pinging each other at once do not wait on one another for ever.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${channel.id}))`);
      const [row] = await tx.insert(messages).values({ channelId: channel.id, authorId: session.userId, content, replyToId, pingsAll: pings.pingsAll, stickerId: sticker?.id, stickerName: sticker?.name }).returning({ id: messages.id });
      if (poll) await tx.insert(polls).values({ messageId: row!.id, options: poll.options, multiple: poll.multiple, closesAt: new Date(Date.now() + poll.hours * 3_600_000) });
      if (fileIds.length) {
        const claimed = await tx.update(attachments).set({ messageId: row!.id, position: sql`array_position(string_to_array(${fileIds.join(",")}, ',')::uuid[], ${attachments.id})`, hidden: hiddenIds.length ? sql`${inArray(attachments.id, hiddenIds)}` : false })
          .where(and(inArray(attachments.id, fileIds), eq(attachments.uploaderId, session.userId), eq(attachments.kind, "file"), isNull(attachments.messageId)))
          .returning({ id: attachments.id });
        if (claimed.length !== fileIds.length) throw new Error("attachment unavailable");
      }
      // Posting means you have read up to here.
      await tx.insert(readStates).values({ userId: session.userId, channelId: channel.id, lastReadAt: sql`(select created_at from messages where id = ${row!.id})` })
        .onConflictDoUpdate({ target: [readStates.userId, readStates.channelId], set: { lastReadAt: sql`excluded.last_read_at`, mentionCount: 0 } });
      if (pings.ids.size) {
        await tx.insert(readStates).values([...pings.ids].map((userId) => ({ userId, channelId: channel.id, mentionCount: 1 })))
          .onConflictDoUpdate({ target: [readStates.userId, readStates.channelId], set: { mentionCount: sql`${readStates.mentionCount} + 1` } });
      }
      return row!.id;
    });
  } catch (err) {
    console.error("[sparrow] failed to save message", err);
    if (slow) lastSend.delete(slow); // nothing was sent, so there is nothing to wait for
    return refuse(err instanceof Error && err.message === "attachment unavailable" ? "an attachment is no longer available. Please add it again" : "could not send message");
  }
  await deliver(channel, id, session, pings.ids, nonce);
}

async function showPoll(channelId: string, messageId: string): Promise<void> {
  const poll = await loadPoll(messageId);
  if (poll) toChannel(channelId, { type: "message.poll", channelId, messageId, poll });
}

async function handle(session: Session, msg: ClientMessage): Promise<void> {
  const { socket } = session;
  const refuse = (reason: string) => send(socket, { type: "error", reason });
  switch (msg.type) {
    case "channel.join": {
      const channel = await channelById(msg.channelId);
      if (!channel || !canSee(session, channel)) return refuse("that channel is not available");
      session.channelId = channel.id;
      const [page, [state]] = await Promise.all([
        loadMessages(channel.id, SECRET),
        db.select({ at: readStates.lastReadAt }).from(readStates).where(and(eq(readStates.userId, session.userId), eq(readStates.channelId, channel.id)))
      ]);
      return send(socket, { type: "history", channelId: channel.id, messages: page.messages, hasMore: page.hasMore, lastReadAt: state?.at?.toISOString() ?? null });
    }
    case "channel.ack": {
      const found = await visibleMessage(session, msg.messageId);
      if (!found || found.channel.id !== msg.channelId) return;
      await db.insert(readStates).values({ userId: session.userId, channelId: found.channel.id, lastReadAt: sql`(select created_at from messages where id = ${found.message.id})` })
        .onConflictDoUpdate({ target: [readStates.userId, readStates.channelId], set: { lastReadAt: sql`greatest(${readStates.lastReadAt}, excluded.last_read_at)`, mentionCount: 0 } });
      for (const s of sessions.values()) if (s.userId === session.userId && s.socket !== socket) send(s.socket, { type: "channel.acked", channelId: found.channel.id });
      return;
    }
    case "typing": {
      if (!session.channelId || session.channelId !== msg.channelId) return;
      return toChannel(session.channelId, { type: "typing", channelId: session.channelId, userId: session.userId, displayName: session.displayName }, socket);
    }
    case "presence.ping":
      return sendPresence(session);
    case "presence.idle":
      if (session.idle === !!msg.idle) return;
      session.idle = !!msg.idle;
      return broadcastPresence();
    case "presence.focus":
      session.focused = !!msg.focused;
      return;
    case "presence.set": {
      if (!PRESENCE_STATUSES.includes(msg.status)) return;
      const customStatus = typeof msg.customStatus === "string" ? msg.customStatus.trim().slice(0, 80) || null : null;
      if (customStatus && (containsBlockedWord(customStatus, blockedEverywhere) || mentionsSite(customStatus, system.sites))) return refuse("your status contains a word that is not allowed here");
      await db.update(users).set({ status: msg.status, customStatus }).where(eq(users.id, session.userId));
      for (const s of sessions.values()) if (s.userId === session.userId) { s.status = msg.status; s.customStatus = customStatus; send(s.socket, { type: "me.changed" }); }
      return broadcastPresence();
    }
    case "message.delete": {
      const found = await visibleMessage(session, msg.messageId);
      if (!found) return;
      if (found.message.authorId !== session.userId && !hasPerm(permsIn(session, found.channel), "manage_messages")) return refuse("you can only delete your own messages");
      await db.update(messages).set({ deletedAt: new Date() }).where(eq(messages.id, found.message.id));
      return toViewers(found.channel, { type: "message.deleted", channelId: found.channel.id, messageId: found.message.id });
    }
    case "message.edit": {
      const content = typeof msg.content === "string" ? msg.content.trim() : "";
      const found = await visibleMessage(session, msg.messageId);
      if (!content || !found) return;
      if (found.message.authorId !== session.userId || found.message.system) return refuse("you can only edit your own messages");
      const long = await tooLong(session, content, found.message.content);
      if (long) return refuse(long);
      if (!mayPost(session, found.channel)) return refuse("you can no longer post in this channel");
      const block = await postingBlock(session, found.channel.workspaceId);
      if (block) return refuse(block);
      const caught = await automaticCheck(session, found.channel, content, true);
      if (caught) return refuse(caught);
      if (await loadPoll(found.message.id)) return refuse("a poll cannot be edited once it is sent"); // or votes could be made to mean something else
      const editedAt = new Date();
      await db.update(messages).set({ content, editedAt }).where(eq(messages.id, found.message.id));
      return toViewers(found.channel, { type: "message.edited", channelId: found.channel.id, messageId: found.message.id, content, editedAt: editedAt.toISOString() });
    }
    case "poll.vote": {
      const found = await visibleMessage(session, msg.messageId);
      if (!found) return;
      const block = await postingBlock(session, found.channel.workspaceId);
      if (block) return refuse(block);
      const picks = [...new Set(Array.isArray(msg.options) ? msg.options : [])];
      const problem = await db.transaction(async (tx) => {
        // Held so that two quick clicks cannot leave two answers behind.
        const [poll] = await tx.select().from(polls).where(eq(polls.messageId, found.message.id)).for("update");
        if (!poll || picks.some((i) => !Number.isInteger(i) || i < 0 || i >= poll.options.length)) return "that answer is not in the poll";
        if (poll.closesAt.getTime() <= Date.now()) return "this poll has ended";
        if (picks.length > 1 && !poll.multiple) return "choose just one answer";
        await tx.delete(pollVotes).where(and(eq(pollVotes.messageId, poll.messageId), eq(pollVotes.userId, session.userId)));
        if (picks.length) await tx.insert(pollVotes).values(picks.map((option) => ({ messageId: poll.messageId, userId: session.userId, option })));
        return null;
      });
      return problem ? refuse(problem) : showPoll(found.channel.id, found.message.id);
    }
    case "poll.end": {
      const found = await visibleMessage(session, msg.messageId);
      if (!found) return;
      if (found.message.authorId !== session.userId && !hasPerm(permsIn(session, found.channel), "manage_messages")) return refuse("you can only end your own polls");
      await db.update(polls).set({ closesAt: new Date() }).where(and(eq(polls.messageId, found.message.id), gt(polls.closesAt, new Date())));
      return showPoll(found.channel.id, found.message.id);
    }
    case "message.pin": {
      const found = await visibleMessage(session, msg.messageId);
      if (!found) return;
      if (!hasPerm(permsIn(session, found.channel), "manage_messages")) return refuse("only staff can pin messages");
      await db.update(messages).set({ pinnedAt: msg.pinned ? new Date() : null }).where(eq(messages.id, found.message.id));
      return toChannel(found.channel.id, { type: "message.pinned", channelId: found.channel.id, messageId: found.message.id, pinned: !!msg.pinned });
    }
    case "message.react": {
      const emoji = typeof msg.emoji === "string" ? msg.emoji.trim() : "";
      const custom = customEmojiName(emoji);
      if (!emoji || emoji.length > 64) return;
      const found = await visibleMessage(session, msg.messageId);
      if (!found) return;
      const block = await postingBlock(session, found.channel.workspaceId);
      if (block) return refuse(block);
      const mine = and(eq(messageReactions.messageId, found.message.id), eq(messageReactions.userId, session.userId), eq(messageReactions.emoji, emoji));
      const removed = await db.delete(messageReactions).where(mine).returning({ id: messageReactions.id });
      if (!removed.length && !custom && !isEmoji(emoji)) return refuse("you can only react with an emoji");
      if (!removed.length && custom) {
        const [known] = await db.select({ id: nestEmojis.id }).from(nestEmojis).where(and(eq(nestEmojis.workspaceId, found.channel.workspaceId), eq(nestEmojis.kind, "emoji"), eq(nestEmojis.name, custom)));
        if (!known) return refuse("that emoji is no longer available");
      }
      if (!removed.length) await db.insert(messageReactions).values({ messageId: found.message.id, userId: session.userId, emoji }).onConflictDoNothing();
      const rows = await db.select().from(messageReactions).where(eq(messageReactions.messageId, found.message.id)).orderBy(messageReactions.createdAt);
      return toChannel(found.channel.id, { type: "message.reactions", channelId: found.channel.id, messageId: found.message.id, reactions: groupReactions(rows) });
    }
    case "message.send":
      return handleSend(session, msg);
  }
}

// A new report goes to the nest's staff, or to keepers and wardens when nobody
// there can deal with it. Never to the person who sent it or the one it is about.
async function tellStaff(reportId: string): Promise<void> {
  const [r] = await db.select({ nestId: workspaces.id, nestName: workspaces.name, reporterId: reports.reporterId, reportedId: reports.reportedUserId, messageId: reports.messageId, about: users.displayName })
    .from(reports).innerJoin(workspaces, eq(reports.workspaceId, workspaces.id)).leftJoin(users, eq(reports.reportedUserId, users.id)).where(eq(reports.id, reportId));
  if (!r) return;
  const others = (ids: string[]) => ids.filter((id) => id !== r.reporterId && id !== r.reportedId);
  let staff = others((await loadAccess({ workspaceId: r.nestId })).filter((a) => a.active && hasPerm(a.perms, "view_reports")).map((a) => a.userId));
  if (!staff.length) staff = others((await db.select({ id: users.id }).from(users).where(ne(users.appRole, "member"))).map((u) => u.id));
  for (const s of sessions.values()) if (staff.includes(s.userId)) send(s.socket, { type: "report.new", nestId: r.nestId, nestName: r.nestName });
  const what = r.messageId ? "a message" : "a member";
  void notifyPeople(staff, { title: `New report in ${r.nestName}`, body: `Someone reported ${r.messageId && r.about ? `a message from ${r.about}` : r.about ?? what}.`, tag: `reports-${r.nestId}`, nestId: r.nestId, reports: true });
}

// Someone wants to join a nest that approves its members, or was just let in.
async function tellAboutRequest(nestId: string, who: string, approved: boolean): Promise<void> {
  const [nest] = await db.select({ name: workspaces.name }).from(workspaces).where(eq(workspaces.id, nestId));
  const [person] = await db.select({ name: users.displayName }).from(users).where(eq(users.id, who));
  if (!nest || !person) return;
  const to = approved ? [who] : (await loadAccess({ workspaceId: nestId })).filter((a) => a.active && hasPerm(a.perms, "manage_invites")).map((a) => a.userId);
  for (const s of sessions.values()) if (to.includes(s.userId)) send(s.socket, { type: approved ? "request.approved" : "request.new", nestId, nestName: nest.name });
  void notifyPeople(to, approved
    ? { title: `You're in: ${nest.name}`, body: "Your request to join was approved.", tag: `joined-${nestId}`, nestId }
    : { title: `New request to join ${nest.name}`, body: `${person.name} would like to join.`, tag: `requests-${nestId}`, nestId, requests: true });
}

// ---------- events from the API ----------
export async function onBusEvent(event: BusEvent): Promise<void> {
  switch (event.type) {
    case "roster": return broadcast({ type: "roster.changed" });
    case "settings": return refreshSettings();
    case "emojis": return toNest(event.nestId, { type: "emojis.changed" });
    case "events": return toNest(event.nestId, { type: "events.changed" });
    case "event.soon": {
      const [e] = await db.select().from(events).where(eq(events.id, event.eventId));
      if (!e || e.cancelledAt) return;
      const coming = new Set((await db.select({ id: eventReplies.userId }).from(eventReplies).where(and(eq(eventReplies.eventId, e.id), ne(eventReplies.answer, "not_going")))).map((r) => r.id));
      for (const s of sessions.values()) if (coming.has(s.userId) && inNest(s, e.workspaceId)) send(s.socket, { type: "event.soon", nestId: e.workspaceId, eventId: e.id, title: e.title, startsAt: e.startsAt.toISOString() });
      const members = await loadAccess({ userIds: [...coming], workspaceId: e.workspaceId });
      const minutes = Math.max(1, Math.round((e.startsAt.getTime() - Date.now()) / 60_000));
      void notifyPeople(members.filter((a) => a.active).map((a) => a.userId), { title: `${e.title} is starting soon`, body: `Starts in ${minutes} ${minutes === 1 ? "minute" : "minutes"}.`, tag: `event-${e.id}`, nestId: e.workspaceId, events: true });
      return;
    }
    case "report": return tellStaff(event.reportId);
    case "request": return tellAboutRequest(event.nestId, event.userId, event.approved);
    case "sessions": return dropEnded(event.userId);
    case "message.posted": {
      const channel = await channelById(event.channelId);
      const [m] = channel ? await db.select({ content: messages.content, appId: messages.appId, pingsAll: messages.pingsAll, mentions: apps.mentions }).from(messages).innerJoin(apps, eq(messages.appId, apps.id)).where(eq(messages.id, event.messageId)) : [];
      if (!channel || !m?.appId) return;
      const pings = m.mentions ? await peopleToPing(channel, m.appId, { everyone: m.pingsAll, usernames: parseMentions(m.content).usernames }) : new Set<string>();
      return deliver(channel, event.messageId, { userId: m.appId }, pings);
    }
    case "message.removed": {
      const channel = await channelById(event.channelId);
      return channel ? toViewers(channel, { type: "message.deleted", channelId: channel.id, messageId: event.messageId }) : undefined;
    }
    case "thread": {
      const thread = await threadSummary(event.messageId);
      if (thread) toChannel(event.channelId, { type: "message.thread", channelId: event.channelId, messageId: event.messageId, thread });
      return;
    }
    case "channels":
      await leaveHidden();
      return toNest(event.nestId, { type: "channels.changed" });
    case "roles":
      await refreshAccess();
      await leaveHidden();
      for (const type of ["me.changed", "roster.changed", "channels.changed"] as const) toNest(event.nestId, { type });
      return;
    case "nest": {
      // Renamed, closed, reopened, handed over or deleted. Tell the people who
      // could see it before as well as the people who can now.
      const before = [...sessions.values()].filter((s) => s.nests.has(event.nestId));
      await refreshSettings();
      await leaveHidden();
      for (const s of sessions.values()) if (s.nests.has(event.nestId) || before.includes(s)) for (const type of ["nests.changed", "me.changed"] as const) send(s.socket, { type });
      toNest(event.nestId, { type: "roster.changed" });
      return broadcastPresence();
    }
    case "user": {
      const [u] = await db.select().from(users).where(eq(users.id, event.userId));
      const theirs = [...sessions.values()].filter((s) => s.userId === event.userId);
      const nests = new Set(theirs.flatMap((s) => [...s.nests.keys()]));
      if (event.leftNestId) nests.add(event.leftNestId); // someone offline has no session to find it in
      await refreshAccess(event.userId);
      await leaveHidden();
      for (const s of theirs) {
        if (!u || u.banned) { send(s.socket, { type: "auth.error", reason: "this account has been suspended" }); sessions.delete(s.socket); s.socket.close(); continue; }
        s.displayName = u.displayName;
        for (const type of ["me.changed", "nests.changed", "channels.changed"] as const) send(s.socket, { type });
      }
      if (u) for (const a of await loadAccess({ userIds: [u.id] })) nests.add(a.workspaceId);
      for (const s of sessions.values()) if ([...nests].some((n) => inNest(s, n))) send(s.socket, { type: "roster.changed" });
      broadcastPresence();
      const live = theirs.find((s) => sessions.has(s.socket) && u && !u.banned);
      if (live) await maybeWelcome(live);
    }
  }
}

// Stop live delivery to anyone looking at a channel they may no longer see.
async function leaveHidden(): Promise<void> {
  const ids = [...new Set([...sessions.values()].flatMap((s) => s.channelId ?? []))];
  const open = new Map(ids.length ? (await db.select().from(channels).where(inArray(channels.id, ids))).map((c) => [c.id, c]) : []);
  for (const s of sessions.values()) {
    const ch = s.channelId ? open.get(s.channelId) : undefined;
    if (!ch || !canSee(s, ch)) s.channelId = null;
  }
}

// Close connections whose sign-in was ended or has run out.
async function dropEnded(only?: string): Promise<void> {
  const mine = [...sessions.values()].filter((s) => !only || s.userId === only);
  if (!mine.length) return;
  const rows = await db.select({ id: signIns.id }).from(signIns).where(and(inArray(signIns.id, [...new Set(mine.map((s) => s.signIn))]), gt(signIns.expiresAt, new Date())));
  const live = new Set(rows.map((r) => r.id));
  const ended = mine.filter((s) => !live.has(s.signIn));
  for (const s of ended) { sessions.delete(s.socket); send(s.socket, { type: "auth.error", reason: "you have been signed out on this device" }); s.socket.close(); }
  if (ended.length) broadcastPresence();
}

async function authenticate(socket: WebSocket, token: unknown): Promise<void> {
  const fail = (reason: string) => { send(socket, { type: "auth.error", reason }); socket.close(); };
  const payload = typeof token === "string" ? verifyToken(token, SECRET) : null;
  // A "mfa" token only proves the password was right. It must never open a session.
  if (!payload || payload.scope || !payload.sid || !UUID.test(payload.sid)) return fail("please sign in again");
  const [signIn] = await db.select({ id: signIns.id }).from(signIns).where(and(eq(signIns.id, payload.sid), eq(signIns.userId, payload.userId), gt(signIns.expiresAt, new Date())));
  if (!signIn) return fail("please sign in again");
  const [u] = await db.select().from(users).where(eq(users.id, payload.userId));
  if (!u) return fail("account not found");
  if (u.banned) return fail("this account has been suspended");
  const nests = new Map((await loadAccess({ userIds: [u.id] })).map((n) => [n.workspaceId, n]));
  const status = PRESENCE_STATUSES.includes(u.status as PresenceStatus) ? (u.status as PresenceStatus) : "online";
  const session: Session = { socket, signIn: signIn.id, userId: u.id, displayName: u.displayName, nests, status, customStatus: u.customStatus, idle: false, focused: false, heard: Date.now(), channelId: null };
  if (socket.readyState !== WebSocket.OPEN) return;
  sessions.set(socket, session);
  // Something may have changed while that was loading and this session was not listed yet.
  await refreshAccess(u.id);
  await dropEnded(u.id);
  if (!sessions.has(socket)) return;
  send(socket, { type: "auth.ok", userId: u.id, displayName: u.displayName, status, customStatus: u.customStatus });
  broadcastPresence();
  void maybeWelcome(session);
}

// Hosts check a service is up with an ordinary web request, which a bare
// WebSocket server refuses, so answer /health here.
const http = createServer((req, res) => {
  const ok = req.url === "/health";
  res.writeHead(ok ? 200 : 426, { "content-type": "application/json" }).end(JSON.stringify(ok ? { ok: true, service: "gateway" } : { error: "connect with a websocket" }));
});
export const wss = new WebSocketServer({ server: http, maxPayload: 160 * 1024 });
wss.on("close", () => http.close());
http.listen(PORT, "0.0.0.0");

wss.on("connection", (socket) => {
  // One message at a time per person, so two quick sends cannot swap order.
  let queue = Promise.resolve();
  socket.on("error", (err) => console.error("[sparrow] socket error", err.message));
  socket.on("message", (raw) => {
    queue = queue.then(async () => {
      let msg: ClientMessage;
      try { msg = JSON.parse(raw.toString()); } catch { return send(socket, { type: "error", reason: "invalid json" }); }
      if (!msg || typeof msg !== "object") return;
      try {
        if (msg.type === "auth") return await authenticate(socket, msg.token);
        const session = sessions.get(socket);
        if (!session) return send(socket, { type: "error", reason: "not authenticated" });
        session.heard = Date.now();
        await handle(session, msg);
      } catch (err) {
        console.error("[sparrow] message handler error", err);
        const nonce = msg.type === "message.send" ? msg.nonce : undefined;
        send(socket, { type: "error", reason: "something went wrong", ...(nonce ? { nonce } : {}) });
      }
    });
  });
  socket.on("close", () => { if (sessions.delete(socket)) broadcastPresence(); });
});

void refreshSettings();
setInterval(() => void refreshSettings().then(() => { guard.sweep(); for (const [k, at] of lastSend) if (Date.now() - at > 21_600_000) lastSend.delete(k); return leaveHidden(); }).then(() => dropEnded()).catch((err) => console.error("[sparrow] refresh failed", err)), 20_000).unref();
if (process.env.SPARROW_NO_LISTEN !== "1") {
  client.listen(BUS_CHANNEL, (payload) => {
    try { void onBusEvent(JSON.parse(payload) as BusEvent).catch((err) => console.error("[sparrow] event failed", err)); }
    catch (err) { console.error("[sparrow] bad event", err); }
  }).catch((err) => console.error("[sparrow] live event listener failed; changes will show on reconnect", err));
}

console.log(`[sparrow] gateway listening on ws://0.0.0.0:${PORT}`);
