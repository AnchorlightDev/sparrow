// Warnings: a recorded step between a quiet word and a mute. Nest staff give
// them for their own nest, Aviary staff for the whole app. The person has to
// acknowledge each one, and sees who it came from only as "the nest" or "the Aviary".
import type { FastifyInstance } from "fastify";
import { and, asc, desc, eq, isNull, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db, publish, users, warnings, workspaces } from "@sparrow/db";
import { UUID, accessOf, audit, auditAviary, aviarySubject, body, cleanText, guardTarget, nameOf, params, requireAuth, requireAviary, requirePermission, userId } from "./access.js";

const NO_REASON = "give a reason, they will see it";

export function registerWarnings(app: FastifyInstance): void {
  const issuer = alias(users, "issuer");
  // What staff see: every detail, newest first.
  async function history(where: SQL | undefined) {
    const rows = await db.select({
      id: warnings.id, reason: warnings.reason, aviary: warnings.aviary, nestName: workspaces.name, issuedBy: issuer.displayName,
      createdAt: warnings.createdAt, acknowledgedAt: warnings.acknowledgedAt
    }).from(warnings).leftJoin(workspaces, eq(warnings.workspaceId, workspaces.id)).leftJoin(issuer, eq(warnings.issuedBy, issuer.id))
      .where(where).orderBy(desc(warnings.createdAt), asc(warnings.id)).limit(100);
    return rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString(), acknowledgedAt: r.acknowledgedAt?.toISOString() ?? null }));
  }
  async function withdraw(warningId: string | undefined, where: SQL | undefined): Promise<boolean> {
    if (!warningId || !UUID.test(warningId)) return false;
    return (await db.delete(warnings).where(and(eq(warnings.id, warningId), where)).returning({ id: warnings.id })).length > 0;
  }

  // ---------- the person warned ----------
  app.get("/me/warnings", { preHandler: requireAuth }, async (req) => {
    const rows = await db.select({ id: warnings.id, reason: warnings.reason, aviary: warnings.aviary, nestName: workspaces.name, createdAt: warnings.createdAt })
      .from(warnings).leftJoin(workspaces, eq(warnings.workspaceId, workspaces.id))
      .where(and(eq(warnings.userId, userId(req)), isNull(warnings.acknowledgedAt))).orderBy(asc(warnings.createdAt), asc(warnings.id)).limit(20);
    return { warnings: rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() })) };
  });
  app.post("/me/warnings/:id/acknowledge", { preHandler: requireAuth }, async (req) => {
    const id = params(req).id ?? "";
    if (UUID.test(id)) await db.update(warnings).set({ acknowledgedAt: new Date() }).where(and(eq(warnings.id, id), eq(warnings.userId, userId(req)), isNull(warnings.acknowledgedAt)));
    return { ok: true };
  });

  // ---------- nest staff ----------
  const nestStaff = { preHandler: requirePermission("mute_members") };
  app.get("/admin/members/:id/warnings", nestStaff, async (req) => {
    const id = params(req).id ?? "";
    return { warnings: UUID.test(id) ? await history(and(eq(warnings.userId, id), eq(warnings.workspaceId, accessOf(req).workspaceId))) : [] };
  });
  app.post("/admin/members/:id/warnings", nestStaff, async (req, reply) => {
    const id = await guardTarget(req, reply);
    if (!id) return reply;
    const reason = cleanText(body(req).reason, 300);
    if (!reason) return reply.code(400).send({ error: NO_REASON });
    await db.insert(warnings).values({ workspaceId: accessOf(req).workspaceId, userId: id, issuedBy: userId(req), reason });
    await audit(req, "member.warn", await nameOf(id), reason);
    await publish({ type: "user", userId: id });
    return { ok: true };
  });
  app.delete("/admin/members/:id/warnings/:warningId", nestStaff, async (req, reply) => {
    const id = await guardTarget(req, reply);
    if (!id) return reply;
    if (!(await withdraw(params(req).warningId, and(eq(warnings.userId, id), eq(warnings.workspaceId, accessOf(req).workspaceId))))) return reply.code(404).send({ error: "that warning is no longer there" });
    await audit(req, "member.unwarn", await nameOf(id));
    await publish({ type: "user", userId: id });
    return { ok: true };
  });

  // ---------- the Aviary ----------
  const warden = { preHandler: requireAviary("warden") };
  app.get("/aviary/people/:id/warnings", warden, async (req) => {
    const id = params(req).id ?? "";
    return { warnings: UUID.test(id) ? await history(eq(warnings.userId, id)) : [] };
  });
  app.post("/aviary/people/:id/warnings", warden, async (req, reply) => {
    const u = await aviarySubject(req, reply);
    if (!u) return reply;
    const reason = cleanText(body(req).reason, 300);
    if (!reason) return reply.code(400).send({ error: NO_REASON });
    await db.insert(warnings).values({ aviary: true, userId: u.id, issuedBy: userId(req), reason });
    await auditAviary(req, "person.warn", null, await nameOf(u.id), reason);
    await publish({ type: "user", userId: u.id });
    return { ok: true };
  });
  app.delete("/aviary/people/:id/warnings/:warningId", warden, async (req, reply) => {
    const u = await aviarySubject(req, reply);
    if (!u) return reply;
    if (!(await withdraw(params(req).warningId, eq(warnings.userId, u.id)))) return reply.code(404).send({ error: "that warning is no longer there" });
    await auditAviary(req, "person.unwarn", null, await nameOf(u.id));
    await publish({ type: "user", userId: u.id });
    return { ok: true };
  });
}
