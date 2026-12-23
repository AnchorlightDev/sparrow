// Events in a nest: making them, answering them, and reminding people.
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { and, asc, eq, gt, inArray, isNull, lte, sql } from "drizzle-orm";
import { db, eventReplies, events, memberships, publish, users, workspaces } from "@sparrow/db";
import { EVENT_ANSWERS, EVENT_LINGER_MS, MAX_EVENTS, REMIND_MINUTES, cleanEventTimes, type EventAnswer, type NestEvent } from "@sparrow/shared";
import { UUID, accessOf, audit, auditAviary, body, cleanText, hasBlockedWord, params, requireAviary, requireMember, requirePermission, requireVerified, userId } from "./access.js";

type Row = typeof events.$inferSelect;
const notOver = sql`coalesce(${events.endsAt}, ${events.startsAt} + make_interval(secs => ${EVENT_LINGER_MS / 1000}::int)) > now()`;

export async function listEvents(nestId: string, me: string): Promise<NestEvent[]> {
  const rows = await db.select({ e: events, by: users.displayName }).from(events).leftJoin(users, eq(events.createdBy, users.id))
    .where(and(eq(events.workspaceId, nestId), notOver)).orderBy(asc(events.startsAt), asc(events.id));
  // Only people still in the nest, so the counts are the ones to plan around.
  const replies = rows.length ? await db.select({ eventId: eventReplies.eventId, userId: eventReplies.userId, answer: eventReplies.answer }).from(eventReplies)
    .innerJoin(memberships, and(eq(memberships.userId, eventReplies.userId), eq(memberships.workspaceId, nestId), eq(memberships.banned, false)))
    .where(inArray(eventReplies.eventId, rows.map((r) => r.e.id))).orderBy(asc(eventReplies.createdAt)) : [];
  return rows.map(({ e, by }) => {
    const theirs = replies.filter((r) => r.eventId === e.id), who = (a: EventAnswer) => theirs.filter((r) => r.answer === a).map((r) => r.userId);
    return {
      id: e.id, title: e.title, description: e.description, place: e.place, startsAt: e.startsAt.toISOString(), endsAt: e.endsAt?.toISOString() ?? null,
      cancelled: !!e.cancelledAt, createdBy: by, going: who("going"), interested: who("interested"), mine: (theirs.find((r) => r.userId === me)?.answer as EventAnswer) ?? null
    };
  });
}

// Tell the gateway about events about to start. Each is claimed as it is read,
// so nobody is reminded twice, even with two copies of the API running.
export async function remindEvents(): Promise<string[]> {
  const due = await db.update(events).set({ remindedAt: new Date() }).where(and(
    isNull(events.remindedAt), isNull(events.cancelledAt), gt(events.startsAt, sql`now()`), lte(events.startsAt, sql`now() + make_interval(mins => ${REMIND_MINUTES}::int)`)
  )).returning({ id: events.id });
  for (const { id } of due) await publish({ type: "event.soon", eventId: id });
  return due.map((d) => d.id);
}

export function registerEvents(app: FastifyInstance): void {
  const timer = setInterval(() => void remindEvents().catch((err) => app.log.error(err)), 30_000);
  timer.unref();
  app.addHook("onClose", async () => clearInterval(timer));

  // The event in the URL, if it is in the nest being used.
  async function here(req: FastifyRequest, reply: FastifyReply): Promise<Row | null> {
    const id = params(req).id ?? "";
    const [row] = UUID.test(id) ? await db.select().from(events).where(and(eq(events.id, id), eq(events.workspaceId, accessOf(req).workspaceId))) : [];
    if (!row) await reply.code(404).send({ error: "that event is no longer there" });
    return row ?? null;
  }
  const member = { preHandler: [requireVerified, requireMember] };
  const staff = { preHandler: [requireVerified, requirePermission("manage_events")] };

  // What an event says, or the reason it cannot.
  async function words(req: FastifyRequest) {
    const b = body(req), title = cleanText(b.title, 100), description = cleanText(b.description, 1000), place = cleanText(b.place, 200);
    if (!title) return "an event needs a name";
    if (await hasBlockedWord(accessOf(req).workspaceId, [title, description, place].join("\n"))) return "that contains a word or link that is not allowed here";
    return { title, description, place };
  }

  app.get("/events", member, async (req) => ({ events: await listEvents(accessOf(req).workspaceId, userId(req)) }));

  app.post("/events", staff, async (req, reply) => {
    const nestId = accessOf(req).workspaceId, text = await words(req), times = cleanEventTimes(body(req).startsAt, body(req).endsAt);
    if (typeof text === "string") return reply.code(400).send({ error: text });
    if (typeof times === "string") return reply.code(400).send({ error: times });
    const added = await db.transaction(async (tx) => {
      await tx.select({ id: workspaces.id }).from(workspaces).where(eq(workspaces.id, nestId)).for("update");
      const [n] = await tx.select({ n: sql<number>`count(*)::int` }).from(events).where(and(eq(events.workspaceId, nestId), notOver));
      return Number(n?.n ?? 0) < MAX_EVENTS ? (await tx.insert(events).values({ workspaceId: nestId, createdBy: userId(req), ...text, ...times }).returning({ id: events.id }))[0]! : null;
    });
    if (!added) return reply.code(400).send({ error: `a nest can have up to ${MAX_EVENTS} events coming up` });
    await audit(req, "event.create", text.title);
    await publish({ type: "events", nestId });
    return { id: added.id };
  });

  app.patch("/events/:id", staff, async (req, reply) => {
    const row = await here(req, reply);
    if (!row) return reply;
    if (row.cancelledAt) return reply.code(400).send({ error: "this event was cancelled" });
    const b = body(req), text = await words(req);
    if (typeof text === "string") return reply.code(400).send({ error: text });
    // One already under way can still have its words fixed, as long as its times stay as they are.
    const time = (v: unknown) => (v ? Date.parse(String(v)) : 0);
    const moved = time(b.startsAt) !== row.startsAt.getTime(), same = !moved && time(b.endsAt) === (row.endsAt?.getTime() ?? 0);
    const times = same ? {} : cleanEventTimes(b.startsAt, b.endsAt);
    if (typeof times === "string") return reply.code(400).send({ error: times });
    await db.update(events).set({ ...text, ...times, ...(moved ? { remindedAt: null } : {}) }).where(eq(events.id, row.id));
    await audit(req, "event.update", text.title);
    await publish({ type: "events", nestId: row.workspaceId });
    return { ok: true };
  });

  // Cancelled events stay listed until they would have ended, so people see the news.
  app.post("/events/:id/cancel", staff, async (req, reply) => {
    const row = await here(req, reply);
    if (!row) return reply;
    if (!row.cancelledAt) {
      await db.update(events).set({ cancelledAt: new Date() }).where(eq(events.id, row.id));
      await audit(req, "event.cancel", row.title);
      await publish({ type: "events", nestId: row.workspaceId });
    }
    return { ok: true };
  });

  app.put("/events/:id/reply", member, async (req, reply) => {
    const row = await here(req, reply);
    if (!row) return reply;
    const answer = body(req).answer;
    if (answer !== null && !EVENT_ANSWERS.includes(answer as EventAnswer)) return reply.code(400).send({ error: "choose going, interested or not going" });
    if (row.cancelledAt) return reply.code(400).send({ error: "this event was cancelled" });
    if ((row.endsAt?.getTime() ?? row.startsAt.getTime() + EVENT_LINGER_MS) <= Date.now()) return reply.code(400).send({ error: "this event is over" });
    const mine = { eventId: row.id, userId: userId(req) };
    if (answer === null) await db.delete(eventReplies).where(and(eq(eventReplies.eventId, mine.eventId), eq(eventReplies.userId, mine.userId)));
    else await db.insert(eventReplies).values({ ...mine, answer: answer as string }).onConflictDoUpdate({ target: [eventReplies.eventId, eventReplies.userId], set: { answer: answer as string } });
    await publish({ type: "events", nestId: row.workspaceId });
    return { ok: true };
  });

  app.delete("/aviary/events/:id", { preHandler: requireAviary("warden") }, async (req, reply) => {
    const id = params(req).id ?? "";
    const [gone] = UUID.test(id) ? await db.delete(events).where(eq(events.id, id)).returning() : [];
    if (!gone) return reply.code(404).send({ error: "that event is no longer there" });
    await auditAviary(req, "event.remove", gone.workspaceId, gone.title);
    await publish({ type: "events", nestId: gone.workspaceId });
    return { ok: true };
  });
}
