// Channels, threads, history, search, files, members and the audit log.
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { and, asc, desc, eq, gte, ilike, inArray, isNotNull, isNull, lt, ne, or, sql } from "drizzle-orm";
import { createReadStream } from "node:fs";
import { mkdir, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { alias } from "drizzle-orm/pg-core";
import {
  db, apps, attachments, auditLog, channelNotify, channels, memberships, messages, nestEmojis, roles, users, workspaces,
  loadMessages, publish, toAttachment, writerName
} from "@sparrow/db";
import { canPostIn, canViewChannel, cleanChannelName, hasPerm, isNotifyLevel, isSearchable, parseSearch, stickerLabel, MAX_UPLOAD_BYTES, type Viewer } from "@sparrow/shared";
import { fileUrl, verifyFileUrl } from "@sparrow/shared/token";
import { UUID, accessOf, audit, auditAviary, aviarySubject, body, cleanText, enterNest, isPremium, nameOf, params, query, requireAuth, requireAviary, requireMember, requirePermission, requireVerified, userId } from "./access.js";
import { categoriesFor, useCategory } from "./categories.js";
import { clearDeletedMessages } from "./cleanup.js";
import { env } from "./env.js";
import { cleanFilename, isInline, sniffMime, stripMetadata } from "./media.js";

const DAY = 24 * 60 * 60 * 1000;
const MAX_UNSENT = 30;

type Channel = typeof channels.$inferSelect;

// Which roles a channel is limited to is only told to people who can change it.
const publicChannel = (c: Channel, who: Viewer, unread = 0, mentions = 0) => ({
  ...(hasPerm(who.perms, "manage_channels") ? { viewRoles: c.viewRoles, postRoles: c.postRoles } : {}), canPost: canPostIn(who, c),
  id: c.id, name: c.name, kind: c.kind, slowMode: c.slowModeSeconds, category: c.category, visibility: c.visibility,
  topic: c.topic, position: c.position, parentId: c.parentId, parentMessageId: c.parentMessageId, unread, mentions
});

const onDisk = (id: string) => path.join(env.UPLOAD_DIR, id);

export async function removeFiles(ids: string[]): Promise<void> {
  if (!ids.length) return;
  await db.delete(attachments).where(inArray(attachments.id, ids));
  await deleteFromDisk(ids);
}
export async function deleteFromDisk(ids: string[]): Promise<void> {
  for (let i = 0; i < ids.length; i += 50) await Promise.all(ids.slice(i, i + 50).map((id) => rm(onDisk(id), { force: true })));
}

// Swap a nest's picture or banner and delete the old file. Returns the nest's name.
async function changeNestPicture(nestId: string, next: string | null, column: "iconId" | "bannerId" = "iconId"): Promise<string> {
  const before = await db.transaction(async (tx) => {
    const [ws] = await tx.select({ name: workspaces.name, old: workspaces[column] }).from(workspaces).where(eq(workspaces.id, nestId)).for("update");
    if (next) await tx.update(attachments).set({ kind: column === "iconId" ? "nest" : "nest-banner" }).where(eq(attachments.id, next));
    await tx.update(workspaces).set({ [column]: next }).where(eq(workspaces.id, nestId));
    return ws;
  });
  if (before?.old && before.old !== next) await removeFiles([before.old]);
  await publish({ type: "nest", nestId });
  return before?.name ?? "";
}

export function registerCommunity(app: FastifyInstance): void {
  // Find a channel this person may see, and check one permission in the nest it
  // belongs to. The nest always comes from the channel, never from the request,
  // so power in one nest is worth nothing in another. Hidden and missing look
  // identical, so the reply does not reveal that a staff channel exists.
  async function visibleChannel(req: FastifyRequest, reply: FastifyReply, permission?: string): Promise<{ channel: Channel; perms: string[]; who: Viewer } | null> {
    const id = params(req).id ?? "";
    const [channel] = UUID.test(id) ? await db.select().from(channels).where(eq(channels.id, id)) : [];
    const access = channel && await enterNest(req, channel.workspaceId);
    if (!channel || !access || !canViewChannel(access, channel)) { await reply.code(404).send({ error: "no such channel" }); return null; }
    if (permission && !hasPerm(access.perms, permission)) { await reply.code(403).send({ error: "you do not have permission to do that" }); return null; }
    return { channel, perms: access.perms, who: access };
  }

  // Muted everywhere, or just in the nest being used.
  async function isMuted(req: FastifyRequest): Promise<boolean> {
    const [u] = await db.select({ mutedUntil: users.mutedUntil }).from(users).where(eq(users.id, userId(req)));
    return [u?.mutedUntil, accessOf(req)?.mutedUntil].some((t) => !!t && t.getTime() > Date.now());
  }

  // A list of this nest's own roles from a request: null to clear it, undefined if it is not usable.
  async function roleList(req: FastifyRequest, value: unknown): Promise<string[] | null | undefined> {
    if (value === null) return null;
    if (!Array.isArray(value)) return undefined;
    const known = await db.select({ name: roles.name }).from(roles).where(eq(roles.workspaceId, accessOf(req).workspaceId));
    const names = known.map((r) => r.name).filter((n) => value.includes(n));
    return names.length ? names : undefined;
  }

  // ---------- channels ----------
  app.get("/channels", { preHandler: requireMember }, async (req) => {
    const { userId: me, workspaceId } = accessOf(req);
    const all = await db.select().from(channels).where(eq(channels.workspaceId, workspaceId)).orderBy(asc(channels.position), asc(channels.createdAt));
    const rows = all.filter((c) => canViewChannel(accessOf(req), c));
    const counts = (await db.execute(sql`
      select c.id, cn.level as notify, coalesce(rs.mention_count, 0)::int as mentions,
        (select count(*) from (
          select 1 from messages m where m.channel_id = c.id and m.deleted_at is null and not m.system and m.author_id is distinct from ${me}
            and m.created_at > coalesce(rs.last_read_at, greatest(mb.joined_at, w.read_tracking_since)) limit 100
        ) recent)::int as unread
      from channels c join workspaces w on w.id = c.workspace_id join memberships mb on mb.workspace_id = w.id and mb.user_id = ${me}
      left join read_states rs on rs.channel_id = c.id and rs.user_id = mb.user_id
      left join channel_notify cn on cn.channel_id = c.id and cn.user_id = mb.user_id where c.workspace_id = ${workspaceId}`)) as unknown as { id: string; notify: string | null; unread: number; mentions: number }[];
    const by = new Map(counts.map((c) => [c.id, c]));
    // The newest message in each, for the line under its name.
    const newest = (await db.execute(sql`
      select c.id as channel_id, m.id, coalesce(m.author_id, m.app_id) as author_id, coalesce(u.display_name, ap.name) as display_name, left(coalesce(nullif(m.content, ''), m.card_title, ''), 120) as content, m.sticker_name, m.system, m.created_at,
        (select a.filename from attachments a where a.message_id = m.id order by a.position limit 1) as filename
      from channels c join lateral (select * from messages m where m.channel_id = c.id and m.deleted_at is null order by m.created_at desc, m.id desc limit 1) m on true
      left join users u on u.id = m.author_id left join apps ap on ap.id = m.app_id where c.workspace_id = ${workspaceId}`)) as unknown as { channel_id: string; id: string; author_id: string; display_name: string; content: string; sticker_name: string | null; system: boolean; created_at: string | Date; filename: string | null }[];
    const last = new Map(newest.map((m) => [m.channel_id, { id: m.id, authorId: m.author_id, authorName: m.display_name, text: m.content || stickerLabel(m.sticker_name) || m.filename || "", system: m.system, at: new Date(m.created_at).toISOString() }]));
    return { channels: rows.map((r) => ({ ...publicChannel(r, accessOf(req), by.get(r.id)?.unread, by.get(r.id)?.mentions), notify: by.get(r.id)?.notify ?? null, last: last.get(r.id) ?? null })), categories: await categoriesFor(accessOf(req), workspaceId, all, rows) };
  });

  app.post("/channels", { preHandler: requirePermission("manage_channels") }, async (req, reply) => {
    const b = body(req);
    const name = cleanChannelName(b.name);
    if (!name) return reply.code(400).send({ error: "channel name required" });
    const { perms, workspaceId } = accessOf(req);
    const limited = b.visibility === "roles";
    const visibility = limited ? "roles" : b.visibility === "staff" && hasPerm(perms, "view_staff_channels") ? "staff" : "public";
    const viewRoles = limited ? await roleList(req, b.viewRoles) : null;
    if (limited && !viewRoles) return reply.code(400).send({ error: "choose at least one role that can see it" });
    if (!canViewChannel(accessOf(req), { visibility, viewRoles: viewRoles ?? null })) return reply.code(403).send({ error: "you could not see this channel yourself" });
    const [taken] = await db.select({ id: channels.id }).from(channels).where(and(eq(channels.workspaceId, workspaceId), eq(channels.name, name), ne(channels.kind, "thread")));
    if (taken) return reply.code(409).send({ error: "that channel already exists" });
    const filed = await useCategory(workspaceId, b.category);
    if ("error" in filed) return reply.code(400).send(filed);
    const [last] = await db.select({ n: sql<number>`coalesce(max(${channels.position}), 0)::int` }).from(channels).where(eq(channels.workspaceId, workspaceId));
    const [created] = await db.insert(channels).values({
      workspaceId, name, category: filed.category, visibility, viewRoles, topic: cleanText(b.topic, 300),
      kind: b.kind === "announcement" ? "announcement" : "text", position: Number(last?.n ?? 0) + 1
    }).returning();
    await audit(req, "channel.create", `#${name}`);
    await publish({ type: "channels", nestId: accessOf(req).workspaceId });
    return { channel: publicChannel(created!, accessOf(req)) };
  });

  // Rearranges one category in a single step: the channels in "ids" end up in it, in that order.
  // Dragging a channel into another category is the same request, with it added to the list.
  app.put("/channels/order", { preHandler: requirePermission("manage_channels") }, async (req, reply) => {
    const b = body(req);
    const who = accessOf(req);
    const ids = Array.isArray(b.ids) ? [...new Set(b.ids.filter((id): id is string => typeof id === "string" && UUID.test(id)))] : [];
    if (!ids.length || ids.length > 500) return reply.code(400).send({ error: "choose the channels to arrange" });
    const found = await db.select().from(channels).where(and(eq(channels.workspaceId, who.workspaceId), inArray(channels.id, ids), ne(channels.kind, "thread")));
    if (found.length !== ids.length || found.some((c) => !canViewChannel(who, c))) return reply.code(404).send({ error: "no such channel" });
    const filed = await useCategory(who.workspaceId, b.category);
    if ("error" in filed) return reply.code(400).send(filed);
    const moving = found.filter((c) => c.category !== filed.category);
    await db.transaction(async (tx) => {
      for (const [position, id] of ids.entries()) await tx.update(channels).set({ position, category: filed.category }).where(eq(channels.id, id));
    });
    await audit(req, "channel.update", moving.length === 1 ? `#${moving[0]!.name}` : filed.category ?? "channels", moving.length ? `moved to ${filed.category ?? "no category"}` : "order");
    await publish({ type: "channels", nestId: who.workspaceId });
    return { ok: true };
  });

  app.patch("/channels/:id", { preHandler: requireAuth }, async (req, reply) => {
    const found = await visibleChannel(req, reply, "manage_channels");
    if (!found) return reply;
    const { channel, who } = found;
    const b = body(req);
    const isThread = channel.kind === "thread";
    const set: Partial<typeof channels.$inferInsert> = {};
    if (typeof b.name === "string" && b.name.trim()) {
      const name = isThread ? b.name.trim().slice(0, 80) : cleanChannelName(b.name);
      if (!name) return reply.code(400).send({ error: "channel name required" });
      if (name !== channel.name) {
        if (channel.name === "general" && !isThread) return reply.code(400).send({ error: "the general channel cannot be renamed" });
        const [taken] = isThread ? [] : await db.select({ id: channels.id }).from(channels).where(and(eq(channels.workspaceId, channel.workspaceId), eq(channels.name, name), ne(channels.kind, "thread")));
        if (taken) return reply.code(409).send({ error: "that channel already exists" });
        set.name = name;
      }
    }
    if (b.slowModeSeconds !== undefined) set.slowModeSeconds = Math.min(21600, Math.max(0, Math.floor(Number(b.slowModeSeconds) || 0)));
    if ("topic" in b) set.topic = cleanText(b.topic, 300);
    if (Number.isInteger(b.position)) set.position = Math.min(10_000, Math.max(0, b.position as number));
    if (!isThread) {
      if (b.kind === "text" || b.kind === "announcement") set.kind = b.kind;
      if (b.visibility === "public" || b.visibility === "staff" || b.visibility === "roles") {
        if (channel.name === "general" && b.visibility !== "public") return reply.code(400).send({ error: "the general channel has to stay public" });
        set.visibility = b.visibility;
        set.viewRoles = null;
        if (b.visibility === "roles") {
          set.viewRoles = await roleList(req, b.viewRoles);
          if (!set.viewRoles) return reply.code(400).send({ error: "choose at least one role that can see it" });
        }
        if (!canViewChannel(who, { ...channel, ...set })) return reply.code(403).send({ error: "you could not see this channel yourself" });
      }
      if ("postRoles" in b) {
        const chosen = await roleList(req, b.postRoles);
        if (chosen === undefined) return reply.code(400).send({ error: "choose at least one role that can post" });
        set.postRoles = chosen;
      }
      // Last, so a refused change never leaves a new category behind.
      if ("category" in b && cleanText(b.category, 40) !== channel.category) {
        const filed = await useCategory(channel.workspaceId, b.category);
        if ("error" in filed) return reply.code(400).send(filed);
        set.category = filed.category;
      }
    }
    if (!Object.keys(set).length) return { channel: publicChannel(channel, who) };
    const [updated] = await db.update(channels).set(set).where(eq(channels.id, channel.id)).returning();
    // Threads are exactly as private as the channel they belong to, and open to the same posters.
    if (set.visibility || set.postRoles !== undefined) await db.update(channels).set({ visibility: updated!.visibility, viewRoles: updated!.viewRoles, postRoles: updated!.postRoles }).where(eq(channels.parentId, channel.id));
    await audit(req, "channel.update", `#${updated!.name}`, Object.keys(set).join(", "));
    await publish({ type: "channels", nestId: accessOf(req).workspaceId });
    return { channel: publicChannel(updated!, who) };
  });

  app.delete("/channels/:id", { preHandler: requireAuth }, async (req, reply) => {
    const found = await visibleChannel(req, reply, "manage_channels");
    if (!found) return reply;
    if (found.channel.name === "general" && found.channel.kind !== "thread") return reply.code(400).send({ error: "the general channel cannot be deleted" });
    await db.delete(channels).where(eq(channels.id, found.channel.id));
    await audit(req, "channel.delete", `#${found.channel.name}`);
    await publish({ type: "channels", nestId: accessOf(req).workspaceId });
    return { ok: true };
  });

  // What you want to hear about here. null goes back to following the nest.
  app.put("/channels/:id/notify", { preHandler: requireAuth }, async (req, reply) => {
    const level = body(req).level;
    if (level !== null && !isNotifyLevel(level)) return reply.code(400).send({ error: "choose all messages, mentions or nothing" });
    const found = await visibleChannel(req, reply);
    if (!found) return reply;
    const mine = { channelId: found.channel.id, userId: userId(req) };
    if (level === null) await db.delete(channelNotify).where(and(eq(channelNotify.channelId, mine.channelId), eq(channelNotify.userId, mine.userId)));
    else await db.insert(channelNotify).values({ ...mine, level }).onConflictDoUpdate({ target: [channelNotify.channelId, channelNotify.userId], set: { level } });
    return { ok: true };
  });

  app.post("/channels/:id/threads", { preHandler: requireVerified }, async (req, reply) => {
    const found = await visibleChannel(req, reply);
    if (!found) return reply;
    const { channel, who } = found;
    if (channel.kind === "thread") return reply.code(400).send({ error: "threads cannot contain other threads" });
    if (!canPostIn(who, channel)) return reply.code(403).send({ error: "you cannot start threads here" });
    if (await isMuted(req)) return reply.code(403).send({ error: "you are currently muted" });
    const messageId = String(body(req).messageId ?? "");
    const [root] = UUID.test(messageId) ? await db.select().from(messages).where(and(eq(messages.id, messageId), eq(messages.channelId, channel.id), isNull(messages.deletedAt))) : [];
    if (!root || root.system) return reply.code(404).send({ error: "that message is no longer there" });
    const name = cleanText(body(req).name, 80) ?? (root.content.split("\n")[0]!.slice(0, 60).trim() || "Thread");
    const [created] = await db.insert(channels).values({ workspaceId: channel.workspaceId, name, kind: "thread", visibility: channel.visibility, viewRoles: channel.viewRoles, postRoles: channel.postRoles, parentId: channel.id, parentMessageId: root.id })
      .onConflictDoNothing().returning();
    // Two people can start the same thread at once; both end up in the one that won.
    const thread = created ?? (await db.select().from(channels).where(eq(channels.parentMessageId, root.id)))[0]!;
    await publish({ type: "channels", nestId: accessOf(req).workspaceId });
    await publish({ type: "thread", channelId: channel.id, messageId: root.id });
    return { channel: publicChannel(thread, who) };
  });

  // ---------- history, pins, search ----------
  app.get("/channels/:id/messages", { preHandler: requireAuth }, async (req, reply) => {
    const found = await visibleChannel(req, reply);
    if (!found) return reply;
    const q = query(req);
    const cursor = [q.before, q.after, q.around].find(Boolean);
    if (cursor) {
      const [m] = UUID.test(cursor) ? await db.select({ id: messages.id }).from(messages).where(and(eq(messages.id, cursor), eq(messages.channelId, found.channel.id))) : [];
      if (!m) return reply.code(404).send({ error: "that message is no longer there" });
    }
    return loadMessages(found.channel.id, env.TOKEN_SECRET, { before: q.before, after: q.after, around: q.around });
  });

  app.get("/channels/:id/pins", { preHandler: requireAuth }, async (req, reply) => {
    const found = await visibleChannel(req, reply);
    if (!found) return reply;
    const rows = await db.select({ id: messages.id, content: messages.content, cardTitle: messages.cardTitle, stickerName: messages.stickerName, createdAt: messages.createdAt, authorName: writerName })
      .from(messages).leftJoin(users, eq(messages.authorId, users.id)).leftJoin(apps, eq(messages.appId, apps.id))
      .where(and(eq(messages.channelId, found.channel.id), isNotNull(messages.pinnedAt), isNull(messages.deletedAt))).orderBy(desc(messages.pinnedAt));
    return { pins: rows.map(({ stickerName, cardTitle, ...r }) => ({ ...r, content: r.content || cardTitle || stickerLabel(stickerName), createdAt: r.createdAt.toISOString() })) };
  });

  app.get("/search", { preHandler: [requireVerified, requireMember] }, async (req) => {
    const q = parseSearch(query(req).q ?? "");
    if (!isSearchable(q)) return { results: [] };
    const { workspaceId } = accessOf(req);
    const open = (await db.select().from(channels).where(eq(channels.workspaceId, workspaceId))).filter((c) => canViewChannel(accessOf(req), c)).map((c) => c.id);
    if (!open.length) return { results: [] };
    const like = (v: string) => `%${v.replace(/[\\%_]/g, "\\$&")}%`;
    const file = (image: boolean) => sql`exists (select 1 from attachments a where a.message_id = ${messages.id}${image ? sql` and a.mime like 'image/%'` : sql``})`;
    const parent = alias(channels, "parent");
    const rows = await db.select({ id: messages.id, channelId: messages.channelId, channelName: channels.name, authorName: writerName, content: messages.content, cardTitle: messages.cardTitle, stickerName: messages.stickerName, createdAt: messages.createdAt })
      .from(messages).leftJoin(users, eq(messages.authorId, users.id)).leftJoin(apps, eq(messages.appId, apps.id)).innerJoin(channels, eq(messages.channelId, channels.id)).leftJoin(parent, eq(channels.parentId, parent.id))
      .where(and(
        inArray(messages.channelId, open), isNull(messages.deletedAt), eq(messages.system, false),
        q.text ? or(ilike(messages.content, like(q.text)), ilike(messages.cardTitle, like(q.text))) : undefined,
        q.from ? eq(users.username, q.from) : undefined,
        q.in ? sql`(lower(${channels.name}) = ${q.in} or ${parent.name} = ${q.in})` : undefined,
        q.before ? lt(messages.createdAt, new Date(`${q.before}T00:00:00Z`)) : undefined,
        q.after ? gte(messages.createdAt, new Date(Date.parse(`${q.after}T00:00:00Z`) + DAY)) : undefined,
        q.has.includes("link") ? or(sql`${messages.content} ~* 'https?://'`, isNotNull(messages.cardLink)) : undefined,
        q.has.includes("file") ? file(false) : undefined,
        q.has.includes("image") ? file(true) : undefined
      )).orderBy(desc(messages.createdAt)).limit(50);
    return { results: rows.map(({ stickerName, cardTitle, ...r }) => ({ ...r, content: r.content || cardTitle || stickerLabel(stickerName), createdAt: r.createdAt.toISOString() })) };
  });

  // ---------- files ----------
  app.addContentTypeParser("application/octet-stream", { parseAs: "buffer", bodyLimit: MAX_UPLOAD_BYTES }, (_req, payload, done) => done(null, payload));

  app.post("/uploads", { preHandler: requireVerified, bodyLimit: MAX_UPLOAD_BYTES }, async (req, reply) => {
    const me = userId(req);
    let data = req.body;
    if (!Buffer.isBuffer(data) || !data.length) return reply.code(400).send({ error: "that file is empty" });
    if (await isMuted(req)) return reply.code(403).send({ error: "you are currently muted" });
    const unsent = await db.select({ id: attachments.id }).from(attachments).where(and(eq(attachments.uploaderId, me), eq(attachments.kind, "file"), isNull(attachments.messageId)));
    if (unsent.length >= MAX_UNSENT) return reply.code(429).send({ error: "you have too many unsent files. Send or remove some first" });
    const mime = sniffMime(data);
    data = stripMetadata(data);
    const side = (v?: string) => { const n = Math.floor(Number(v)); return n > 0 && n <= 20_000 ? n : null; };
    const [row] = await db.insert(attachments).values({
      uploaderId: me, filename: cleanFilename(query(req).filename ?? ""), mime, size: (data as Buffer).length,
      width: side(query(req).width), height: side(query(req).height)
    }).returning();
    try {
      await mkdir(env.UPLOAD_DIR, { recursive: true });
      await writeFile(onDisk(row!.id), data as Buffer, { flag: "wx" });
    } catch (err) {
      await db.delete(attachments).where(eq(attachments.id, row!.id));
      throw err;
    }
    return { attachment: toAttachment(row!, env.TOKEN_SECRET) };
  });

  app.delete("/uploads/:id", { preHandler: requireVerified }, async (req) => {
    const id = params(req).id ?? "";
    const [row] = UUID.test(id) ? await db.select({ id: attachments.id }).from(attachments).where(and(eq(attachments.id, id), eq(attachments.uploaderId, userId(req)), eq(attachments.kind, "file"), isNull(attachments.messageId))) : [];
    if (row) await removeFiles([row.id]);
    return { ok: true };
  });

  app.get("/files/:id", async (req, reply) => {
    const id = params(req).id ?? "";
    const q = query(req);
    const missing = () => reply.code(404).send({ error: "file not found" });
    if (!UUID.test(id) || !verifyFileUrl(id, q.exp ?? "", q.sig ?? "", env.TOKEN_SECRET)) return missing();
    const [row] = await db.select({ file: attachments, deletedAt: messages.deletedAt }).from(attachments).leftJoin(messages, eq(attachments.messageId, messages.id)).where(eq(attachments.id, id));
    if (!row || row.deletedAt) return missing();
    const size = await stat(onDisk(id)).then((s) => s.size, () => -1);
    if (size < 0) return missing();
    const name = encodeURIComponent(row.file.filename).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`);
    reply.header("content-type", row.file.mime)
      .header("content-disposition", `${isInline(row.file.mime) ? "inline" : "attachment"}; filename*=UTF-8''${name}`)
      .header("x-content-type-options", "nosniff").header("content-security-policy", "default-src 'none'; sandbox")
      .header("cross-origin-resource-policy", "cross-origin").header("cache-control", "private, max-age=86400").header("accept-ranges", "bytes");
    const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? ""); // needed to seek in video
    if (range) {
      const start = Number(range[1]);
      const end = Math.min(range[2] ? Number(range[2]) : size - 1, size - 1);
      if (start > end) return reply.code(416).header("content-range", `bytes */${size}`).send();
      return reply.code(206).header("content-range", `bytes ${start}-${end}/${size}`).header("content-length", end - start + 1).send(createReadStream(onDisk(id), { start, end }));
    }
    return reply.header("content-length", size).send(createReadStream(onDisk(id)));
  });

  // The picture and banner on someone's profile. Each file is used once, so
  // replacing one can always delete the old file.
  for (const [kind, column] of [["avatar", "avatarId"], ["banner", "bannerId"]] as const) {
    app.put(`/me/${kind}`, { preHandler: requireVerified }, async (req, reply) => {
      const me = userId(req);
      const id = body(req).attachmentId;
      let next: string | null = null;
      const [before] = await db.select({ id: users[column], premiumUntil: users.premiumUntil, paidUntil: users.paidUntil }).from(users).where(eq(users.id, me));
      if (id !== null) {
        // Anyone can take a banner off, but putting one up needs Songbird.
        if (kind === "banner" && !isPremium(before!)) return reply.code(403).send({ error: "banners are part of Songbird" });
        const [file] = typeof id === "string" && UUID.test(id) ? await db.select().from(attachments).where(and(eq(attachments.id, id), eq(attachments.uploaderId, me), eq(attachments.kind, "file"), isNull(attachments.messageId))) : [];
        if (!file || !file.mime.startsWith("image/")) return reply.code(400).send({ error: "choose a PNG, JPEG, GIF or WebP image" });
        if (file.size > 2 * 1024 * 1024) return reply.code(400).send({ error: `profile ${kind === "avatar" ? "pictures" : "banners"} can be up to 2 MB` });
        next = file.id;
      }
      if (next) await db.update(attachments).set({ kind }).where(eq(attachments.id, next));
      await db.update(users).set({ [column]: next }).where(eq(users.id, me));
      if (before?.id) await removeFiles([before.id]);
      if (kind === "avatar") await publish({ type: "roster" });
      return { [`${kind}Url`]: next ? fileUrl(next, env.TOKEN_SECRET) : null };
    });
  }

  // A nest's picture, by people who can change its settings. Null takes it down.
  app.put("/nests/:id/picture", { preHandler: requireVerified }, async (req, reply) => {
    const nestId = params(req).id ?? "", me = userId(req), id = body(req).attachmentId;
    if (!UUID.test(nestId) || !await enterNest(req, nestId)) return reply.code(404).send({ error: "that nest is not available" });
    if (!hasPerm(accessOf(req).perms, "manage_nest")) return reply.code(403).send({ error: "you do not have permission to do that" });
    let next: string | null = null;
    if (id !== null) {
      const [file] = typeof id === "string" && UUID.test(id) ? await db.select().from(attachments).where(and(eq(attachments.id, id), eq(attachments.uploaderId, me), eq(attachments.kind, "file"), isNull(attachments.messageId))) : [];
      if (!file || !file.mime.startsWith("image/")) return reply.code(400).send({ error: "choose a PNG, JPEG, GIF or WebP image" });
      if (file.size > 2 * 1024 * 1024) return reply.code(400).send({ error: "nest pictures can be up to 2 MB" });
      next = file.id;
    }
    const name = await changeNestPicture(nestId, next);
    await audit(req, "nest.update", name, next ? "picture" : "picture removed");
    return { iconUrl: next ? fileUrl(next, env.TOKEN_SECRET) : null };
  });
  // Its banner, by its owner. Anyone who owns one can take it off, but putting one up needs Songbird.
  app.put("/nests/:id/banner", { preHandler: requireVerified }, async (req, reply) => {
    const nestId = params(req).id ?? "", me = userId(req), id = body(req).attachmentId;
    if (!UUID.test(nestId) || !await enterNest(req, nestId)) return reply.code(404).send({ error: "that nest is not available" });
    if (!accessOf(req).owner) return reply.code(403).send({ error: "only the owner can change the banner" });
    let next: string | null = null;
    if (id !== null) {
      const [owner] = await db.select().from(users).where(eq(users.id, me));
      if (!owner || !isPremium(owner)) return reply.code(403).send({ error: "nest banners are part of Songbird" });
      const [file] = typeof id === "string" && UUID.test(id) ? await db.select().from(attachments).where(and(eq(attachments.id, id), eq(attachments.uploaderId, me), eq(attachments.kind, "file"), isNull(attachments.messageId))) : [];
      if (!file || !file.mime.startsWith("image/")) return reply.code(400).send({ error: "choose a PNG, JPEG, GIF or WebP image" });
      if (file.size > 2 * 1024 * 1024) return reply.code(400).send({ error: "nest banners can be up to 2 MB" });
      next = file.id;
    }
    const name = await changeNestPicture(nestId, next, "bannerId");
    await audit(req, "nest.update", name, next ? "banner" : "banner removed");
    return { bannerUrl: next ? fileUrl(next, env.TOKEN_SECRET) : null };
  });
  app.post("/aviary/nests/:id/clear-picture", { preHandler: requireAviary("warden") }, async (req, reply) => {
    const id = params(req).id ?? "";
    const [nest] = UUID.test(id) ? await db.select({ id: workspaces.id }).from(workspaces).where(eq(workspaces.id, id)) : [];
    if (!nest) return reply.code(404).send({ error: "no such nest" });
    await changeNestPicture(id, null, "bannerId");
    await auditAviary(req, "nest.picture", id, await changeNestPicture(id, null));
    return { ok: true };
  });

  // Take down someone's picture and banner. Here because it deletes the files.
  app.post("/aviary/people/:id/clear-pictures", { preHandler: requireAviary("warden") }, async (req, reply) => {
    const u = await aviarySubject(req, reply);
    if (!u) return reply;
    await db.update(users).set({ avatarId: null, bannerId: null }).where(eq(users.id, u.id));
    await removeFiles([u.avatarId, u.bannerId].filter((x): x is string => !!x));
    await auditAviary(req, "person.pictures", null, await nameOf(u.id));
    await publish({ type: "roster" });
    return { ok: true };
  });

  // Clear uploads that were never sent, and files whose message was deleted.
  async function sweep(): Promise<void> {
    const old = await db.select({ id: attachments.id }).from(attachments).leftJoin(messages, eq(attachments.messageId, messages.id)).where(and(eq(attachments.kind, "file"), or(
      and(isNull(attachments.messageId), lt(attachments.createdAt, new Date(Date.now() - DAY))),
      lt(messages.deletedAt, new Date(Date.now() - DAY))
    )));
    // Emojis and stickers whose nest was deleted.
    const lost = await db.select({ id: attachments.id }).from(attachments).leftJoin(nestEmojis, eq(nestEmojis.fileId, attachments.id)).where(and(inArray(attachments.kind, ["emoji", "sticker"]), isNull(nestEmojis.id)));
    // Pictures of nests that were deleted.
    const bare = await db.select({ id: attachments.id }).from(attachments).leftJoin(workspaces, or(eq(workspaces.iconId, attachments.id), eq(workspaces.bannerId, attachments.id))).where(and(inArray(attachments.kind, ["nest", "nest-banner"]), isNull(workspaces.id)));
    // Pictures an app no longer uses, or whose nest was deleted.
    const loose = await db.select({ id: attachments.id }).from(attachments).leftJoin(apps, eq(apps.pictureId, attachments.id)).where(and(eq(attachments.kind, "app"), isNull(apps.id)));
    await removeFiles([...old, ...lost, ...bare, ...loose].map((o) => o.id));
    await clearDeletedMessages(); // after their files, which are found through them
  }
  const timer = setInterval(() => void sweep().catch((err) => app.log.error(err)), 60 * 60 * 1000);
  timer.unref();
  app.addHook("onClose", async () => clearInterval(timer));

  // ---------- members, audit log ----------
  app.get("/members", { preHandler: [requireVerified, requireMember] }, async (req) => {
    const rows = await db.select({
      id: users.id, displayName: users.displayName, username: users.username, avatarId: users.avatarId, premiumUntil: users.premiumUntil, paidUntil: users.paidUntil,
      role: memberships.role, roleLabel: roles.label, roleColor: roles.color, rank: roles.rank
    }).from(memberships).innerJoin(users, eq(memberships.userId, users.id)).leftJoin(roles, and(eq(roles.workspaceId, memberships.workspaceId), eq(roles.name, memberships.role)))
      .where(and(eq(memberships.workspaceId, accessOf(req).workspaceId), eq(memberships.banned, false), eq(users.banned, false))).orderBy(asc(users.displayName));
    return { members: rows.map(({ avatarId, premiumUntil, paidUntil, ...r }) => ({ ...r, songbird: isPremium({ premiumUntil, paidUntil }), roleLabel: r.roleLabel ?? r.role, rank: r.rank ?? 0, avatarUrl: avatarId ? fileUrl(avatarId, env.TOKEN_SECRET) : null })) };
  });

  app.get("/admin/audit", { preHandler: requirePermission("view_audit_log") }, async (req) => {
    const rows = await db.select({ id: auditLog.id, action: auditLog.action, target: auditLog.target, detail: auditLog.detail, createdAt: auditLog.createdAt, actorName: users.displayName, aviary: auditLog.aviary })
      .from(auditLog).leftJoin(users, eq(auditLog.actorId, users.id))
      // Nest staff see what the Aviary did here, but not who did it or what they read.
      .where(and(eq(auditLog.workspaceId, accessOf(req).workspaceId), ne(auditLog.action, "channel.read"))).orderBy(desc(auditLog.createdAt)).limit(200);
    return { entries: rows.map((r) => ({ ...r, actorName: r.action === "automod.mute" ? "Automatic moderation" : r.aviary ? "The Aviary" : r.actorName ?? "Former member", createdAt: r.createdAt.toISOString() })) };
  });
}
