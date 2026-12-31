// Notifications for people who may not have Sparrow open.
import { and, eq, gt, inArray, ne, not, notExists, sql } from "drizzle-orm";
import { encryptPush, makePushKeys, pushAuthorization, type PushKeys, type PushTarget } from "@sparrow/shared/webpush";
import { db } from "./index.js";
import { appSettings, blocks, pushSubscriptions, sessions, users } from "./schema.js";

export interface Notice {
  title: string; body: string;
  tag: string; // a newer notice with the same tag replaces the older one
  nestId?: string; channelId?: string; events?: boolean; reports?: boolean; requests?: boolean; test?: boolean;
  from?: string; place?: string; // a message: who wrote it and where, so several can share one notification
}

// Made once, on first use, and shared by the API and the gateway. Changing them
// would silently switch notifications off for everyone until they next visit.
let keys: Promise<PushKeys> | null = null;
export function pushKeys(): Promise<PushKeys> {
  keys ??= (async () => {
    await db.insert(appSettings).values({ key: "push_keys", value: JSON.stringify(makePushKeys()) }).onConflictDoNothing();
    const [row] = await db.select().from(appSettings).where(eq(appSettings.key, "push_keys"));
    return JSON.parse(row!.value) as PushKeys;
  })().catch((err) => { keys = null; throw err; });
  return keys;
}

// Push services are busy or out of reach now and then, so those are tried again,
// waiting longer each time. That happens in the background: one slow device must
// not hold up the others.
const WAITS = (process.env.PUSH_RETRY_MS ?? "2000,10000,60000").split(",").map(Number);
// Google can say a phone is gone for a minute after its app was installed again, and
// then accept the very same address. So a new one is tried again before it is given up.
const NEW_MS = 10 * 60_000;
type Device = PushTarget & { id: string; createdAt: Date };
const isBusy = (status: number) => !status || status === 429 || status >= 500;
async function deliver(to: Device, notice: Notice, tries = 0): Promise<boolean> {
  const { status, wait } = await deliverTo(to, notice).catch((err: Error) => { console.error("[sparrow] push failed", err.message); return { status: 0, wait: 0 }; });
  // Someone is waiting to hear how a test went, so that is only tried once.
  if (isBusy(status) && tries < WAITS.length && !notice.test) setTimeout(() => void deliver(to, notice, tries + 1).catch(() => {}), Math.max(WAITS[tries]!, wait)).unref();
  return status >= 200 && status < 300;
}

async function deliverTo(to: Device, notice: Notice): Promise<{ status: number; wait: number }> {
  const vapid = await pushKeys();
  const app = process.env.APP_URL ?? "";
  const res = await fetch(to.endpoint, {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(10_000), body: new Uint8Array(encryptPush(JSON.stringify(notice), to)),
    headers: { "content-encoding": "aes128gcm", "content-type": "application/octet-stream", ttl: "86400", urgency: "high", authorization: pushAuthorization(to.endpoint, vapid, app.startsWith("https:") ? app : "https://sparrowapp.au") }
  });
  // The person took back permission, or cleared the browser. It will never work again.
  if (res.status === 404 || res.status === 410) {
    if (Date.now() - to.createdAt.getTime() < NEW_MS) return { status: 0, wait: 0 };
    console.log(`[sparrow] dropped a device: ${new URL(to.endpoint).hostname} answered ${res.status}`);
    await db.delete(pushSubscriptions).where(eq(pushSubscriptions.id, to.id));
  }
  else if (!res.ok) console.error(`[sparrow] push service ${new URL(to.endpoint).hostname} answered ${res.status}`);
  return { status: res.status, wait: Math.min(Number(res.headers.get("retry-after")) || 0, 300) * 1000 };
}

// Best effort, and never throws: a notification must not get in the way of a message.
// Skips people on do not disturb and anyone who blocked the author.
export async function notifyPeople(userIds: string[], notice: Notice, from: { authorId?: string; endpoint?: string } = {}): Promise<number> {
  if (!userIds.length) return 0;
  try {
    const rows = await db.select({ id: pushSubscriptions.id, endpoint: pushSubscriptions.endpoint, p256dh: pushSubscriptions.p256dh, auth: pushSubscriptions.auth, createdAt: pushSubscriptions.createdAt }).from(pushSubscriptions)
      .innerJoin(sessions, eq(pushSubscriptions.sessionId, sessions.id)).innerJoin(users, eq(sessions.userId, users.id))
      .where(and(inArray(users.id, userIds), eq(users.banned, false), gt(sessions.expiresAt, new Date()),
        notice.test ? undefined : ne(users.status, "dnd"),
        from.authorId ? not(sql`${from.authorId}::uuid = any(${pushSubscriptions.ignored})`) : undefined,
        from.authorId ? notExists(db.select({ one: sql`1` }).from(blocks).where(and(eq(blocks.userId, users.id), eq(blocks.blockedId, from.authorId)))) : undefined,
        from.endpoint ? eq(pushSubscriptions.endpoint, from.endpoint) : undefined));
    let sent = 0;
    for (let i = 0; i < rows.length; i += 20) {
      const done = await Promise.allSettled(rows.slice(i, i + 20).map((r) => deliver(r, notice)));
      for (const d of done) if (d.status === "rejected") console.error("[sparrow] push failed", (d.reason as Error)?.message); else if (d.value) sent++;
    }
    return sent;
  } catch (err) { console.error("[sparrow] could not send notifications", err); return 0; }
}
