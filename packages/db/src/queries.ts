// Queries used by both the API and the gateway, so a message looks the same
// whether it arrives live, in history, or from scrolling back.
import { and, asc, desc, eq, inArray, isNull, sql, type SQL } from "drizzle-orm";
import type { Attachment, BusEvent, ChatMessage, Poll, ReactionCount, ThreadSummary } from "@sparrow/shared";
import { BUS_CHANNEL, canViewChannel, startingLevel, stickerLabel } from "@sparrow/shared";
import { fileUrl } from "@sparrow/shared/token";
import { db } from "./index.js";
import { apps, attachments, blocks, channels, memberships, messageReactions, messages, nestEmojis, polls, pollVotes, roles, users, workspaces } from "./schema.js";

export const PAGE_SIZE = 50;

export function parsePerms(json: string | null): string[] {
  try { const v: unknown = JSON.parse(json ?? "[]"); return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []; } catch { return []; }
}

// What one person can do in one nest. Both services get this from here and
// nowhere else, so a ban, a closed nest or a role from another nest can never be
// overlooked: when "active" is false, "perms" is always empty.
export interface Access {
  workspaceId: string; userId: string; role: string; perms: string[]; rank: number; owner: boolean;
  active: boolean; banned: boolean; closed: boolean;
  mutedUntil: Date | null; rulesAcceptedAt: Date | null; welcomedAt: Date | null;
}
export const OWNER_RANK = 1000;

export async function loadAccess(where: { userIds?: string[]; workspaceId?: string }): Promise<Access[]> {
  if (where.userIds && !where.userIds.length) return [];
  const rows = await db.select({
    m: memberships, permissions: roles.permissions, rank: roles.rank, ownerId: workspaces.ownerId, closedAt: workspaces.closedAt
  }).from(memberships).innerJoin(workspaces, eq(memberships.workspaceId, workspaces.id))
    .leftJoin(roles, and(eq(roles.workspaceId, memberships.workspaceId), eq(roles.name, memberships.role)))
    .where(and(where.userIds ? inArray(memberships.userId, where.userIds) : undefined, where.workspaceId ? eq(memberships.workspaceId, where.workspaceId) : undefined));
  return rows.map(({ m, permissions, rank, ownerId, closedAt }) => {
    const owner = ownerId === m.userId;
    const active = !m.banned && !closedAt;
    return {
      workspaceId: m.workspaceId, userId: m.userId, role: m.role, owner, active, banned: m.banned, closed: !!closedAt,
      perms: !active ? [] : owner ? ["administrator"] : parsePerms(permissions), rank: owner ? OWNER_RANK : rank ?? 0,
      mutedUntil: m.mutedUntil, rulesAcceptedAt: m.rulesAcceptedAt, welcomedAt: m.welcomedAt
    };
  });
}
export async function accessTo(userId: string, workspaceId: string): Promise<Access | null> {
  return (await loadAccess({ userIds: [userId], workspaceId }))[0] ?? null;
}

// Who wants to hear about a new message, out of the people who can see its
// channel. "mentioned" are the people it pings.
export async function peopleToNotify(channel: typeof channels.$inferSelect, authorId: string, mentioned: Set<string>): Promise<Set<string>> {
  const rows = (await db.execute(sql`
    select id, level from (
      select mb.user_id as id, coalesce(own.level, up.level, mb.notify, case when w.owner_id = mb.user_id then ${startingLevel(true)} else ${startingLevel(false)} end) as level
      from memberships mb join workspaces w on w.id = mb.workspace_id
      left join channel_notify own on own.user_id = mb.user_id and own.channel_id = ${channel.id}
      left join channel_notify up on up.user_id = mb.user_id and up.channel_id = ${channel.parentId}
      where mb.workspace_id = ${channel.workspaceId} and mb.user_id <> ${authorId} and not mb.banned
    ) chosen where level <> 'none'`)) as unknown as { id: string; level: string }[];
  const ids = rows.filter((r) => r.level === "all" || mentioned.has(r.id)).map((r) => r.id);
  return new Set((await loadAccess({ userIds: ids, workspaceId: channel.workspaceId })).filter((a) => a.active && canViewChannel(a, channel)).map((a) => a.userId));
}

// Who a message pings, limited to people who can open the channel and have not
// blocked whoever wrote it. "online" is given when it was sent with @here.
export async function peopleToPing(channel: typeof channels.$inferSelect, from: string, ping: { everyone?: boolean; online?: Set<string>; usernames: string[]; person?: string | null }): Promise<Set<string>> {
  const ids = new Set<string>();
  if (!ping.everyone && !ping.online?.size && !ping.usernames.length && !ping.person) return ids;
  const [people, access, hiddenFrom] = await Promise.all([
    db.select({ id: users.id, username: users.username }).from(users).innerJoin(memberships, eq(memberships.userId, users.id)).where(and(eq(memberships.workspaceId, channel.workspaceId), eq(users.banned, false))),
    loadAccess({ workspaceId: channel.workspaceId }),
    db.select({ id: blocks.userId }).from(blocks).where(eq(blocks.blockedId, from))
  ]);
  const by = new Map(access.map((a) => [a.userId, a])), hidden = new Set(hiddenFrom.map((b) => b.id));
  for (const u of people) {
    const a = by.get(u.id);
    const hit = ping.everyone || ping.online?.has(u.id) || u.id === ping.person || (!!u.username && ping.usernames.includes(u.username));
    if (hit && u.id !== from && !hidden.has(u.id) && a?.active && canViewChannel(a, channel)) ids.add(u.id);
  }
  return ids;
}

export async function publish(event: BusEvent): Promise<void> {
  // Best effort: the change itself is already saved, and clients catch up when
  // they reconnect, so a failed nudge must not fail the request.
  try { await db.execute(sql`select pg_notify(${BUS_CHANNEL}, ${JSON.stringify(event)})`); }
  catch (err) { console.error("[sparrow] could not publish event", event.type, err); }
}

export type AttachmentRow = typeof attachments.$inferSelect;
export function toAttachment(a: AttachmentRow, secret: string): Attachment {
  return { id: a.id, filename: a.filename, mime: a.mime, size: a.size, width: a.width, height: a.height, url: fileUrl(a.id, secret), hidden: a.hidden };
}

// Who wrote a message, a person or an app, for queries that join both tables.
export const writerId = sql<string>`coalesce(${messages.authorId}, ${messages.appId})`;
export const writerName = sql<string>`coalesce(${users.displayName}, ${apps.name})`;

const messageColumns = {
  id: messages.id, channelId: messages.channelId, authorId: messages.authorId, content: messages.content,
  appId: messages.appId, appName: apps.name, appPicture: apps.pictureId, appMentions: apps.mentions, cardTitle: messages.cardTitle, cardLink: messages.cardLink, cardColour: messages.cardColour,
  createdAt: messages.createdAt, editedAt: messages.editedAt, pinnedAt: messages.pinnedAt, system: messages.system,
  replyToId: messages.replyToId, pingsAll: messages.pingsAll, authorName: users.displayName,
  stickerId: messages.stickerId, stickerName: messages.stickerName, stickerFile: nestEmojis.fileId
};

function selectMessages(where: SQL | undefined, newestFirst: boolean, limit: number) {
  const dir = newestFirst ? desc : asc;
  return db.select(messageColumns).from(messages).leftJoin(users, eq(messages.authorId, users.id)).leftJoin(apps, eq(messages.appId, apps.id)).leftJoin(nestEmojis, eq(messages.stickerId, nestEmojis.id))
    .where(and(isNull(messages.deletedAt), where)).orderBy(dir(messages.createdAt), dir(messages.id)).limit(limit);
}
type Row = Awaited<ReturnType<typeof selectMessages>>[number];

export function groupReactions(rows: { emoji: string; userId: string }[]): ReactionCount[] {
  const by = new Map<string, string[]>();
  for (const r of rows) by.set(r.emoji, [...(by.get(r.emoji) ?? []), r.userId]);
  return [...by].map(([emoji, userIds]) => ({ emoji, count: userIds.length, userIds }));
}

export async function threadSummary(messageId: string): Promise<ThreadSummary | null> {
  return (await threadsFor([messageId])).get(messageId) ?? null;
}

export async function loadPoll(messageId: string): Promise<Poll | null> {
  return (await pollsFor([messageId])).get(messageId) ?? null;
}

async function pollsFor(ids: string[]): Promise<Map<string, Poll>> {
  const rows = await db.select().from(polls).where(inArray(polls.messageId, ids));
  if (!rows.length) return new Map();
  const votes = await db.select().from(pollVotes).where(inArray(pollVotes.messageId, rows.map((r) => r.messageId))).orderBy(asc(pollVotes.createdAt));
  return new Map(rows.map((r) => [r.messageId, {
    options: r.options.map((text, i) => ({ text, userIds: votes.filter((v) => v.messageId === r.messageId && v.option === i).map((v) => v.userId) })),
    multiple: r.multiple, closesAt: r.closesAt.toISOString()
  }]));
}

async function threadsFor(ids: string[]): Promise<Map<string, ThreadSummary>> {
  const rows = await db.select({ id: channels.id, name: channels.name, root: channels.parentMessageId, count: sql<number>`count(${messages.id})::int` })
    .from(channels).leftJoin(messages, and(eq(messages.channelId, channels.id), isNull(messages.deletedAt)))
    .where(inArray(channels.parentMessageId, ids)).groupBy(channels.id);
  return new Map(rows.map((r) => [r.root!, { id: r.id, name: r.name, count: Number(r.count) }]));
}

async function hydrate(rows: Row[], secret: string): Promise<ChatMessage[]> {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const replyIds = [...new Set(rows.map((r) => r.replyToId).filter((x): x is string => !!x))];
  const [reacts, files, replies, threads, pollMap] = await Promise.all([
    db.select().from(messageReactions).where(inArray(messageReactions.messageId, ids)).orderBy(asc(messageReactions.createdAt)),
    db.select().from(attachments).where(inArray(attachments.messageId, ids)).orderBy(asc(attachments.position), asc(attachments.createdAt)),
    replyIds.length
      ? db.select({ id: messages.id, authorId: writerId, content: messages.content, cardTitle: messages.cardTitle, stickerName: messages.stickerName, deletedAt: messages.deletedAt, authorName: writerName })
        .from(messages).leftJoin(users, eq(messages.authorId, users.id)).leftJoin(apps, eq(messages.appId, apps.id)).where(inArray(messages.id, replyIds))
      : Promise.resolve([]),
    threadsFor(ids),
    pollsFor(ids)
  ]);
  const replyMap = new Map(replies.map((r) => [r.id, r]));
  return rows.map((r) => {
    const parent = r.replyToId ? replyMap.get(r.replyToId) : undefined;
    return {
      id: r.id, channelId: r.channelId, authorId: r.authorId ?? r.appId ?? "", authorName: r.authorName ?? r.appName ?? "", content: r.content,
      app: r.appId ? { id: r.appId, name: r.appName ?? "", pictureUrl: r.appPicture ? fileUrl(r.appPicture, secret) : null, mentions: !!r.appMentions } : null,
      card: r.cardTitle ? { title: r.cardTitle, link: r.cardLink, colour: r.cardColour } : null,
      createdAt: r.createdAt.toISOString(), editedAt: r.editedAt?.toISOString() ?? null,
      pinned: !!r.pinnedAt, system: r.system, pingsAll: r.pingsAll,
      reactions: groupReactions(reacts.filter((x) => x.messageId === r.id)),
      attachments: files.filter((f) => f.messageId === r.id).map((f) => toAttachment(f, secret)),
      sticker: r.stickerId ? { id: r.stickerId, name: r.stickerName ?? "", url: r.stickerFile ? fileUrl(r.stickerFile, secret) : null } : null,
      poll: pollMap.get(r.id) ?? null,
      thread: threads.get(r.id) ?? null,
      replyTo: r.replyToId ? {
        id: r.replyToId, authorId: parent?.authorId ?? "", authorName: parent?.authorName ?? "",
        content: parent && !parent.deletedAt ? (parent.content || parent.cardTitle || stickerLabel(parent.stickerName)).slice(0, 160) : "", deleted: !parent || !!parent.deletedAt
      } : null
    };
  });
}

export async function loadMessage(id: string, secret: string): Promise<ChatMessage | null> {
  return (await hydrate(await selectMessages(eq(messages.id, id), true, 1), secret))[0] ?? null;
}

// Cursors are compared inside Postgres: its timestamps are finer than a JS Date,
// so round-tripping one through JS could skip or repeat a message.
function beyond(id: string, op: "<" | "<=" | ">"): SQL {
  return sql`(${messages.createdAt}, ${messages.id}) ${sql.raw(op)} (select c.created_at, c.id from messages c where c.id = ${id})`;
}

export interface Page { messages: ChatMessage[]; hasMore: boolean; hasNewer: boolean; }

export async function loadMessages(channelId: string, secret: string, cursor: { before?: string; after?: string; around?: string } = {}): Promise<Page> {
  const inChannel = eq(messages.channelId, channelId);
  if (cursor.around) {
    const half = Math.floor(PAGE_SIZE / 2);
    const [older, newer] = await Promise.all([
      selectMessages(and(inChannel, beyond(cursor.around, "<=")), true, half + 1),
      selectMessages(and(inChannel, beyond(cursor.around, ">")), false, half + 1)
    ]);
    return {
      messages: await hydrate([...older.slice(0, half).reverse(), ...newer.slice(0, half)], secret),
      hasMore: older.length > half, hasNewer: newer.length > half
    };
  }
  if (cursor.after) {
    const rows = await selectMessages(and(inChannel, beyond(cursor.after, ">")), false, PAGE_SIZE + 1);
    return { messages: await hydrate(rows.slice(0, PAGE_SIZE), secret), hasMore: true, hasNewer: rows.length > PAGE_SIZE };
  }
  const rows = await selectMessages(and(inChannel, cursor.before ? beyond(cursor.before, "<") : undefined), true, PAGE_SIZE + 1);
  return { messages: await hydrate(rows.slice(0, PAGE_SIZE).reverse(), secret), hasMore: rows.length > PAGE_SIZE, hasNewer: !!cursor.before };
}
