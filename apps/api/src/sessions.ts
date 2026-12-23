// Sign-ins. Every token names a row in the sessions table, so ending the row
// ends the sign-in at once, on the API and on the live connection. We keep the
// kind of browser, a random key it made up, and when it was used, and never an
// address or location.
import type { FastifyInstance, FastifyRequest } from "fastify";
import { and, desc, eq, gt, lt, ne } from "drizzle-orm";
import { db, publish, sessions } from "@sparrow/db";
import { signToken } from "@sparrow/shared/token";
import { UUID, params, requireAuth, sessionId, userId } from "./access.js";
import { deviceKey, forgetDevice, forgetOtherDevices, noteDevice } from "./devices.js";
import { env } from "./env.js";

const WEEK = 7 * 24 * 60 * 60 * 1000;

export function deviceName(agent: string | undefined): string {
  const pick = (list: [RegExp, string][]) => list.find(([re]) => re.test(agent ?? ""))?.[1];
  const browser = pick([[/Edg(e|A|iOS)?\//, "Edge"], [/OPR\//, "Opera"], [/SamsungBrowser\//, "Samsung Internet"], [/(Firefox|FxiOS)\//, "Firefox"], [/(Chrome|CriOS)\//, "Chrome"], [/Safari\//, "Safari"]]);
  const system = pick([[/Windows/, "Windows"], [/Android/, "Android"], [/iPhone/, "iPhone"], [/iPad/, "iPad"], [/Mac OS X/, "Mac"], [/CrOS/, "ChromeOS"], [/Linux/, "Linux"]]);
  return browser && system ? `${browser} on ${system}` : browser ?? system ?? "Unknown device";
}

type Person = { id: string; displayName: string };
const sign = (user: Person, sid: string, expiresAt: Date) => signToken({ userId: user.id, displayName: user.displayName, exp: expiresAt.getTime(), sid }, env.TOKEN_SECRET);

export async function startSession(req: FastifyRequest, user: Person & Parameters<typeof noteDevice>[1]): Promise<string> {
  const device = deviceName(req.headers["user-agent"]);
  await db.delete(sessions).where(lt(sessions.expiresAt, new Date()));
  const expiresAt = new Date(Date.now() + WEEK);
  const [row] = await db.insert(sessions).values({ userId: user.id, device, deviceKey: deviceKey(req), expiresAt }).returning();
  await noteDevice(req, user, device);
  return sign(user, row!.id, expiresAt);
}
// A fresh token for the same sign-in, after a name change.
export async function renewSession(req: FastifyRequest, user: Person): Promise<string> {
  const expiresAt = new Date(Date.now() + WEEK);
  await db.update(sessions).set({ expiresAt }).where(eq(sessions.id, sessionId(req)));
  return sign(user, sessionId(req), expiresAt);
}
export async function endAllSessions(who: string): Promise<void> {
  await db.delete(sessions).where(eq(sessions.userId, who));
  await publish({ type: "sessions", userId: who });
}

export function registerSessions(app: FastifyInstance): void {
  const signedIn = { preHandler: requireAuth };
  app.get("/me/sessions", signedIn, async (req) => {
    const rows = await db.select().from(sessions).where(and(eq(sessions.userId, userId(req)), gt(sessions.expiresAt, new Date()))).orderBy(desc(sessions.lastSeenAt));
    return { sessions: rows.map((r) => ({ id: r.id, device: r.device, createdAt: r.createdAt.toISOString(), lastSeenAt: r.lastSeenAt.toISOString(), current: r.id === sessionId(req) })) };
  });
  app.delete("/me/sessions/:id", signedIn, async (req) => {
    const id = params(req).id ?? "";
    const [ended] = UUID.test(id) ? await db.delete(sessions).where(and(eq(sessions.id, id), eq(sessions.userId, userId(req)))).returning() : [];
    if (ended?.deviceKey) await forgetDevice(userId(req), ended.deviceKey);
    await publish({ type: "sessions", userId: userId(req) });
    return { ok: true };
  });
  app.post("/me/sessions/end-others", signedIn, async (req) => {
    await db.delete(sessions).where(and(eq(sessions.userId, userId(req)), ne(sessions.id, sessionId(req))));
    const [mine] = await db.select({ key: sessions.deviceKey }).from(sessions).where(eq(sessions.id, sessionId(req)));
    await forgetOtherDevices(userId(req), mine?.key ?? null);
    await publish({ type: "sessions", userId: userId(req) });
    return { ok: true };
  });
  app.post("/auth/logout", signedIn, async (req) => {
    await db.delete(sessions).where(eq(sessions.id, sessionId(req)));
    await publish({ type: "sessions", userId: userId(req) });
    return { ok: true };
  });
}
