// Apps in a nest: the ones staff add, and the secret link each one posts through.
import { randomBytes, timingSafeEqual } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { db, apps, appSettings, attachments, channels, messages, peopleToPing, publish, readStates, users, workspaces } from "@sparrow/db";
import { FREE_MESSAGE_WORDS, HOOK_POSTS_A_MINUTE, MAX_APPS, MAX_APP_NAME, canPostIn, canViewChannel, cleanAutoMod, cleanSystemList, hasPerm, linkProblem, messageTooLong, parseMentions, readAppPost, readGithub, type AppPost, type NestApp } from "@sparrow/shared";
import { fileUrl } from "@sparrow/shared/token";
import { UUID, accessOf, audit, auditAviary, body, cleanText, hasBlockedWord, params, requireAviary, requireMember, requirePermission, requireVerified, userId } from "./access.js";
import { env } from "./env.js";
import { limiter } from "./limits.js";
import { sha256 } from "./totp.js";

type App = typeof apps.$inferSelect;
export const newSecret = () => randomBytes(32).toString("base64url");
const hookUrl = (id: string, secret: string) => `${env.API_URL.replace(/\/+$/, "")}/hooks/${id}/${secret}`;
const matches = (secret: string, hash: string) => timingSafeEqual(Buffer.from(sha256(secret)), Buffer.from(hash));
const posts = limiter(HOOK_POSTS_A_MINUTE, 60_000);

export async function listApps(nestId: string, canSee: (channel: typeof channels.$inferSelect) => boolean): Promise<NestApp[]> {
  const rows = await db.select({ app: apps, channel: channels, by: users.displayName }).from(apps).leftJoin(channels, eq(apps.channelId, channels.id)).leftJoin(users, eq(apps.createdBy, users.id))
    .where(and(eq(apps.workspaceId, nestId), isNull(apps.removedAt))).orderBy(asc(apps.createdAt));
  return rows.map(({ app: a, channel, by }) => ({
    id: a.id, name: a.name, pictureUrl: a.pictureId ? fileUrl(a.pictureId, env.TOKEN_SECRET) : null, channel: channel && canSee(channel) ? { id: channel.id, name: channel.name } : null,
    addedBy: by, createdAt: a.createdAt.toISOString(), lastUsedAt: a.lastUsedAt?.toISOString() ?? null, mentions: a.mentions, switchedOff: !!a.switchedOffAt
  }));
}

class Refused extends Error { constructor(readonly code: number, message: string, readonly wait = 0) { super(message); } }

// Save a message from an app, after the same checks a person's message goes through.
async function post(app: App, given: AppPost): Promise<string> {
  const [channel] = app.channelId ? await db.select().from(channels).where(eq(channels.id, app.channelId)) : [];
  if (!channel) throw new Refused(409, "the channel this app posted in was deleted. Choose another one in Sparrow");
  const { content, card } = given, words = [card?.title, card?.link, content].filter(Boolean).join("\n");
  if (messageTooLong(words, false)) throw new Refused(400, `messages can be up to ${FREE_MESSAGE_WORDS.toLocaleString("en")} words`);
  if (await hasBlockedWord(app.workspaceId, words)) throw new Refused(400, "that contains a word or link that is not allowed in this nest");
  const [[nest], [stored]] = await Promise.all([
    db.select({ automod: workspaces.automod }).from(workspaces).where(eq(workspaces.id, app.workspaceId)),
    db.select().from(appSettings).where(eq(appSettings.key, "system_list"))
  ]);
  const link = linkProblem(words, cleanAutoMod(nest?.automod), cleanSystemList(stored?.value));
  if (link) throw new Refused(400, link);

  const found = parseMentions(content), everyone = app.mentions && (found.everyone || found.here); // an app cannot tell who is here
  const pings = app.mentions ? await peopleToPing(channel, app.id, { everyone, usernames: found.usernames }) : new Set<string>();
  const id = await db.transaction(async (tx) => {
    // Claiming the time of this post holds others back until it is saved, so slow mode counts every one.
    const [ready] = await tx.update(apps).set({ lastUsedAt: sql`now()` })
      .where(and(eq(apps.id, app.id), sql`(${channel.slowModeSeconds}::int = 0 or ${apps.lastUsedAt} is null or ${apps.lastUsedAt} <= now() - make_interval(secs => ${channel.slowModeSeconds}::int))`)).returning({ id: apps.id });
    if (!ready) throw new Refused(429, `slow mode is on in that channel, so one message every ${channel.slowModeSeconds} seconds`, channel.slowModeSeconds);
    // The gateway takes this same lock, so pings from two messages at once cannot wait on each other for ever.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${channel.id}))`);
    const [row] = await tx.insert(messages).values({ channelId: channel.id, appId: app.id, content, cardTitle: card?.title, cardLink: card?.link, cardColour: card?.colour, pingsAll: everyone }).returning({ id: messages.id });
    if (pings.size) {
      await tx.insert(readStates).values([...pings].map((who) => ({ userId: who, channelId: channel.id, mentionCount: 1 })))
        .onConflictDoUpdate({ target: [readStates.userId, readStates.channelId], set: { mentionCount: sql`${readStates.mentionCount} + 1` } });
    }
    return row!.id;
  });
  await publish({ type: "message.posted", channelId: channel.id, messageId: id });
  return id;
}
async function refused(reply: FastifyReply, err: unknown): Promise<FastifyReply> {
  if (!(err instanceof Refused)) throw err;
  if (err.wait) reply.header("retry-after", err.wait);
  return reply.code(err.code).send({ error: err.message });
}

export function registerApps(app: FastifyInstance): void {
  const staff = { preHandler: [requireVerified, requirePermission("manage_apps")] };

  async function find(req: FastifyRequest, reply: FastifyReply): Promise<App | null> {
    const id = params(req).id ?? "";
    const [row] = UUID.test(id) ? await db.select().from(apps).where(and(eq(apps.id, id), eq(apps.workspaceId, accessOf(req).workspaceId), isNull(apps.removedAt))) : [];
    if (!row) await reply.code(404).send({ error: "that app is no longer there" });
    return row ?? null;
  }
  // What staff chose, or the reason it cannot be used. Nobody can give an app more than they may do themselves.
  async function choices(req: FastifyRequest, was?: App): Promise<{ name: string; channelId: string; mentions: boolean; pictureId: string | null } | string> {
    const b = body(req), who = accessOf(req), name = cleanText(b.name, MAX_APP_NAME);
    if (!name) return "give the app a name";
    if (await hasBlockedWord(who.workspaceId, name)) return "that name contains a word that is not allowed here";
    const channelId = String(b.channelId ?? "");
    const [channel] = UUID.test(channelId) ? await db.select().from(channels).where(and(eq(channels.id, channelId), eq(channels.workspaceId, who.workspaceId))) : [];
    if (!channel || channel.kind === "thread" || !canViewChannel(who, channel)) return "choose a channel for it to post in";
    if (channel.id !== was?.channelId && !canPostIn(who, channel)) return "you can only add apps to channels you can post in";
    const mentions = b.mentions === true;
    if (mentions && !was?.mentions && !hasPerm(who.perms, "mention_everyone")) return "you need the Mention everyone permission to let an app notify people";
    let pictureId = was?.pictureId ?? null;
    if (b.attachmentId === null) pictureId = null;
    else if (b.attachmentId !== undefined) {
      const id = String(b.attachmentId);
      const mine = and(eq(attachments.id, id), eq(attachments.uploaderId, userId(req)), eq(attachments.kind, "file"), isNull(attachments.messageId));
      const [file] = UUID.test(id) ? await db.select().from(attachments).where(mine) : [];
      if (!file || !file.mime.startsWith("image/")) return "choose a PNG, JPEG, GIF or WebP image";
      if (file.size > 2 * 1024 * 1024) return "app pictures can be up to 2 MB";
      await db.update(attachments).set({ kind: "app" }).where(mine);
      pictureId = file.id;
    }
    return { name, channelId: channel.id, mentions, pictureId };
  }

  // Everyone in the nest can see which apps are in it.
  app.get("/apps", { preHandler: [requireVerified, requireMember] }, async (req) => ({ apps: await listApps(accessOf(req).workspaceId, (c) => canViewChannel(accessOf(req), c)) }));

  app.post("/apps", staff, async (req, reply) => {
    const nestId = accessOf(req).workspaceId, chosen = await choices(req);
    if (typeof chosen === "string") return reply.code(400).send({ error: chosen });
    const secret = newSecret();
    const added = await db.transaction(async (tx) => {
      await tx.select({ id: workspaces.id }).from(workspaces).where(eq(workspaces.id, nestId)).for("update"); // so adding several at once cannot pass the limit
      const [n] = await tx.select({ n: sql<number>`count(*)::int` }).from(apps).where(and(eq(apps.workspaceId, nestId), isNull(apps.removedAt)));
      return Number(n?.n ?? 0) < MAX_APPS ? (await tx.insert(apps).values({ workspaceId: nestId, createdBy: userId(req), secretHash: sha256(secret), ...chosen }).returning({ id: apps.id }))[0]! : null;
    });
    if (!added) return reply.code(400).send({ error: `a nest can have up to ${MAX_APPS} apps` });
    await audit(req, "app.create", chosen.name);
    return { id: added.id, url: hookUrl(added.id, secret) };
  });

  app.patch("/apps/:id", staff, async (req, reply) => {
    const row = await find(req, reply);
    if (!row) return reply;
    const chosen = await choices(req, row);
    if (typeof chosen === "string") return reply.code(400).send({ error: chosen });
    await db.update(apps).set(chosen).where(eq(apps.id, row.id));
    await audit(req, "app.update", chosen.name);
    return { ok: true };
  });

  // The old link stops working at once.
  app.post("/apps/:id/new-link", staff, async (req, reply) => {
    const row = await find(req, reply);
    if (!row) return reply;
    const secret = newSecret();
    await db.update(apps).set({ secretHash: sha256(secret) }).where(eq(apps.id, row.id));
    await audit(req, "app.link", row.name);
    return { url: hookUrl(row.id, secret) };
  });

  app.post("/apps/:id/test", staff, async (req, reply) => {
    const row = await find(req, reply);
    if (!row) return reply;
    if (row.switchedOffAt) return reply.code(403).send({ error: "this app was switched off by the people who run Sparrow" });
    if (!posts.allow(row.id)) return reply.code(429).send({ error: "that is a lot of messages. Wait a minute and try again" });
    try { await post(row, { content: `This is a test. ${row.name} can post here.`, card: null }); } catch (err) { return refused(reply, err); }
    return { ok: true };
  });

  // Its messages stay, with its name on them.
  app.delete("/apps/:id", staff, async (req, reply) => {
    const row = await find(req, reply);
    if (!row) return reply;
    await db.update(apps).set({ removedAt: new Date(), channelId: null }).where(eq(apps.id, row.id));
    await audit(req, "app.remove", row.name);
    return { ok: true };
  });

  app.post("/aviary/apps/:id/:state", { preHandler: requireAviary("warden") }, async (req, reply) => {
    const { id = "", state } = params(req);
    if (state !== "off" && state !== "on") return reply.code(404).send({ error: "no such action" });
    const [row] = UUID.test(id) ? await db.update(apps).set({ switchedOffAt: state === "off" ? new Date() : null }).where(and(eq(apps.id, id), isNull(apps.removedAt))).returning() : [];
    if (!row) return reply.code(404).send({ error: "that app is no longer there" });
    await auditAviary(req, `app.${state}`, row.workspaceId, row.name);
    return { ok: true };
  });

  // ---------- the links apps post to ----------
  void app.register(async (hooks) => {
    // Kept as text and read in the route, so a mistake in it gets a clear answer.
    hooks.removeAllContentTypeParsers();
    hooks.addContentTypeParser("*", { parseAs: "string" }, (_req, payload, done) => done(null, payload));

    const callers = new WeakMap<FastifyRequest, App>();
    // Checked before the message is read, so nobody without the link can make Sparrow read big ones.
    hooks.addHook("onRequest", async (req, reply) => {
      const { id = "", secret = "" } = params(req);
      const [row] = UUID.test(id) ? await db.select({ app: apps, closedAt: workspaces.closedAt }).from(apps).innerJoin(workspaces, eq(apps.workspaceId, workspaces.id)).where(and(eq(apps.id, id), isNull(apps.removedAt))) : [];
      if (!row || !matches(secret, row.app.secretHash)) return reply.code(404).send({ error: "this link does not work. It may have been replaced or removed" });
      if (row.app.switchedOffAt || row.closedAt) return reply.code(403).send({ error: row.closedAt ? "that nest is closed" : "this app was switched off by the people who run Sparrow" });
      if (!posts.allow(row.app.id)) return reply.code(429).header("retry-after", 60).send({ error: `an app can post ${HOOK_POSTS_A_MINUTE} times a minute` });
      callers.set(req, row.app);
    });

    hooks.post("/hooks/:id/:secret", { bodyLimit: 5 * 1024 * 1024 }, async (req, reply) => { // GitHub sends a lot with some events
      const caller = callers.get(req)!, github = req.headers["x-github-event"];
      let given: unknown;
      try {
        const sent = typeof req.body === "string" ? req.body : "";
        // GitHub's older setting sends a form with the JSON inside it.
        given = JSON.parse(String(req.headers["content-type"]).startsWith("application/x-www-form-urlencoded") ? new URLSearchParams(sent).get("payload") ?? "" : sent);
      } catch { return reply.code(400).send({ error: "that is not JSON Sparrow can read" }); }
      const message = typeof github === "string" ? readGithub(github, given) : readAppPost(given);
      if (!message) return { ok: true, skipped: true }; // a GitHub event Sparrow does not show
      if (typeof message === "string") return reply.code(400).send({ error: message });
      try { return { ok: true, id: await post(caller, message) }; } catch (err) { return refused(reply, err); }
    });
  });
}
