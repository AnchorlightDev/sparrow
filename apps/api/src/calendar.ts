// A nest's events as a calendar people can follow in Google, Apple or Outlook.
// Each person has their own link, which only works while they are in the nest.
import type { FastifyInstance } from "fastify";
import { and, asc, eq, sql } from "drizzle-orm";
import { db, accessTo, calendarLinks, events, users, workspaces } from "@sparrow/db";
import { EVENT_LINGER_MS, calendarText, eventDates, type EventRepeat } from "@sparrow/shared";
import { accessOf, params, requireMember, requireVerified, userId } from "./access.js";
import { newSecret } from "./apps.js";
import { env } from "./env.js";
import { limiter } from "./limits.js";
import { sha256 } from "./totp.js";

const reads = limiter(30, 60_000);
const KEPT_DAYS = 30; // how long an event stays in calendars once it is over

export function registerCalendar(app: FastifyInstance): void {
  const member = { preHandler: [requireVerified, requireMember] };
  const mine = (me: string, nestId: string) => and(eq(calendarLinks.userId, me), eq(calendarLinks.workspaceId, nestId));

  app.get("/events/calendar", member, async (req) => {
    const [link] = await db.select().from(calendarLinks).where(mine(userId(req), accessOf(req).workspaceId));
    return { link: link ? { createdAt: link.createdAt.toISOString(), lastUsedAt: link.lastUsedAt?.toISOString() ?? null } : null };
  });
  // Shown this once. Asking again makes a new one, and the old one stops working.
  app.post("/events/calendar", member, async (req) => {
    const secret = newSecret(), secretHash = sha256(secret);
    await db.insert(calendarLinks).values({ userId: userId(req), workspaceId: accessOf(req).workspaceId, secretHash })
      .onConflictDoUpdate({ target: [calendarLinks.workspaceId, calendarLinks.userId], set: { secretHash, createdAt: new Date(), lastUsedAt: null } });
    return { url: `${env.API_URL.replace(/\/+$/, "")}/calendar/${secret}.ics` };
  });
  app.delete("/events/calendar", member, async (req) => {
    await db.delete(calendarLinks).where(mine(userId(req), accessOf(req).workspaceId));
    return { ok: true };
  });

  // Calendar apps cannot sign in, so the secret in the link says who is asking.
  app.get("/calendar/:file", async (req, reply) => {
    const secretHash = sha256((params(req).file ?? "").replace(/\.ics$/, ""));
    const [link] = await db.select({ userId: calendarLinks.userId, nestId: workspaces.id, name: workspaces.name, banned: users.banned, verified: users.emailVerified })
      .from(calendarLinks).innerJoin(users, eq(calendarLinks.userId, users.id)).innerJoin(workspaces, eq(calendarLinks.workspaceId, workspaces.id)).where(eq(calendarLinks.secretHash, secretHash));
    const access = link && !link.banned && link.verified ? await accessTo(link.userId, link.nestId) : null;
    if (!link || !access?.active) return reply.code(404).send({ error: "this calendar link no longer works" });
    if (!reads.allow(secretHash)) return reply.code(429).header("retry-after", 60).send({ error: "that is too often. Try again in a minute" });
    await db.update(calendarLinks).set({ lastUsedAt: new Date() }).where(eq(calendarLinks.secretHash, secretHash));
    const rows = await db.select().from(events).where(and(eq(events.workspaceId, link.nestId),
      sql`coalesce(${events.endsAt}, ${events.startsAt} + make_interval(secs => ${EVENT_LINGER_MS / 1000}::int)) > now() - make_interval(days => ${KEPT_DAYS}::int)`)).orderBy(asc(events.startsAt), asc(events.id));
    const dates = rows.flatMap((e) => eventDates({ ...e, repeats: e.repeats as EventRepeat | null, cancelled: !!e.cancelledAt }));
    return reply.header("content-type", "text/calendar; charset=utf-8").header("cache-control", "private, no-cache").send(calendarText(dates, link.name));
  });
}
