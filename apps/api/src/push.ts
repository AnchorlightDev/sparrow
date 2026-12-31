// Turning notifications on and off for one device. A device belongs to the
// sign-in that registered it, so signing out also stops its notifications.
import type { FastifyInstance } from "fastify";
import { and, eq, sql } from "drizzle-orm";
import { db, notifyPeople, pushKeys, pushSubscriptions } from "@sparrow/db";
import { encryptPush, isPushEndpoint } from "@sparrow/shared/webpush";
import { UUID, body, requireAuth, sessionId, userId } from "./access.js";

export function registerPush(app: FastifyInstance): void {
  const signedIn = { preHandler: requireAuth };
  const text = (v: unknown) => (typeof v === "string" ? v : "");

  app.get("/push/key", signedIn, async () => ({ key: (await pushKeys()).publicKey }));

  app.post("/push/subscribe", signedIn, async (req, reply) => {
    const b = body(req), endpoint = text(b.endpoint), p256dh = text(b.p256dh), auth = text(b.auth);
    const ignored = [...new Set((Array.isArray(b.ignored) ? b.ignored : []).filter((x): x is string => typeof x === "string" && UUID.test(x)))].slice(0, 500);
    if (!isPushEndpoint(endpoint)) return reply.code(400).send({ error: "this browser's notifications are not supported" });
    try { encryptPush("check", { p256dh, auth }); } catch { return reply.code(400).send({ error: "this browser sent keys that do not work" }); }
    const set = { sessionId: sessionId(req), p256dh, auth, ignored, createdAt: new Date() };
    // One per sign-in, so a browser that changes its address leaves nothing behind.
    await db.transaction(async (tx) => {
      await tx.delete(pushSubscriptions).where(and(eq(pushSubscriptions.sessionId, set.sessionId), sql`${pushSubscriptions.endpoint} <> ${endpoint}`));
      await tx.insert(pushSubscriptions).values({ endpoint, ...set }).onConflictDoUpdate({ target: pushSubscriptions.endpoint, set });
    });
    return { ok: true };
  });

  // Browsers swap a device's address now and then, even while Sparrow is closed.
  // Nobody is signed in there, so knowing the old address and its secret is the proof.
  app.post("/push/renew", async (req, reply) => {
    const b = body(req), endpoint = text(b.endpoint), p256dh = text(b.p256dh), auth = text(b.auth), old = text(b.oldEndpoint), oldAuth = text(b.oldAuth);
    if (!old || !oldAuth || !isPushEndpoint(endpoint)) return reply.code(400).send({ error: "this device is not known" });
    try { encryptPush("check", { p256dh, auth }); } catch { return reply.code(400).send({ error: "this browser sent keys that do not work" }); }
    const known = and(eq(pushSubscriptions.endpoint, old), eq(pushSubscriptions.auth, oldAuth));
    const [device] = await db.select({ id: pushSubscriptions.id }).from(pushSubscriptions).where(known);
    if (!device) return reply.code(404).send({ error: "this device is not known" });
    const [taken] = await db.select({ id: pushSubscriptions.id }).from(pushSubscriptions).where(eq(pushSubscriptions.endpoint, endpoint));
    if (taken && taken.id !== device.id) return reply.code(409).send({ error: "that address is already in use" });
    await db.update(pushSubscriptions).set({ endpoint, p256dh, auth, createdAt: new Date() }).where(eq(pushSubscriptions.id, device.id));
    return { ok: true };
  });

  app.post("/push/unsubscribe", signedIn, async (req) => {
    await db.delete(pushSubscriptions).where(eq(pushSubscriptions.sessionId, sessionId(req)));
    return { ok: true };
  });

  app.post("/push/test", signedIn, async (req, reply) => {
    const [mine] = await db.select({ endpoint: pushSubscriptions.endpoint }).from(pushSubscriptions).where(eq(pushSubscriptions.sessionId, sessionId(req)));
    const sent = mine ? await notifyPeople([userId(req)], { title: "Notifications are working", body: "This is how Sparrow will let you know.", tag: "test", test: true }, { endpoint: mine.endpoint }) : 0;
    return sent ? { ok: true } : reply.code(502).send({ error: "the test could not be sent. Wait a minute and try again" });
  });
}
