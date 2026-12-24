// Asking to join a nest that approves its members, and staff letting people in.
import type { FastifyInstance } from "fastify";
import { and, asc, eq, gt, isNull, lte, or, sql } from "drizzle-orm";
import { db, joinRequests, leftMutes, memberships, publish, users } from "@sparrow/db";
import { fileUrl } from "@sparrow/shared/token";
import { UUID, accessOf, audit, nameOf, params, requireAuth, requirePermission, userId } from "./access.js";
import { env } from "./env.js";

export const REST_DAYS = 7; // how long someone who was turned down waits before asking again
const restEnds = sql`now() - make_interval(days => ${REST_DAYS})`;
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
const theirs = (nestId: string, who: string) => and(eq(joinRequests.workspaceId, nestId), eq(joinRequests.userId, who));

export async function requestOf(nestId: string, who: string): Promise<"waiting" | "declined" | null> {
  const [r] = await db.select({ declinedAt: joinRequests.declinedAt }).from(joinRequests).where(and(theirs(nestId, who), or(isNull(joinRequests.declinedAt), gt(joinRequests.declinedAt, restEnds))));
  return r ? (r.declinedAt ? "declined" : "waiting") : null;
}

// Both say whether anything changed, as the same person may be doing it in two tabs.
export async function askToJoin(tx: Tx, nestId: string, who: string, note: string | null): Promise<boolean> {
  await tx.delete(joinRequests).where(and(theirs(nestId, who), lte(joinRequests.declinedAt, restEnds)));
  return !!(await tx.insert(joinRequests).values({ workspaceId: nestId, userId: who, note }).onConflictDoNothing().returning()).length;
}
export async function letIn(tx: Tx, nestId: string, who: string): Promise<boolean> {
  // A mute they left with is still theirs.
  const [left] = await tx.delete(leftMutes).where(and(eq(leftMutes.workspaceId, nestId), eq(leftMutes.userId, who))).returning();
  await tx.delete(joinRequests).where(theirs(nestId, who));
  return !!(await tx.insert(memberships).values({ workspaceId: nestId, userId: who, mutedUntil: left?.mutedUntil }).onConflictDoNothing().returning()).length;
}

export function registerRequests(app: FastifyInstance): void {
  const staff = { preHandler: requirePermission("manage_invites") };

  app.get("/admin/requests", staff, async (req) => {
    const rows = await db.select({ id: users.id, displayName: users.displayName, username: users.username, avatarId: users.avatarId, joinedAt: users.createdAt, note: joinRequests.note, at: joinRequests.createdAt })
      .from(joinRequests).innerJoin(users, eq(joinRequests.userId, users.id))
      .where(and(eq(joinRequests.workspaceId, accessOf(req).workspaceId), isNull(joinRequests.declinedAt), eq(users.banned, false))).orderBy(asc(joinRequests.createdAt)).limit(200);
    return { requests: rows.map(({ avatarId, ...r }) => ({ ...r, avatarUrl: avatarId ? fileUrl(avatarId, env.TOKEN_SECRET) : null })) };
  });

  app.post("/admin/requests/:id/approve", staff, async (req, reply) => {
    const nestId = accessOf(req).workspaceId, who = params(req).id ?? "";
    // Taking the request first means two staff cannot both answer it.
    const ok = UUID.test(who) && await db.transaction(async (tx) => {
      const [asked] = await tx.delete(joinRequests).where(and(theirs(nestId, who), isNull(joinRequests.declinedAt))).returning();
      const [person] = asked ? await tx.select({ banned: users.banned }).from(users).where(eq(users.id, who)) : [];
      return !!person && !person.banned && letIn(tx, nestId, who);
    });
    if (!ok) return reply.code(404).send({ error: "that request is no longer waiting" });
    await audit(req, "member.approve", await nameOf(who));
    await publish({ type: "user", userId: who });
    await publish({ type: "request", nestId, userId: who, approved: true });
    return { ok: true };
  });

  app.post("/admin/requests/:id/decline", staff, async (req, reply) => {
    const nestId = accessOf(req).workspaceId, who = params(req).id ?? "";
    const done = UUID.test(who) ? await db.update(joinRequests).set({ declinedAt: new Date() }).where(and(theirs(nestId, who), isNull(joinRequests.declinedAt))).returning() : [];
    if (!done.length) return reply.code(404).send({ error: "that request is no longer waiting" });
    await audit(req, "member.decline", await nameOf(who));
    return { ok: true };
  });

  // Changing your mind. One that was turned down stays, or this would be a way to ask again at once.
  app.delete("/nests/:id/request", { preHandler: requireAuth }, async (req) => {
    const id = params(req).id ?? "";
    if (UUID.test(id)) await db.delete(joinRequests).where(and(theirs(id, userId(req)), isNull(joinRequests.declinedAt)));
    return { ok: true };
  });
}
