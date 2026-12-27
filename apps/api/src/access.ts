// Who is asking, which nest they are asking about, and what they may do there.
import type { FastifyReply, FastifyRequest } from "fastify";
import { and, eq, gt, isNull, or } from "drizzle-orm";
import { db, accessTo, appSettings, auditLog, blockedWords, calendarLinks, leftMutes, memberships, sessions, users, workspaces, type Access } from "@sparrow/db";
import { appRank, builtInWords, cleanAutoMod, cleanSystemList, containsBlockedWord, hasPerm, isStaff, mentionsSite, type AppRole } from "@sparrow/shared";
import { verifyToken, type TokenPayload } from "@sparrow/shared/token";
import { env } from "./env.js";

export const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export const HOME_SLUG = "main";

type Req = FastifyRequest & { user: TokenPayload; access?: Access; appRole?: string };
export const userId = (req: FastifyRequest) => (req as Req).user.userId;
export const sessionId = (req: FastifyRequest) => (req as Req).user.sid!;
export const accessOf = (req: FastifyRequest) => (req as Req).access!;
export const appRoleOf = (req: FastifyRequest) => (req as Req).appRole ?? "member";
export const params = (req: FastifyRequest) => req.params as Record<string, string>;
export const query = (req: FastifyRequest) => (req.query ?? {}) as Record<string, string | undefined>;
export const body = (req: FastifyRequest) => (req.body ?? {}) as Record<string, unknown>;
export const cleanText = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) || null : null);

export { isPremium, premiumEnds } from "@sparrow/shared";

export async function requireAuth(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  const header = req.headers.authorization;
  const payload = header?.startsWith("Bearer ") ? verifyToken(header.slice(7), env.TOKEN_SECRET) : null;
  if (!payload || payload.scope || !payload.sid || !UUID.test(payload.sid)) { await reply.code(401).send({ error: "unauthorized" }); return; }
  const [account] = await db.select({ banned: users.banned, appRole: users.appRole, seen: sessions.lastSeenAt }).from(sessions).innerJoin(users, eq(sessions.userId, users.id))
    .where(and(eq(sessions.id, payload.sid), eq(sessions.userId, payload.userId), gt(sessions.expiresAt, new Date())));
  if (!account) { await reply.code(401).send({ error: "unauthorized" }); return; }
  if (account.banned) { await reply.code(403).send({ error: "this account has been suspended" }); return; }
  if (Date.now() - account.seen.getTime() > 5 * 60_000) await db.update(sessions).set({ lastSeenAt: new Date() }).where(eq(sessions.id, payload.sid));
  (req as Req).user = payload;
  (req as Req).appRole = account.appRole;
}

export async function requireVerified(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  await requireAuth(req, reply);
  if (reply.sent) return;
  const [row] = await db.select({ v: users.emailVerified }).from(users).where(eq(users.id, userId(req)));
  if (!row?.v) await reply.code(403).send({ error: "please verify your email first" });
}

export async function homeNest() {
  const [ws] = await db.select().from(workspaces).where(eq(workspaces.slug, HOME_SLUG));
  return ws ?? null;
}

// The nest a request is about comes from a header. Without one it is the home
// nest, which keeps older copies of the web app working. Routes that act on a
// channel ignore the header and use the nest that channel is in.
export async function loadNest(req: FastifyRequest): Promise<Access | null> {
  const asked = req.headers["x-sparrow-nest"];
  const id = typeof asked === "string" ? asked : (await homeNest())?.id;
  const access = id && UUID.test(id) ? await accessTo(userId(req), id) : null;
  (req as Req).access = access ?? undefined;
  return access;
}

// Work out access to a specific nest, for routes that name one another way.
export async function enterNest(req: FastifyRequest, workspaceId: string): Promise<Access | null> {
  const access = await accessTo(userId(req), workspaceId);
  if (!access?.active) return null;
  (req as Req).access = access;
  return access;
}

export async function requireMember(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  await requireAuth(req, reply);
  if (reply.sent) return;
  const access = await loadNest(req);
  if (!access?.active) await reply.code(403).send({ error: access?.banned ? "you are banned from this nest" : "that nest is not available" });
}

// Gate an endpoint on one permission in the nest (administrator always passes).
export function requirePermission(key: string) {
  return async (req: FastifyRequest, reply: FastifyReply): Promise<void> => {
    await requireMember(req, reply);
    if (!reply.sent && !hasPerm(accessOf(req).perms, key)) await reply.code(403).send({ error: "you do not have permission to do that" });
  };
}

export async function requireAnyStaff(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  await requireMember(req, reply);
  if (!reply.sent && !isStaff(accessOf(req).perms)) await reply.code(403).send({ error: "staff only" });
}

// Gate on app-wide power. Read from the database every time, so taking it away
// works at once.
export function requireAviary(role: Exclude<AppRole, "member">) {
  return async (req: FastifyRequest, reply: FastifyReply): Promise<void> => {
    await requireVerified(req, reply);
    if (!reply.sent && appRank(appRoleOf(req)) < appRank(role)) await reply.code(403).send({ error: role === "keeper" ? "keepers only" : "Aviary staff only" });
  };
}

// Actions inside a nest are logged against it. Aviary actions are logged with
// aviary set; ones about a nest also show in that nest's own log.
export async function audit(req: FastifyRequest, action: string, target?: string | null, detail?: string | null): Promise<void> {
  await db.insert(auditLog).values({ actorId: userId(req), workspaceId: accessOf(req)?.workspaceId ?? null, action, target: target ?? null, detail: detail ?? null });
}
export async function auditAviary(req: FastifyRequest, action: string, workspaceId: string | null, target?: string | null, detail?: string | null): Promise<void> {
  await db.insert(auditLog).values({ actorId: userId(req), aviary: true, workspaceId, action, target: target ?? null, detail: detail ?? null });
}

export async function nameOf(id: string): Promise<string> {
  const [u] = await db.select({ username: users.username, displayName: users.displayName }).from(users).where(eq(users.id, id));
  return u ? (u.username ? `@${u.username}` : u.displayName) : "someone";
}

// The member in the URL, if the caller outranks them in the nest being used.
export async function guardTarget(req: FastifyRequest, reply: FastifyReply): Promise<string | null> {
  const id = (req.params as { id: string }).id;
  const { workspaceId, rank, owner } = accessOf(req);
  const refuse = async (code: number, error: string) => { await reply.code(code).send({ error }); return null; };
  const t = UUID.test(id) ? await accessTo(id, workspaceId) : null;
  if (!t) return refuse(404, "no such member");
  if (t.owner) return refuse(400, "you cannot moderate the nest's owner");
  if (!owner && hasPerm(t.perms, "administrator")) return refuse(400, "you cannot moderate an administrator");
  if (t.rank >= rank) return refuse(400, "you cannot moderate someone at or above your own rank");
  return id;
}
// The person in the URL, if the caller outranks them app-wide.
export async function aviarySubject(req: FastifyRequest, reply: FastifyReply, id = params(req).id) {
  const [u] = id && UUID.test(id) ? await db.select().from(users).where(eq(users.id, id)) : [];
  if (!u) { await reply.code(404).send({ error: "no such person" }); return null; }
  if (u.id === userId(req)) { await reply.code(400).send({ error: "you cannot do that to yourself" }); return null; }
  if (appRank(u.appRole) >= appRank(appRoleOf(req))) { await reply.code(403).send({ error: "you cannot act on Aviary staff at or above your own role" }); return null; }
  return u;
}

// Take someone out of a nest. A mute they still have is kept for if they come
// back, or leaving and rejoining would be a way out of it. Bans keep the row.
export async function dropMember(workspaceId: string, who: string): Promise<void> {
  await db.transaction(async (tx) => {
    const [gone] = await tx.delete(memberships).where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.userId, who), eq(memberships.banned, false))).returning();
    if (gone) await tx.delete(calendarLinks).where(and(eq(calendarLinks.workspaceId, workspaceId), eq(calendarLinks.userId, who)));
    if (!gone?.mutedUntil || gone.mutedUntil.getTime() <= Date.now()) return;
    await tx.insert(leftMutes).values({ workspaceId, userId: who, mutedUntil: gone.mutedUntil })
      .onConflictDoUpdate({ target: [leftMutes.workspaceId, leftMutes.userId], set: { mutedUntil: gone.mutedUntil } });
  });
}

// Checks words against the nest's own filter, if it is on, and the system list.
export async function hasBlockedWord(nestId: string, text: string): Promise<boolean> {
  const [nest] = await db.select({ automod: workspaces.automod }).from(workspaces).where(eq(workspaces.id, nestId));
  const rules = cleanAutoMod(nest?.automod);
  const [stored] = await db.select().from(appSettings).where(eq(appSettings.key, "system_list"));
  const system = cleanSystemList(stored?.value);
  if (mentionsSite(text, system.sites)) return true;
  const words = await db.select({ word: blockedWords.word, nest: blockedWords.workspaceId }).from(blockedWords).where(or(isNull(blockedWords.workspaceId), eq(blockedWords.workspaceId, nestId)));
  return containsBlockedWord(text, words.filter((w) => rules.words || !w.nest).map((w) => w.word), builtInWords(rules, system));
}
