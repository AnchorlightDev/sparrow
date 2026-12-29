// Nests: making, joining, leaving and looking after them.
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { and, asc, desc, eq, gt, isNull, lt, or, sql, inArray } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { db, accessTo, appSettings, channels, invites, joinRequests, loadAccess, memberships, publish, roles, users, workspaces } from "@sparrow/db";
import { MAX_INVITE_MESSAGE, MAX_NEST_NAME, canViewChannel, hasPerm, isAviaryStaff, isNotifyLevel, startingLevel } from "@sparrow/shared";
import { isPremium, HOME_SLUG, UUID, accessOf, appRoleOf, audit, auditAviary, body, cleanText, dropMember, enterNest, homeNest, params, requireAuth, requirePermission, requireVerified, userId } from "./access.js";
import { fileUrl } from "@sparrow/shared/token";
import { env } from "./env.js";
import { limiter } from "./limits.js";
import { invitePreview } from "./preview.js";
import { REST_DAYS, askToJoin, letIn, requestOf } from "./requests.js";

const FREE_NESTS = 1, MAX_OWNED = 10; // the second is for Songbird
const DAY = 24 * 60 * 60 * 1000;
type Nest = typeof workspaces.$inferSelect;
const requestsMade = limiter(10, 60 * 60 * 1000); // each one notifies staff
const iconUrl = (ws: Nest) => (ws.iconId ? fileUrl(ws.iconId, env.TOKEN_SECRET) : null);

// What the owner's Songbird adds to a nest. Kept, but not shown, once it ends.
type Extras = { bannerUrl: string | null; inviteMessage: string | null };
const saved = (ws: Nest): Extras => ({ bannerUrl: ws.bannerId ? fileUrl(ws.bannerId, env.TOKEN_SECRET) : null, inviteMessage: ws.inviteMessage });
async function songbirdOwners(nests: Nest[]): Promise<Set<string>> {
  const ids = [...new Set(nests.filter((w) => w.bannerId || w.inviteMessage).map((w) => w.ownerId).filter((x): x is string => !!x))];
  return new Set((ids.length ? await db.select().from(users).where(inArray(users.id, ids)) : []).filter((u) => isPremium(u)).map((u) => u.id));
}
const shown = (ws: Nest, owners: Set<string>): Extras => (ws.ownerId && owners.has(ws.ownerId) ? saved(ws) : { bannerUrl: null, inviteMessage: null });

export type NestCreation = "staff" | "everyone";
export async function nestCreation(): Promise<NestCreation> {
  const [row] = await db.select().from(appSettings).where(eq(appSettings.key, "nest_creation"));
  return row?.value === "staff" ? "staff" : "everyone";
}

const SYSTEM_ROLES = [
  { name: "admin", label: "Admin", color: "#B5CF72", rank: 100, permissions: ["administrator"] },
  { name: "moderator", label: "Moderator", color: "#6EA8FF", rank: 50, permissions: ["manage_invites", "manage_channels", "manage_messages", "mute_members", "ban_members", "view_reports", "view_staff_channels"] },
  { name: "member", label: "Member", color: null, rank: 0, permissions: [] as string[] }
];

// Every nest has the built-in roles and a general channel. Safe to repeat.
async function furnish(workspaceId: string): Promise<void> {
  await db.insert(roles).values(SYSTEM_ROLES.map((r) => ({ ...r, permissions: JSON.stringify(r.permissions), workspaceId, isSystem: true }))).onConflictDoNothing();
  const [general] = await db.select({ id: channels.id }).from(channels).where(and(eq(channels.workspaceId, workspaceId), eq(channels.name, "general"), sql`${channels.kind} <> 'thread'`));
  if (!general) await db.insert(channels).values({ workspaceId, name: "general" });
}

export async function ensureHomeNest(): Promise<Nest> {
  await db.insert(workspaces).values({ name: "Sparrow", slug: HOME_SLUG }).onConflictDoNothing();
  const ws = await homeNest();
  if (!ws) throw new Error("failed to create the home nest");
  await furnish(ws.id);
  return ws;
}

export async function deleteNest(ws: Nest): Promise<void> {
  // The rest goes with the nest. Its files are cleared by the hourly sweep, and
  // reports keep the snapshot of what was reported.
  await db.transaction(async (tx) => {
    await tx.delete(roles).where(eq(roles.workspaceId, ws.id));
    await tx.delete(workspaces).where(eq(workspaces.id, ws.id));
  });
  await publish({ type: "nest", nestId: ws.id });
}

type Reader = Pick<typeof db, "select">;
// Why someone cannot own another nest, or null if they can. The home nest does
// not count, and Aviary staff have no limit. People whose Songbird ends keep the
// nests they have.
async function nestLimit(who: string, from: Reader = db): Promise<"premium" | "full" | null> {
  const [u] = await from.select().from(users).where(eq(users.id, who));
  if (!u || isAviaryStaff(u.appRole)) return null;
  const owned = (await from.select({ slug: workspaces.slug }).from(workspaces).where(eq(workspaces.ownerId, who))).filter((w) => w.slug !== HOME_SLUG).length;
  return isPremium(u) ? (owned >= MAX_OWNED ? "full" : null) : owned >= FREE_NESTS ? "premium" : null;
}

// Hand a nest to one of its members. The previous owner stays on as an admin.
// People could collect free nests by passing them around, so only the Aviary goes past the limit.
export async function giveNest(ws: Nest, to: string, pastLimit = false): Promise<string | null> {
  const access = await accessTo(to, ws.id);
  if (!access || access.banned) return "that person is not in this nest";
  const [account] = await db.select({ banned: users.banned }).from(users).where(eq(users.id, to));
  if (account?.banned) return "that account is suspended";
  const full = await db.transaction(async (tx) => {
    // Counted while holding their account, as when starting a nest, so two at once cannot both fit.
    await tx.select({ id: users.id }).from(users).where(eq(users.id, to)).for("update");
    if (!pastLimit && await nestLimit(to, tx)) return true;
    await tx.update(memberships).set({ role: "admin", mutedUntil: null }).where(and(eq(memberships.workspaceId, ws.id), eq(memberships.userId, to)));
    if (ws.ownerId) await tx.update(memberships).set({ role: "admin" }).where(and(eq(memberships.workspaceId, ws.id), eq(memberships.userId, ws.ownerId)));
    await tx.update(workspaces).set({ ownerId: to }).where(eq(workspaces.id, ws.id));
    return false;
  });
  if (full) return "they cannot own another nest without Songbird, or already own the most allowed";
  await publish({ type: "nest", nestId: ws.id });
  return null;
}

export async function findNest(id: string | undefined): Promise<Nest | null> {
  const [ws] = id && UUID.test(id) ? await db.select().from(workspaces).where(eq(workspaces.id, id)) : [];
  return ws ?? null;
}

export function registerNests(app: FastifyInstance): void {
  // The nest in the URL, if this person is an active member of it.
  async function mine(req: FastifyRequest, reply: FastifyReply): Promise<Nest | null> {
    const ws = await findNest(params(req).id);
    if (ws && await enterNest(req, ws.id)) return ws;
    await reply.code(404).send({ error: "that nest is not available" });
    return null;
  }

  app.get("/nests", { preHandler: requireAuth }, async (req) => {
    const me = userId(req);
    const access = new Map((await loadAccess({ userIds: [me] })).filter((a) => !a.banned).map((a) => [a.workspaceId, a]));
    const rows = await db.select().from(workspaces).innerJoin(memberships, eq(memberships.workspaceId, workspaces.id)).where(eq(memberships.userId, me)).orderBy(asc(memberships.joinedAt), asc(workspaces.createdAt));
    const activity = (await db.execute(sql`
      select c.workspace_id as nest, c.id, coalesce(rs.mention_count, 0)::int as mentions,
        exists (select 1 from messages m where m.channel_id = c.id and m.deleted_at is null and not m.system and m.author_id is distinct from ${me}
          and m.created_at > coalesce(rs.last_read_at, greatest(mb.joined_at, w.read_tracking_since))) as unread
      from memberships mb join workspaces w on w.id = mb.workspace_id join channels c on c.workspace_id = w.id
      left join read_states rs on rs.channel_id = c.id and rs.user_id = mb.user_id
      where mb.user_id = ${me}`)) as unknown as { nest: string; id: string; mentions: number; unread: boolean }[];
    const songbird = await songbirdOwners(rows.map((r) => r.workspaces));
    const creation = await nestCreation();
    const limit = await nestLimit(me);
    const open = new Set((access.size ? await db.select().from(channels).where(inArray(channels.workspaceId, [...access.keys()])) : []).filter((c) => canViewChannel(access.get(c.workspaceId)!, c)).map((c) => c.id));
    return {
      canCreate: creation === "everyone" || isAviaryStaff(appRoleOf(req)), needsPremium: limit === "premium",
      nests: rows.filter((r) => access.has(r.workspaces.id)).map(({ workspaces: w, memberships: m }) => {
        const a = access.get(w.id)!;
        const seen = activity.filter((x) => x.nest === w.id && open.has(x.id));
        return {
          id: w.id, name: w.name, description: w.description, iconUrl: iconUrl(w), bannerUrl: shown(w, songbird).bannerUrl, ...(a.owner ? { saved: saved(w) } : {}), home: w.slug === HOME_SLUG, approval: w.approveMembers, owner: a.owner, closed: a.closed, closedReason: w.closedReason, notify: m.notify ?? startingLevel(a.owner),
          unread: seen.some((x) => x.unread), mentions: seen.reduce((n, x) => n + Number(x.mentions), 0)
        };
      })
    };
  });

  app.post("/nests", { preHandler: requireVerified }, async (req, reply) => {
    const me = userId(req);
    const name = cleanText(body(req).name, MAX_NEST_NAME);
    if (!name) return reply.code(400).send({ error: "give your nest a name" });
    const staff = isAviaryStaff(appRoleOf(req));
    if (!staff) {
      if (await nestCreation() !== "everyone") return reply.code(403).send({ error: "only Aviary staff can start new nests at the moment" });
      const [author] = await db.select({ mutedUntil: users.mutedUntil }).from(users).where(eq(users.id, me));
      if (author?.mutedUntil && author.mutedUntil.getTime() > Date.now()) return reply.code(403).send({ error: "you are currently muted" });
    }
    // Counted and added while holding their account, so two quick requests cannot both be the first.
    const made = await db.transaction(async (tx) => {
      await tx.select({ id: users.id }).from(users).where(eq(users.id, me)).for("update");
      const limit = await nestLimit(me, tx);
      return limit ? { limit } : { ws: (await tx.insert(workspaces).values({ name, description: cleanText(body(req).description, 300), slug: randomBytes(9).toString("hex"), ownerId: me }).returning())[0]! };
    });
    if ("limit" in made) return reply.code(403).send({ error: made.limit === "premium" ? "you already have your free nest. Starting more needs Songbird" : `you can own up to ${MAX_OWNED} nests` });
    const ws = made.ws;
    await furnish(ws.id);
    await db.insert(memberships).values({ workspaceId: ws.id, userId: me, role: "admin", welcomedAt: new Date() });
    await enterNest(req, ws.id);
    await audit(req, "nest.create", name);
    await publish({ type: "nest", nestId: ws.id });
    return { nest: { id: ws.id, name } };
  });

  app.patch("/nests/:id", { preHandler: requireAuth }, async (req, reply) => {
    const ws = await mine(req, reply);
    if (!ws) return reply;
    if (!hasPerm(accessOf(req).perms, "manage_nest")) return reply.code(403).send({ error: "you do not have permission to do that" });
    const b = body(req);
    const set: Partial<typeof workspaces.$inferInsert> = {};
    if ("name" in b) {
      const name = b.name === ws.name ? ws.name : cleanText(b.name, MAX_NEST_NAME); // an older, longer name may stay
      if (!name) return reply.code(400).send({ error: "a nest needs a name" });
      set.name = name;
    }
    if ("description" in b) set.description = cleanText(b.description, 300);
    if ("approval" in b) {
      if (typeof b.approval !== "boolean") return reply.code(400).send({ error: "choose whether to approve new members" });
      if (b.approval && ws.slug === HOME_SLUG) return reply.code(400).send({ error: "everyone with an account joins the home nest, so it cannot approve members" });
      set.approveMembers = b.approval;
    }
    // The welcome on the nest's invites. Like the banner, it is the owner's and needs Songbird, but can always be cleared.
    if ("inviteMessage" in b) {
      if (!accessOf(req).owner) return reply.code(403).send({ error: "only the owner can change the invite message" });
      set.inviteMessage = cleanText(b.inviteMessage, MAX_INVITE_MESSAGE);
      const [owner] = await db.select().from(users).where(eq(users.id, userId(req)));
      if (set.inviteMessage && !(owner && isPremium(owner))) return reply.code(403).send({ error: "personal invites are part of Songbird" });
    }
    if (!Object.keys(set).length) return { ok: true };
    await db.update(workspaces).set(set).where(eq(workspaces.id, ws.id));
    await audit(req, "nest.update", set.name ?? ws.name, Object.keys(set).join(", "));
    await publish({ type: "nest", nestId: ws.id });
    return { ok: true };
  });

  app.delete("/nests/:id", { preHandler: requireVerified }, async (req, reply) => {
    const ws = await mine(req, reply);
    if (!ws) return reply;
    if (!accessOf(req).owner) return reply.code(403).send({ error: "only the owner can delete a nest" });
    if (ws.slug === HOME_SLUG) return reply.code(400).send({ error: "the home nest cannot be deleted" });
    if (body(req).confirm !== ws.name) return reply.code(400).send({ error: "type the nest's name exactly to delete it" });
    await deleteNest(ws);
    // The nest's own log goes with it, so the Aviary keeps a note.
    await auditAviary(req, "nest.delete", null, ws.name, "by its owner");
    return { ok: true };
  });

  app.put("/nests/:id/notify", { preHandler: requireAuth }, async (req, reply) => {
    const level = body(req).level, me = userId(req);
    if (!isNotifyLevel(level)) return reply.code(400).send({ error: "choose all messages, mentions or nothing" });
    const ws = await findNest(params(req).id);
    if (!ws || !(await accessTo(me, ws.id))?.active) return reply.code(404).send({ error: "that nest is not available" });
    await db.update(memberships).set({ notify: level }).where(and(eq(memberships.workspaceId, ws.id), eq(memberships.userId, me)));
    return { ok: true };
  });

  app.post("/nests/:id/leave", { preHandler: requireAuth }, async (req, reply) => {
    const ws = await findNest(params(req).id);
    const access = ws && await accessTo(userId(req), ws.id);
    // A closed nest can still be left, but leaving must not wipe out a ban.
    if (!ws || !access || access.banned) return reply.code(404).send({ error: "that nest is not available" });
    if (access.owner) return reply.code(400).send({ error: "hand the nest to someone else before you leave" });
    await dropMember(ws.id, userId(req));
    await publish({ type: "user", userId: userId(req), leftNestId: ws.id });
    return { ok: true };
  });

  app.post("/nests/:id/owner", { preHandler: requireVerified }, async (req, reply) => {
    const ws = await mine(req, reply);
    if (!ws) return reply;
    if (!accessOf(req).owner) return reply.code(403).send({ error: "only the owner can hand over a nest" });
    const to = String(body(req).userId ?? "");
    const problem = UUID.test(to) ? await giveNest(ws, to) : "choose who to hand it to";
    if (problem) return reply.code(400).send({ error: problem });
    await audit(req, "nest.owner", ws.name);
    return { ok: true };
  });

  // ---------- invites ----------
  app.get("/admin/invites", { preHandler: requirePermission("manage_invites") }, async (req) => {
    const rows = await db.select({ code: invites.code, uses: invites.uses, maxUses: invites.maxUses, expiresAt: invites.expiresAt, createdAt: invites.createdAt, createdBy: users.displayName })
      .from(invites).leftJoin(users, eq(invites.createdBy, users.id)).where(eq(invites.workspaceId, accessOf(req).workspaceId)).orderBy(desc(invites.createdAt));
    return { invites: rows.map((r) => ({ ...r, expiresAt: r.expiresAt?.toISOString() ?? null, createdAt: r.createdAt.toISOString() })) };
  });

  app.post("/admin/invites", { preHandler: requirePermission("manage_invites") }, async (req) => {
    const given = Number(body(req).days ?? 7), asked = Number.isFinite(given) ? given : 7;
    const days = Math.min(365, Math.max(0, Math.floor(asked))); // 0 = never expires
    const maxUses = Math.min(10_000, Math.max(0, Math.floor(Number(body(req).maxUses ?? 0)) || 0)) || null;
    const [row] = await db.insert(invites).values({
      code: randomBytes(9).toString("base64url"), workspaceId: accessOf(req).workspaceId, createdBy: userId(req), maxUses, expiresAt: days ? new Date(Date.now() + days * DAY) : null
    }).returning();
    await audit(req, "invite.create", null, [days ? `${days} days` : "no expiry", maxUses ? `${maxUses} uses` : "unlimited uses"].join(", "));
    return { code: row!.code };
  });

  app.delete("/admin/invites/:code", { preHandler: requirePermission("manage_invites") }, async (req) => {
    const gone = await db.delete(invites).where(and(eq(invites.code, params(req).code ?? ""), eq(invites.workspaceId, accessOf(req).workspaceId))).returning();
    if (gone.length) await audit(req, "invite.cancel");
    return { ok: true };
  });

  const usable = and(or(isNull(invites.expiresAt), gt(invites.expiresAt, sql`now()`)), or(isNull(invites.maxUses), lt(invites.uses, invites.maxUses)));
  async function openInvite(code: string | undefined) {
    const [row] = await db.select({ nest: workspaces }).from(invites).innerJoin(workspaces, eq(invites.workspaceId, workspaces.id)).where(and(eq(invites.code, code ?? ""), usable, isNull(workspaces.closedAt)));
    return row?.nest ?? null;
  }

  const invited = async (ws: Nest | null) => ws && { name: ws.name, description: ws.description, ...shown(ws, await songbirdOwners([ws])) };

  // Open to anyone holding the link, as chat apps read it without an account. Only what the nest shows to people it invites.
  app.get("/invites/:code/preview", async (req, reply) => {
    const code = params(req).code ?? "";
    return reply.type("text/html; charset=utf-8").header("x-content-type-options", "nosniff").send(invitePreview(code, await invited(await openInvite(code))));
  });

  app.get("/invites/:code", { preHandler: requireAuth }, async (req, reply) => {
    const ws = await openInvite(params(req).code);
    if (!ws) return reply.code(404).send({ error: "that invite has expired or was cancelled" });
    const [n] = await db.select({ n: sql<number>`count(*)::int` }).from(memberships).where(and(eq(memberships.workspaceId, ws.id), eq(memberships.banned, false)));
    return { nest: { id: ws.id, name: ws.name, description: ws.description, iconUrl: iconUrl(ws), ...shown(ws, await songbirdOwners([ws])), members: Number(n?.n ?? 0), joined: !!(await accessTo(userId(req), ws.id))?.active, approval: ws.approveMembers, waiting: (await requestOf(ws.id, userId(req))) === "waiting" } };
  });

  app.post("/invites/:code/join", { preHandler: requireVerified }, async (req, reply) => {
    const me = userId(req);
    const ws = await openInvite(params(req).code);
    if (!ws) return reply.code(404).send({ error: "that invite has expired or was cancelled" });
    const before = await accessTo(me, ws.id);
    if (before?.banned) return reply.code(403).send({ error: "you are banned from this nest" });
    if (!before) {
      const asked = ws.approveMembers ? await requestOf(ws.id, me) : null;
      if (asked === "waiting") return { nest: { id: ws.id, name: ws.name }, waiting: true };
      if (asked === "declined") return reply.code(403).send({ error: `this nest did not approve your last request. You can ask again ${REST_DAYS} days after it` });
      if (ws.approveMembers && !requestsMade.allow(me)) return reply.code(429).send({ error: "you have asked to join a lot of nests. Try again in an hour" });
      const ok = await db.transaction(async (tx) => {
        const added = ws.approveMembers ? await askToJoin(tx, ws.id, me, cleanText(body(req).note, 200)) : await letIn(tx, ws.id, me);
        if (!added) return true; // done in another tab a moment ago
        const used = await tx.update(invites).set({ uses: sql`${invites.uses} + 1` }).where(and(eq(invites.code, params(req).code!), usable)).returning();
        if (!used.length) tx.rollback();
        return true;
      }).catch((err: unknown) => { if ((err as Error).name === "TransactionRollbackError" || /rollback/i.test((err as Error).message)) return false; throw err; });
      if (!ok) return reply.code(404).send({ error: "that invite has expired or was cancelled" });
      if (ws.approveMembers) {
        await publish({ type: "request", nestId: ws.id, userId: me, approved: false });
        return { nest: { id: ws.id, name: ws.name }, waiting: true };
      }
      await publish({ type: "user", userId: me });
    }
    return { nest: { id: ws.id, name: ws.name } };
  });
}
