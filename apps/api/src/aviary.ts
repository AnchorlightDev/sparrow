// The Aviary: app-wide administration and moderation across every nest.
//
// Wardens handle reports, messages, people and closing nests. Keepers can also
// delete or hand over nests, choose Aviary staff and change app settings.
// Nobody can act on someone with the same app role or higher, and reading a
// nest's messages is written to the Aviary log every time.
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { and, asc, desc, eq, ilike, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db, accessTo, apps, appSettings, auditLog, blockedWords, channels, loadAccess, loadMessages, memberships, messages, publish, reports, roles, users, workspaces } from "@sparrow/db";
import { APP_ROLE_LABEL, MAX_BLOCKED_WORD, MAX_SYSTEM_SITES, appRank, cleanSite, cleanSystemList, isBuiltIn, type AppRole, type SystemList } from "@sparrow/shared";
import { stopRenewal } from "./billing.js";
import { env } from "./env.js";
import { listEmojis } from "./emojis.js";
import { listApps } from "./apps.js";
import { listEvents } from "./events.js";
import { fileUrl } from "@sparrow/shared/token";
import { HOME_SLUG, UUID, appRoleOf, premiumEnds, auditAviary, aviarySubject as subject, body, cleanText, dropMember, nameOf, params, query, requireAviary, userId } from "./access.js";
import { deleteNest, findNest, giveNest, nestCreation } from "./nests.js";

const PAGE = 50;
const warden = { preHandler: requireAviary("warden") };
const keeper = { preHandler: requireAviary("keeper") };
const like = (v: string) => `%${v.replace(/[\\%_]/g, "\\$&")}%`;
const pageOf = (req: FastifyRequest) => Math.min(10_000, Math.max(0, Math.floor(Number(query(req).page ?? 0)) || 0));

async function systemList(): Promise<SystemList> {
  const [row] = await db.select().from(appSettings).where(eq(appSettings.key, "system_list"));
  return cleanSystemList(row?.value);
}
// One change at a time, so two people editing do not undo each other.
async function changeSystemList(req: FastifyRequest, action: string, entry: string, change: (list: SystemList) => SystemList): Promise<void> {
  const changed = await db.transaction(async (tx) => {
    await tx.insert(appSettings).values({ key: "system_list", value: "{}" }).onConflictDoNothing();
    const [row] = await tx.select().from(appSettings).where(eq(appSettings.key, "system_list")).for("update");
    const before = cleanSystemList(row?.value), after = change(before);
    if (JSON.stringify(before) === JSON.stringify(after)) return false;
    await tx.update(appSettings).set({ value: JSON.stringify(after) }).where(eq(appSettings.key, "system_list"));
    return true;
  });
  if (changed) { await auditAviary(req, action, null, entry); await publish({ type: "settings" }); }
}

export function registerAviary(app: FastifyInstance): void {
  async function nestFor(req: FastifyRequest, reply: FastifyReply) {
    const ws = await findNest(params(req).id);
    if (!ws) await reply.code(404).send({ error: "no such nest" });
    return ws;
  }

  // ---------- overview ----------
  app.get("/aviary/overview", warden, async () => {
    const one = async (q: SQL) => ((await db.execute(q)) as unknown as Record<string, number>[])[0]!;
    const totals = await one(sql`select
      (select count(*) from workspaces)::int as nests, (select count(*) from workspaces where closed_at is not null)::int as closed,
      (select count(*) from users)::int as people, (select count(*) from users where banned)::int as suspended,
      (select count(*) from messages where deleted_at is null)::int as messages, (select count(*) from reports where status = 'open')::int as reports`);
    const days = async (table: SQL, where: SQL) => (await db.execute(sql`
      select to_char(d, 'YYYY-MM-DD') as day, count(t.created_at)::int as count
      from generate_series(current_date - interval '13 day', current_date, interval '1 day') d
      left join ${table} t on t.created_at >= d and t.created_at < d + interval '1 day' and ${where} group by d order by d`)) as unknown as { day: string; count: number }[];
    return { totals, messagesPerDay: [...await days(sql`messages`, sql`t.deleted_at is null`)], joinsPerDay: [...await days(sql`users`, sql`true`)] };
  });

  app.get("/aviary/settings", warden, async () => ({ nestCreation: await nestCreation() }));
  app.put("/aviary/settings", keeper, async (req, reply) => {
    const value = body(req).nestCreation;
    if (value !== "staff" && value !== "everyone") return reply.code(400).send({ error: "choose who can start nests" });
    await db.insert(appSettings).values({ key: "nest_creation", value }).onConflictDoUpdate({ target: appSettings.key, set: { value } });
    await auditAviary(req, "settings.nests", null, null, value === "everyone" ? "everyone can start nests" : "only Aviary staff can start nests");
    return { nestCreation: value };
  });

  // ---------- nests ----------
  const owner = alias(users, "owner");
  const nestRows = (where: SQL | undefined, page: number) => db.select({
    id: workspaces.id, name: workspaces.name, description: workspaces.description, iconId: workspaces.iconId, bannerId: workspaces.bannerId, inviteMessage: workspaces.inviteMessage, slug: workspaces.slug, ownerId: workspaces.ownerId, ownerName: owner.displayName, ownerUsername: owner.username,
    closedAt: workspaces.closedAt, closedReason: workspaces.closedReason, createdAt: workspaces.createdAt,
    members: sql<number>`(select count(*) from memberships mb where mb.workspace_id = ${workspaces.id} and not mb.banned)::int`,
    messages: sql<number>`(select count(*) from messages m join channels c on c.id = m.channel_id where c.workspace_id = ${workspaces.id} and m.deleted_at is null)::int`,
    reports: sql<number>`(select count(*) from reports r where r.workspace_id = ${workspaces.id} and r.status = 'open')::int`,
    lastMessageAt: sql<string | null>`(select to_char(max(m.created_at) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') from messages m join channels c on c.id = m.channel_id where c.workspace_id = ${workspaces.id})`
  }).from(workspaces).leftJoin(owner, eq(workspaces.ownerId, owner.id)).where(where).orderBy(desc(workspaces.createdAt), asc(workspaces.id)).limit(PAGE + 1).offset(page * PAGE);
  const nestOut = ({ slug, iconId, bannerId, closedAt, createdAt, ...r }: Awaited<ReturnType<typeof nestRows>>[number]) => ({ ...r, iconUrl: iconId ? fileUrl(iconId, env.TOKEN_SECRET) : null, bannerUrl: bannerId ? fileUrl(bannerId, env.TOKEN_SECRET) : null, home: slug === HOME_SLUG, closedAt: closedAt?.toISOString() ?? null, createdAt: createdAt.toISOString() });

  app.get("/aviary/nests", warden, async (req) => {
    const q = query(req).q?.trim();
    const rows = await nestRows(q ? or(ilike(workspaces.name, like(q)), ilike(owner.displayName, like(q)), ilike(owner.username, like(q.replace(/^@/, "")))) : undefined, pageOf(req));
    return { nests: rows.slice(0, PAGE).map(nestOut), more: rows.length > PAGE };
  });

  app.get("/aviary/nests/:id", warden, async (req, reply) => {
    const ws = await nestFor(req, reply);
    if (!ws) return reply;
    const [row] = await nestRows(eq(workspaces.id, ws.id), 0);
    const chans = await db.select({ id: channels.id, name: channels.name, kind: channels.kind, visibility: channels.visibility, parentId: channels.parentId,
      // The table is spelled out: a one-table query would print a bare "id", which here means the message's own.
      messages: sql<number>`(select count(*) from messages m where m.channel_id = channels.id and m.deleted_at is null)::int` })
      .from(channels).where(eq(channels.workspaceId, ws.id)).orderBy(asc(channels.position), asc(channels.createdAt));
    const people = await db.select({ id: users.id, displayName: users.displayName, username: users.username, appRole: users.appRole, suspended: users.banned, avatarId: users.avatarId,
      role: memberships.role, roleLabel: roles.label, banned: memberships.banned, mutedUntil: memberships.mutedUntil, joinedAt: memberships.joinedAt })
      .from(memberships).innerJoin(users, eq(memberships.userId, users.id)).leftJoin(roles, and(eq(roles.workspaceId, memberships.workspaceId), eq(roles.name, memberships.role)))
      .where(eq(memberships.workspaceId, ws.id)).orderBy(desc(sql`coalesce(${roles.rank}, 0)`), asc(users.displayName)).limit(500);
    return {
      nest: nestOut(row!), channels: chans, emojis: await listEmojis(ws.id, userId(req)), events: await listEvents(ws.id, userId(req)), apps: await listApps(ws.id, () => true),
      members: people.map(({ avatarId, ...p }) => ({ ...p, avatarUrl: avatarId ? fileUrl(avatarId, env.TOKEN_SECRET) : null, roleLabel: p.id === ws.ownerId ? "Owner" : p.roleLabel ?? p.role, mutedUntil: p.mutedUntil?.toISOString() ?? null, joinedAt: p.joinedAt.toISOString() }))
    };
  });

  app.post("/aviary/nests/:id/close", warden, async (req, reply) => {
    const ws = await nestFor(req, reply);
    if (!ws) return reply;
    if (ws.slug === HOME_SLUG) return reply.code(400).send({ error: "the home nest cannot be closed" });
    const reason = cleanText(body(req).reason, 300);
    if (!reason) return reply.code(400).send({ error: "give a reason. The nest's members will see it" });
    await db.update(workspaces).set({ closedAt: new Date(), closedReason: reason }).where(eq(workspaces.id, ws.id));
    await auditAviary(req, "nest.close", ws.id, ws.name, reason);
    await publish({ type: "nest", nestId: ws.id });
    return { ok: true };
  });
  app.post("/aviary/nests/:id/reopen", warden, async (req, reply) => {
    const ws = await nestFor(req, reply);
    if (!ws) return reply;
    await db.update(workspaces).set({ closedAt: null, closedReason: null }).where(eq(workspaces.id, ws.id));
    await auditAviary(req, "nest.reopen", ws.id, ws.name);
    await publish({ type: "nest", nestId: ws.id });
    return { ok: true };
  });
  app.post("/aviary/nests/:id/owner", keeper, async (req, reply) => {
    const ws = await nestFor(req, reply);
    if (!ws) return reply;
    const to = String(body(req).userId ?? "");
    const problem = UUID.test(to) ? await giveNest(ws, to, true) : "choose who to hand it to";
    if (problem) return reply.code(400).send({ error: problem });
    await auditAviary(req, "nest.owner", ws.id, ws.name, `now ${await nameOf(to)}`);
    return { ok: true };
  });
  app.delete("/aviary/nests/:id", keeper, async (req, reply) => {
    const ws = await nestFor(req, reply);
    if (!ws) return reply;
    if (ws.slug === HOME_SLUG) return reply.code(400).send({ error: "the home nest cannot be deleted" });
    if (body(req).confirm !== ws.name) return reply.code(400).send({ error: "type the nest's name exactly to delete it" });
    await deleteNest(ws);
    await auditAviary(req, "nest.delete", null, ws.name);
    return { ok: true };
  });

  app.post("/aviary/nests/:id/members/:userId/:action", warden, async (req, reply) => {
    const { action, userId: who } = params(req);
    if (action !== "ban" && action !== "unban" && action !== "remove") return reply.code(404).send({ error: "no such action" });
    const ws = await nestFor(req, reply);
    if (!ws) return reply;
    const person = await subject(req, reply, who);
    if (!person) return reply;
    if (!(await accessTo(person.id, ws.id))) return reply.code(404).send({ error: "that person is not in this nest" });
    if (action !== "unban" && ws.ownerId === person.id) return reply.code(400).send({ error: "they own this nest. Hand it to someone else first" });
    const row = and(eq(memberships.workspaceId, ws.id), eq(memberships.userId, person.id));
    if (action === "remove") await dropMember(ws.id, person.id);
    else await db.update(memberships).set({ banned: action === "ban" }).where(row);
    await auditAviary(req, `member.${action}`, ws.id, await nameOf(person.id));
    await publish({ type: "user", userId: person.id, ...(action === "remove" ? { leftNestId: ws.id } : {}) });
    return { ok: true };
  });

  // ---------- messages ----------
  app.get("/aviary/channels/:id/messages", warden, async (req, reply) => {
    const id = params(req).id ?? "";
    const [ch] = UUID.test(id) ? await db.select().from(channels).where(eq(channels.id, id)) : [];
    if (!ch) return reply.code(404).send({ error: "no such channel" });
    const q = query(req);
    const cursor = q.before ?? q.around;
    if (cursor) {
      const [m] = UUID.test(cursor) ? await db.select({ id: messages.id }).from(messages).where(and(eq(messages.id, cursor), eq(messages.channelId, ch.id))) : [];
      if (!m) return reply.code(404).send({ error: "that message is no longer there" });
    }
    await auditAviary(req, "channel.read", ch.workspaceId, `#${ch.name}`, q.before ? "older messages" : null);
    return loadMessages(ch.id, env.TOKEN_SECRET, { before: q.before, around: q.around });
  });

  app.delete("/aviary/messages/:id", warden, async (req, reply) => {
    const id = params(req).id ?? "";
    const [m] = UUID.test(id) ? await db.select({ id: messages.id, authorId: messages.authorId, channelId: messages.channelId, channel: channels.name, workspaceId: channels.workspaceId, appRole: users.appRole, app: apps.name })
      .from(messages).innerJoin(channels, eq(messages.channelId, channels.id)).leftJoin(users, eq(messages.authorId, users.id)).leftJoin(apps, eq(messages.appId, apps.id)).where(and(eq(messages.id, id), isNull(messages.deletedAt))) : [];
    if (!m) return reply.code(404).send({ error: "that message is no longer there" });
    if (m.authorId !== userId(req) && appRank(m.appRole) >= appRank(appRoleOf(req))) return reply.code(403).send({ error: "you cannot act on Aviary staff at or above your own role" });
    await db.update(messages).set({ deletedAt: new Date() }).where(eq(messages.id, m.id));
    await auditAviary(req, "message.delete", m.workspaceId, m.authorId ? await nameOf(m.authorId) : `the app ${m.app}`, `in #${m.channel}`);
    await publish({ type: "message.removed", channelId: m.channelId, messageId: m.id });
    return { ok: true };
  });

  // ---------- reports ----------
  app.get("/aviary/reports", warden, async (req) => {
    const reporter = alias(users, "reporter"), about = alias(users, "about"), handler = alias(users, "handler");
    const resolved = query(req).status === "resolved";
    const rows = await db.select({
      id: reports.id, reason: reports.reason, createdAt: reports.createdAt, handledAt: reports.handledAt, handledBy: handler.displayName,
      nestId: reports.workspaceId, nestName: workspaces.name, channelId: messages.channelId, channelName: channels.name, messageId: reports.messageId,
      snapshot: reports.snapshot, content: messages.content, deletedAt: messages.deletedAt,
      reporterName: reporter.displayName, reportedUserId: reports.reportedUserId, reportedName: sql<string | null>`coalesce(${about.displayName}, ${apps.name} || ' (an app)')`, reportedSuspended: about.banned
    }).from(reports).leftJoin(workspaces, eq(reports.workspaceId, workspaces.id)).leftJoin(messages, eq(reports.messageId, messages.id)).leftJoin(apps, eq(messages.appId, apps.id)).leftJoin(channels, eq(messages.channelId, channels.id))
      .leftJoin(reporter, eq(reports.reporterId, reporter.id)).leftJoin(about, eq(reports.reportedUserId, about.id)).leftJoin(handler, eq(reports.handledBy, handler.id))
      .where(eq(reports.status, resolved ? "resolved" : "open")).orderBy(desc(resolved ? reports.handledAt : reports.createdAt), asc(reports.id)).limit(PAGE + 1).offset(pageOf(req) * PAGE);
    return {
      more: rows.length > PAGE,
      reports: rows.slice(0, PAGE).map(({ snapshot, content, deletedAt, ...r }) => ({
        ...r, content: snapshot ?? content, removed: !!r.messageId && !!deletedAt, createdAt: r.createdAt.toISOString(), handledAt: r.handledAt?.toISOString() ?? null
      }))
    };
  });
  app.post("/aviary/reports/:id/resolve", warden, async (req, reply) => {
    const id = params(req).id ?? "";
    const [r] = UUID.test(id) ? await db.update(reports).set({ status: "resolved", handledBy: userId(req), handledAt: new Date() }).where(and(eq(reports.id, id), eq(reports.status, "open"))).returning() : [];
    if (!r) return reply.code(404).send({ error: "that report was already handled" });
    await auditAviary(req, "report.resolve", r.workspaceId, r.reportedUserId ? await nameOf(r.reportedUserId) : null);
    return { ok: true };
  });

  // ---------- people ----------
  app.get("/aviary/people", warden, async (req) => {
    const q = query(req).q?.trim(), show = query(req).show;
    const isKeeper = appRoleOf(req) === "keeper";
    const rows = await db.select({
      id: users.id, displayName: users.displayName, username: users.username, email: users.email, appRole: users.appRole, suspended: users.banned, mutedUntil: users.mutedUntil, createdAt: users.createdAt, avatarId: users.avatarId, bannerId: users.bannerId, premiumUntil: users.premiumUntil, paidUntil: users.paidUntil, paidStatus: users.paidStatus,
      nests: sql<number>`(select count(*) from memberships mb where mb.user_id = users.id and not mb.banned)::int`,
      reports: sql<number>`(select count(*) from reports r where r.reported_user_id = users.id)::int`,
      warnings: sql<number>`(select count(*) from warnings w where w.user_id = users.id)::int`
    }).from(users).where(and(
      q ? or(ilike(users.displayName, like(q)), ilike(users.username, like(q.replace(/^@/, ""))), isKeeper ? ilike(users.email, like(q)) : undefined) : undefined,
      show === "suspended" ? eq(users.banned, true) : show === "staff" ? inArray(users.appRole, ["warden", "keeper"]) : undefined
    )).orderBy(desc(users.createdAt), asc(users.id)).limit(PAGE + 1).offset(pageOf(req) * PAGE);
    // Email addresses are only for keepers.
    return { more: rows.length > PAGE, people: rows.slice(0, PAGE).map(({ avatarId, bannerId, paidUntil, paidStatus, ...r }) => ({ ...r, avatarUrl: avatarId ? fileUrl(avatarId, env.TOKEN_SECRET) : null, bannerUrl: bannerId ? fileUrl(bannerId, env.TOKEN_SECRET) : null, email: isKeeper ? r.email : null, mutedUntil: r.mutedUntil?.toISOString() ?? null, premiumUntil: premiumEnds({ premiumUntil: r.premiumUntil, paidUntil })?.toISOString() ?? null, given: !!premiumEnds({ premiumUntil: r.premiumUntil, paidUntil: null }), subscribed: !!paidStatus, createdAt: r.createdAt.toISOString() })) };
  });

  app.get("/aviary/people/:id/nests", warden, async (req) => {
    const id = params(req).id ?? "";
    if (!UUID.test(id)) return { nests: [] };
    const access = await loadAccess({ userIds: [id] });
    const names = access.length ? await db.select({ id: workspaces.id, name: workspaces.name }).from(workspaces).where(inArray(workspaces.id, access.map((a) => a.workspaceId))) : [];
    return { nests: access.map((a) => ({ id: a.workspaceId, name: names.find((n) => n.id === a.workspaceId)?.name ?? "", role: a.owner ? "owner" : a.role, banned: a.banned })) };
  });

  app.post("/aviary/people/:id/suspend", warden, async (req, reply) => {
    const u = await subject(req, reply);
    if (!u) return reply;
    const reason = cleanText(body(req).reason, 300);
    if (!reason) return reply.code(400).send({ error: "give a reason for the Aviary log" });
    await db.update(users).set({ banned: true }).where(eq(users.id, u.id));
    const stopped = await stopRenewal(u).then(() => true, (e) => { req.log.error(e); return false; });
    await auditAviary(req, "person.suspend", null, await nameOf(u.id), stopped ? reason : `${reason}. Their Songbird payments could not be stopped, cancel them in Stripe`);
    await publish({ type: "user", userId: u.id });
    return { ok: true };
  });
  app.post("/aviary/people/:id/restore", warden, async (req, reply) => {
    const u = await subject(req, reply);
    if (!u) return reply;
    await db.update(users).set({ banned: false }).where(eq(users.id, u.id));
    await auditAviary(req, "person.restore", null, await nameOf(u.id));
    await publish({ type: "user", userId: u.id });
    return { ok: true };
  });
  app.post("/aviary/people/:id/mute", warden, async (req, reply) => {
    const u = await subject(req, reply);
    if (!u) return reply;
    const minutes = Math.min(525_600, Math.max(0, Math.floor(Number(body(req).minutes)) || 0)); // 0 = unmute
    await db.update(users).set({ mutedUntil: minutes ? new Date(Date.now() + minutes * 60_000) : null }).where(eq(users.id, u.id));
    await auditAviary(req, minutes ? "person.mute" : "person.unmute", null, await nameOf(u.id), minutes ? `${minutes} minutes` : null);
    return { ok: true };
  });
  app.post("/aviary/people/:id/role", keeper, async (req, reply) => {
    // Not subject(): a keeper has to be able to stand another keeper down. They
    // cannot change themselves, so there is always at least one keeper left.
    const id = params(req).id ?? "", role = String(body(req).role ?? "") as AppRole;
    if (!Object.hasOwn(APP_ROLE_LABEL, role)) return reply.code(400).send({ error: "no such role" });
    if (id === userId(req)) return reply.code(400).send({ error: "ask another keeper to change your role" });
    const [u] = UUID.test(id) ? await db.select().from(users).where(eq(users.id, id)) : [];
    if (!u) return reply.code(404).send({ error: "no such person" });
    if (role !== "member" && (u.banned || !u.emailVerified)) return reply.code(400).send({ error: "they need a verified account that is not suspended" });
    if (role !== "member" && !u.mfaEnabled) return reply.code(400).send({ error: "they need to set up two-factor sign-in first" });
    await db.update(users).set({ appRole: role }).where(eq(users.id, u.id));
    await auditAviary(req, "person.role", null, await nameOf(u.id), APP_ROLE_LABEL[role]);
    await publish({ type: "user", userId: u.id });
    return { ok: true };
  });

  // Give someone Songbird by the month, added to what they have. 0 ends it now.
  // Keepers can do this for anyone, themselves and other keepers included.
  app.post("/aviary/people/:id/premium", keeper, async (req, reply) => {
    const id = params(req).id ?? "", months = body(req).months;
    if (typeof months !== "number" || !Number.isInteger(months) || months < 0 || months > 24) return reply.code(400).send({ error: "choose between 1 and 24 months" });
    const [u] = UUID.test(id) ? await db.update(users).set({ premiumUntil: months ? sql`greatest(now(), coalesce(${users.premiumUntil}, now())) + make_interval(months => ${months}::int)` : null }).where(eq(users.id, id)).returning() : [];
    if (!u) return reply.code(404).send({ error: "no such person" });
    await auditAviary(req, months ? "person.premium" : "person.unpremium", null, await nameOf(u.id), months ? `${months} ${months === 1 ? "month" : "months"}` : null);
    await publish({ type: "user", userId: u.id });
    return { premiumUntil: u.premiumUntil?.toISOString() ?? null };
  });

  // ---------- system list: words and sites for every nest ----------
  app.get("/aviary/words", warden, async () => ({ list: await systemList(), words: await db.select({ id: blockedWords.id, word: blockedWords.word }).from(blockedWords).where(isNull(blockedWords.workspaceId)).orderBy(asc(blockedWords.word)) }));
  app.post("/aviary/words", warden, async (req, reply) => {
    const word = cleanText(body(req).word, MAX_BLOCKED_WORD)?.toLowerCase();
    if (!word) return reply.code(400).send({ error: "word required" });
    await db.insert(blockedWords).values({ word }).onConflictDoNothing();
    await auditAviary(req, "filter.add", null, word);
    await publish({ type: "settings" });
    return { ok: true };
  });
  app.delete("/aviary/words/:id", warden, async (req) => {
    const id = params(req).id ?? "";
    const [gone] = UUID.test(id) ? await db.delete(blockedWords).where(and(eq(blockedWords.id, id), isNull(blockedWords.workspaceId))).returning() : [];
    if (gone) { await auditAviary(req, "filter.remove", null, gone.word); await publish({ type: "settings" }); }
    return { ok: true };
  });

  app.post("/aviary/sites", warden, async (req, reply) => {
    const site = cleanSite(body(req).site);
    if (!site) return reply.code(400).send({ error: "enter a site, such as example.com" });
    if ((await systemList()).sites.length >= MAX_SYSTEM_SITES) return reply.code(400).send({ error: `you can list up to ${MAX_SYSTEM_SITES} sites` });
    await changeSystemList(req, "filter.add", site, (l) => ({ ...l, sites: [...l.sites.filter((s) => s !== site), site].sort() }));
    return { ok: true };
  });
  app.delete("/aviary/sites/:site", warden, async (req) => {
    const site = params(req).site ?? "";
    await changeSystemList(req, "filter.remove", site, (l) => ({ ...l, sites: l.sites.filter((s) => s !== site) }));
    return { ok: true };
  });
  // Allow one of the entries that come with Sparrow, or block it again.
  app.put("/aviary/built-in", warden, async (req, reply) => {
    const { entry, blocked } = body(req);
    if (typeof entry !== "string" || !isBuiltIn(entry) || typeof blocked !== "boolean") return reply.code(400).send({ error: "that is not on a built-in list" });
    await changeSystemList(req, blocked ? "filter.block" : "filter.allow", entry, (l) => ({ ...l, allowed: [...l.allowed.filter((w) => w !== entry), ...(blocked ? [] : [entry])] }));
    return { ok: true };
  });

  // ---------- log ----------
  app.get("/aviary/log", warden, async (req) => {
    const rows = await db.select({ id: auditLog.id, action: auditLog.action, target: auditLog.target, detail: auditLog.detail, createdAt: auditLog.createdAt, actorName: users.displayName, nestName: workspaces.name })
      .from(auditLog).leftJoin(users, eq(auditLog.actorId, users.id)).leftJoin(workspaces, eq(auditLog.workspaceId, workspaces.id))
      .where(eq(auditLog.aviary, true)).orderBy(desc(auditLog.createdAt), asc(auditLog.id)).limit(PAGE + 1).offset(pageOf(req) * PAGE);
    return { more: rows.length > PAGE, entries: rows.slice(0, PAGE).map((r) => ({ ...r, actorName: r.actorName ?? "Former member", createdAt: r.createdAt.toISOString() })) };
  });
}
