// Events in a nest: making them, answering them, and reminding people.
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { and, asc, eq, gt, inArray, isNotNull, isNull, lte, or, sql } from "drizzle-orm";
import { db, eventReplies, events, memberships, publish, users, workspaces } from "@sparrow/db";
import { EVENT_ANSWERS, EVENT_LINGER_MS, EVENT_REPEATS, MAX_EVENTS, REMIND_MINUTES, cleanEventTimes, isRepeat, nextStart, type EventAnswer, type EventRepeat, type NestEvent } from "@sparrow/shared";
import { UUID, accessOf, audit, auditAviary, body, cleanText, hasBlockedWord, params, requireAviary, requireMember, requirePermission, requireVerified, userId } from "./access.js";

type Row = typeof events.$inferSelect;
const isOver = (e: Pick<Row, "startsAt" | "endsAt">) => (e.endsAt?.getTime() ?? e.startsAt.getTime() + EVENT_LINGER_MS) <= Date.now();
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
      repeats: e.repeats as EventRepeat | null, timezone: e.timezone, cancelled: !!e.cancelledAt, createdBy: by, going: who("going"), interested: who("interested"), mine: (theirs.find((r) => r.userId === me)?.answer as EventAnswer) ?? null
    };
  });
}

// Once a repeating event is over or cancelled, add the next one. "repeats" moves from the
// old one to the new one, so each is followed once, even with two copies of the API running.
export async function repeatEvents(): Promise<number> {
  const done = and(isNotNull(events.repeats), or(isNotNull(events.cancelledAt), sql`not (${notOver})`));
  let added = 0;
  for (const { id } of await db.select({ id: events.id }).from(events).where(done)) {
    const nestId = await db.transaction(async (tx) => {
      const [e] = await tx.select().from(events).where(and(eq(events.id, id), done)).for("update");
      if (!e || !isRepeat(e.repeats)) return null;
      await tx.update(events).set({ repeats: null }).where(eq(events.id, id));
      const startsAt = nextStart(e.startsAt, e.repeats, e.timezone ?? "UTC");
      await tx.insert(events).values({
        workspaceId: e.workspaceId, title: e.title, description: e.description, place: e.place, createdBy: e.createdBy, repeats: e.repeats, timezone: e.timezone,
        startsAt, endsAt: e.endsAt && new Date(startsAt.getTime() + e.endsAt.getTime() - e.startsAt.getTime())
      });
      return e.workspaceId;
    });
    if (!nestId) continue;
    added++;
    await publish({ type: "events", nestId });
  }
  return added;
}

// How an event repeats, or the reason it cannot. Nothing said leaves it as it was.
function cleanRepeat(b: Record<string, unknown>, times: Pick<Row, "startsAt" | "endsAt">, was?: Row): Pick<Row, "repeats" | "timezone"> | string {
  const repeats = b.repeats === undefined ? was?.repeats ?? null : b.repeats || null;
  if (!repeats) return { repeats: null, timezone: null };
  if (!isRepeat(repeats)) return "choose how often it repeats";
  if (times.endsAt && times.endsAt.getTime() - times.startsAt.getTime() >= EVENT_REPEATS[repeats] * 86_400_000) return "it needs to end before the next one starts";
  // Fixing the words from somewhere else does not change whose clock it keeps to.
  if (was?.timezone && repeats === was.repeats && times.startsAt.getTime() === was.startsAt.getTime()) return { repeats, timezone: was.timezone };
  const timezone = typeof b.timezone === "string" ? b.timezone : was?.timezone ?? "";
  try { new Intl.DateTimeFormat("en", { timeZone: timezone }); } catch { return "that time zone does not work"; }
  return timezone ? { repeats, timezone } : "that time zone does not work";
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
  const timer = setInterval(() => void repeatEvents().then(remindEvents).catch((err) => app.log.error(err)), 30_000);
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
    const repeat = cleanRepeat(body(req), times);
    if (typeof repeat === "string") return reply.code(400).send({ error: repeat });
    const added = await db.transaction(async (tx) => {
      await tx.select({ id: workspaces.id }).from(workspaces).where(eq(workspaces.id, nestId)).for("update");
      const [n] = await tx.select({ n: sql<number>`count(*)::int` }).from(events).where(and(eq(events.workspaceId, nestId), notOver));
      return Number(n?.n ?? 0) < MAX_EVENTS ? (await tx.insert(events).values({ workspaceId: nestId, createdBy: userId(req), ...text, ...times, ...repeat }).returning({ id: events.id }))[0]! : null;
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
    if (isOver(row)) return reply.code(400).send({ error: "this event is over" }); // the next one has taken its place
    const b = body(req), text = await words(req);
    if (typeof text === "string") return reply.code(400).send({ error: text });
    // One already under way can still have its words fixed, as long as its times stay as they are.
    const time = (v: unknown) => (v ? Date.parse(String(v)) : 0);
    const moved = time(b.startsAt) !== row.startsAt.getTime(), same = !moved && time(b.endsAt) === (row.endsAt?.getTime() ?? 0);
    const times = same ? {} : cleanEventTimes(b.startsAt, b.endsAt);
    if (typeof times === "string") return reply.code(400).send({ error: times });
    const repeat = cleanRepeat(b, { ...row, ...times }, row);
    if (typeof repeat === "string") return reply.code(400).send({ error: repeat });
    // Only if it is still as it was read: once it is over, the next one carries the repeating on.
    const [saved] = await db.update(events).set({ ...text, ...times, ...repeat, ...(moved ? { remindedAt: null } : {}) })
      .where(and(eq(events.id, row.id), isNull(events.cancelledAt), notOver, sql`${events.repeats} is not distinct from ${row.repeats}`)).returning({ id: events.id });
    if (!saved) return reply.code(409).send({ error: "this event changed while you were editing it. Open it again to see how it is now" });
    await audit(req, "event.update", text.title);
    await publish({ type: "events", nestId: row.workspaceId });
    return { ok: true };
  });

  // Cancelled events stay listed until they would have ended, so people see the news.
  // A repeating one carries on from its next date, unless all of them are cancelled.
  app.post("/events/:id/cancel", staff, async (req, reply) => {
    const row = await here(req, reply);
    if (!row) return reply;
    if (!row.cancelledAt) {
      if (isOver(row)) return reply.code(400).send({ error: "this event is over" });
      const all = body(req).all === true;
      await db.update(events).set({ cancelledAt: new Date(), ...(all ? { repeats: null } : {}) }).where(eq(events.id, row.id));
      await audit(req, "event.cancel", row.repeats && all ? `${row.title} (all of them)` : row.title);
      if (row.repeats && !all) await repeatEvents();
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
    if (isOver(row)) return reply.code(400).send({ error: "this event is over" });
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
