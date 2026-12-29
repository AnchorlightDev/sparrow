// Paying for Songbird through Stripe. People pay, change card and cancel on
// Stripe's own pages, so no card details ever reach Sparrow. Whenever anything
// may have changed we ask Stripe what the person has now and copy that, so late,
// repeated or out of order notices cannot leave the wrong answer behind.
import type { FastifyInstance } from "fastify";
import { createHmac, timingSafeEqual } from "node:crypto";
import { eq } from "drizzle-orm";
import { db, publish, users } from "@sparrow/db";
import { isPremium, requireAuth, requireVerified, userId } from "./access.js";
import { env } from "./env.js";

const DAY = 24 * 60 * 60 * 1000;
const FAILED_GRACE = 7 * DAY; // time to fix a card while Stripe keeps trying it
export const billingOn = () => !!(env.STRIPE_SECRET_KEY && env.STRIPE_WEBHOOK_SECRET && env.STRIPE_PRICE_ID);

type User = typeof users.$inferSelect;
interface Period { current_period_start?: number; current_period_end?: number }
interface Subscription extends Period { id: string; status: string; cancel_at_period_end: boolean; items: { data: Period[] } }
class StripeError extends Error { constructor(message: string, readonly code?: string) { super(message); } }

async function stripe<T>(method: "GET" | "POST" | "DELETE", path: string, fields: Record<string, string> = {}, once?: string): Promise<T> {
  const form = new URLSearchParams(fields).toString();
  const res = await fetch(`https://api.stripe.com/v1${path}${method === "GET" && form ? `?${form}` : ""}`, {
    method, body: method === "POST" ? form : undefined, signal: AbortSignal.timeout(15_000),
    headers: { authorization: `Bearer ${env.STRIPE_SECRET_KEY}`, "stripe-version": "2024-06-20", "content-type": "application/x-www-form-urlencoded", ...(once ? { "idempotency-key": once } : {}) }
  });
  const data = await res.json().catch(() => ({})) as { error?: { message?: string; code?: string } };
  if (!res.ok) throw new StripeError(`Stripe answered ${res.status}: ${data.error?.message ?? "no reason given"}`, data.error?.code);
  return data as T;
}

// The customer was deleted in Stripe, or belongs to the test keys used before.
const gone = (e: unknown) => e instanceof StripeError && e.code === "resource_missing";
const subscriptions = async (customer: string) => (await stripe<{ data: Subscription[] }>("GET", "/subscriptions", { customer, limit: "100" })).data;

// Copy what Stripe says someone has onto their account.
async function sync(user: Pick<User, "id" | "stripeCustomerId">): Promise<string | null> {
  let paidUntil: Date | null = null, paidStatus: string | null = null;
  const found = user.stripeCustomerId ? await subscriptions(user.stripeCustomerId).catch((e) => { if (gone(e)) return []; throw e; }) : [];
  for (const s of found) {
    // Newer Stripe versions keep the dates on the item instead.
    const start = (s.current_period_start ?? s.items.data[0]?.current_period_start ?? 0) * 1000, end = (s.current_period_end ?? s.items.data[0]?.current_period_end ?? 0) * 1000;
    const status = ["active", "trialing"].includes(s.status) ? (s.cancel_at_period_end ? "ending" : "renewing") : ["past_due", "unpaid"].includes(s.status) ? "failed" : null;
    if (!status) continue;
    // Stripe moves the dates on before the money arrives, so a failed payment counts from the start.
    const until = new Date(status !== "failed" ? end : s.status === "past_due" ? start + FAILED_GRACE : start);
    if (!paidUntil || until > paidUntil) { paidUntil = until; paidStatus = status; }
  }
  const [before] = await db.select().from(users).where(eq(users.id, user.id));
  await db.update(users).set({ paidUntil, paidStatus }).where(eq(users.id, user.id));
  // Everyone in their nests sees the Songbird mark come or go.
  if (before && isPremium(before) !== isPremium({ ...before, paidUntil })) await publish({ type: "user", userId: user.id });
  return paidStatus;
}

async function customerFor(user: User): Promise<string> {
  if (user.stripeCustomerId) return user.stripeCustomerId;
  const { id } = await stripe<{ id: string }>("POST", "/customers", { email: user.email, "metadata[sparrow_user]": user.id }, `sparrow-customer-${user.id}`);
  await db.update(users).set({ stripeCustomerId: id }).where(eq(users.id, user.id));
  return id;
}

const closeCheckouts = async (customer: string) => {
  for (const s of (await stripe<{ data: { id: string }[] }>("GET", "/checkout/sessions", { customer, status: "open" })).data) await stripe("POST", `/checkout/sessions/${s.id}/expire`);
};
// Before an account is deleted: nothing may charge them, now or later.
export async function endBilling(user: Pick<User, "id" | "stripeCustomerId">): Promise<void> {
  if (!user.stripeCustomerId || !env.STRIPE_SECRET_KEY) return;
  await closeCheckouts(user.stripeCustomerId).catch((e) => { if (!gone(e)) throw e; });
  await stopRenewal(user);
}

// Someone who is suspended cannot sign in to cancel, so stop charging them. What they
// paid for runs out by itself. If a payment failed, Stripe would keep trying their card,
// so that one ends now.
export async function stopRenewal(user: Pick<User, "id" | "stripeCustomerId">): Promise<void> {
  if (!user.stripeCustomerId || !env.STRIPE_SECRET_KEY) return;
  const theirs = await subscriptions(user.stripeCustomerId).catch((e) => { if (gone(e)) return []; throw e; });
  for (const s of theirs) if (["past_due", "unpaid"].includes(s.status)) await stripe("DELETE", `/subscriptions/${s.id}`); else if (!s.cancel_at_period_end) await stripe("POST", `/subscriptions/${s.id}`, { cancel_at_period_end: "true" });
  await sync(user);
}

export function verifySignature(payload: Buffer, header: string, secret: string, now = Date.now()): boolean {
  const parts = header.split(",").map((p) => p.trim().split("="));
  const time = parts.find(([k]) => k === "t")?.[1] ?? "";
  if (!/^\d+$/.test(time) || Math.abs(now / 1000 - Number(time)) > 300) return false;
  const expected = createHmac("sha256", secret).update(`${time}.`).update(payload).digest();
  return parts.some(([k, v]) => { const given = Buffer.from(k === "v1" ? v ?? "" : "", "hex"); return given.length === expected.length && timingSafeEqual(given, expected); });
}

interface Price { amount: number; currency: string; interval: string }
let known: { price: Price; at: number } | null = null;
async function price(): Promise<Price> {
  if (known && Date.now() - known.at < 10 * 60_000) return known.price;
  const p = await stripe<{ unit_amount: number | null; currency: string; recurring: { interval: string } | null }>("GET", `/prices/${encodeURIComponent(env.STRIPE_PRICE_ID)}`);
  if (p.unit_amount === null || !p.recurring) throw new Error("STRIPE_PRICE_ID has to be a fixed, recurring price");
  known = { price: { amount: p.unit_amount, currency: p.currency, interval: p.recurring.interval }, at: Date.now() };
  return known.price;
}

export function registerBilling(app: FastifyInstance): void {
  const load = async (id: string) => (await db.select().from(users).where(eq(users.id, id)))[0]!;
  const DOWN = { error: "payments are not available right now. Please try again later" };

  app.get("/premium", { preHandler: requireAuth }, async (req) => {
    if (!billingOn()) return { price: null };
    return { price: await price().catch((e) => { req.log.error(e); return null; }) };
  });

  app.post("/me/premium/checkout", { preHandler: requireVerified }, async (req, reply) => {
    if (!billingOn()) return reply.code(404).send({ error: "Songbird is not on sale here" });
    const start = async (again: boolean): Promise<string | null> => {
      const user = await load(userId(req));
      if (await sync(user)) return null;
      try {
        const customer = await customerFor(user);
        // An older checkout page left open could otherwise be paid as well.
        await closeCheckouts(customer);
        return (await stripe<{ url: string }>("POST", "/checkout/sessions", {
          mode: "subscription", customer, "line_items[0][price]": env.STRIPE_PRICE_ID, "line_items[0][quantity]": "1",
          success_url: `${env.APP_URL}/?premium=paid`, cancel_url: env.APP_URL
        })).url;
      } catch (e) {
        if (again || !user.stripeCustomerId || !gone(e)) throw e;
        await db.update(users).set({ stripeCustomerId: null }).where(eq(users.id, user.id));
        return start(true);
      }
    };
    try {
      const url = await start(false);
      return url ? { url } : reply.code(409).send({ error: "you already have a subscription" });
    } catch (e) { req.log.error(e); return reply.code(502).send(DOWN); }
  });

  // Stripe's own page for changing card, seeing receipts and cancelling.
  app.post("/me/premium/manage", { preHandler: requireAuth }, async (req, reply) => {
    const { stripeCustomerId: customer } = await load(userId(req));
    if (!billingOn() || !customer) return reply.code(404).send({ error: "you do not have a subscription" });
    try { return { url: (await stripe<{ url: string }>("POST", "/billing_portal/sessions", { customer, return_url: env.APP_URL })).url }; }
    catch (e) { req.log.error(e); return reply.code(502).send(DOWN); }
  });

  // Coming back from paying: do not wait for Stripe's notice to arrive.
  app.post("/me/premium/refresh", { preHandler: requireAuth }, async (req, reply) => {
    if (!billingOn()) return { ok: true };
    try { await sync(await load(userId(req))); return { ok: true }; }
    catch (e) { req.log.error(e); return reply.code(502).send(DOWN); }
  });

  // Notices from Stripe. The signature covers the exact bytes, so this needs the raw body.
  void app.register(async (raw) => {
    raw.removeContentTypeParser("application/json");
    raw.addContentTypeParser("application/json", { parseAs: "buffer" }, (_req, payload, done) => done(null, payload));
    raw.post("/stripe/webhook", async (req, reply) => {
      const payload = req.body, signature = req.headers["stripe-signature"];
      if (!billingOn() || !Buffer.isBuffer(payload) || typeof signature !== "string" || !verifySignature(payload, signature, env.STRIPE_WEBHOOK_SECRET)) return reply.code(400).send({ error: "bad signature" });
      const event = JSON.parse(payload.toString()) as { data?: { object?: { customer?: unknown } } };
      const customer = event.data?.object?.customer;
      const [user] = typeof customer === "string" ? await db.select({ id: users.id, stripeCustomerId: users.stripeCustomerId }).from(users).where(eq(users.stripeCustomerId, customer)) : [];
      if (user) await sync(user); // if this fails Stripe gets an error and sends the notice again
      return { received: true };
    });
  });
}
