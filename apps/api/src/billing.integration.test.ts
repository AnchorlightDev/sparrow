import { createHmac } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { signToken } from "@sparrow/shared/token";

const RUN = process.env.RUN_DB_TESTS === "1";
const PORT = 59491, SECRET = "billing-secret", HOOK = "whsec_pretend";
let server: any, pdb: any, app: any, m: any;
const id: Record<string, string> = {};

// A pretend Stripe. Nothing here reaches the real one.
const DAY = 86_400, now = () => Math.floor(Date.now() / 1000);
const fake = { subs: [] as any[], calls: [] as { method: string; path: string; form: URLSearchParams; headers: any }[], down: false, gone: "", open: [] as string[] };
const sub = (over: object = {}) => ({ id: "sub_1", status: "active", cancel_at_period_end: false, current_period_start: now() - DAY, current_period_end: now() + 29 * DAY, items: { data: [] }, ...over });
async function pretend(url: any, init: any = {}): Promise<Response> {
  const u = new URL(String(url)), path = u.pathname.replace("/v1", ""), form = new URLSearchParams(init.body ?? u.search);
  expect(u.origin).toBe("https://api.stripe.com");
  fake.calls.push({ method: init.method, path, form, headers: init.headers });
  const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  if (fake.down) return reply({ error: { message: "down" } }, 500);
  if (fake.gone && form.get("customer") === fake.gone) return reply({ error: { message: "No such customer", code: "resource_missing" } }, 400);
  if (path === "/customers") return reply({ id: `cus_${fake.calls.length}` });
  if (path === "/subscriptions") return reply({ data: fake.subs });
  if (path.startsWith("/subscriptions/") && init.method === "DELETE") { fake.subs[0].status = "canceled"; return reply(fake.subs[0]); }
  if (path.startsWith("/subscriptions/")) { fake.subs[0].cancel_at_period_end = true; return reply(fake.subs[0]); }
  if (path === "/prices/price_1") return reply({ unit_amount: 500, currency: "aud", recurring: { interval: "month" } });
  if (path === "/checkout/sessions" && init.method === "GET") return reply({ data: fake.open.map((x) => ({ id: x })) });
  if (path === "/checkout/sessions") return reply({ url: "https://checkout.stripe.com/pay" });
  if (path.endsWith("/expire")) return reply({});
  if (path === "/billing_portal/sessions") return reply({ url: "https://billing.stripe.com/manage" });
  return reply({ error: { message: `unexpected ${path}` } }, 404);
}
const call = async (method: string, url: string, who?: string, payload?: unknown) => {
  const res = await app.inject({ method, url, payload: payload as any, headers: { ...(who ? { authorization: `Bearer ${signToken({ userId: id[who]!, sid: id[who]!, displayName: who, exp: Date.now() + 60_000 }, SECRET)}` } : {}), ...(payload ? { "content-type": "application/json" } : {}) } });
  return { status: res.statusCode as number, json: JSON.parse(res.body) };
};
const notice = (customer: string) => JSON.stringify({ type: "customer.subscription.updated", data: { object: { customer } } });
const hook = async (customer: string, o: { secret?: string; at?: number; sent?: string } = {}) => {
  const at = o.at ?? now(), signed = createHmac("sha256", o.secret ?? HOOK).update(`${at}.${notice(customer)}`).digest("hex");
  return (await app.inject({ method: "POST", url: "/stripe/webhook", payload: o.sent ?? notice(customer), headers: { "content-type": "application/json", "stripe-signature": `t=${at},v1=${signed}` } })).statusCode as number;
};
const row = async (who: string) => (await m.db.select().from(m.users).where(eq(m.users.id, id[who]!)))[0];
const mine = async (who: string) => (await call("GET", "/me", who)).json.profile;

(RUN ? describe : describe.skip)("paying for Songbird", () => {
  beforeAll(async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const { PGLiteSocketServer } = await import("@electric-sql/pglite-socket");
    pdb = await PGlite.create();
    server = new PGLiteSocketServer({ db: pdb, port: PORT, host: "127.0.0.1" });
    await server.start();
    Object.assign(process.env, {
      DATABASE_URL: `postgres://sparrow@127.0.0.1:${PORT}/postgres?max=1`, GATEWAY_TOKEN_SECRET: SECRET, SESSION_SECRET: "x", SPARROW_SKIP_LISTEN: "1", ADMIN_EMAILS: "",
      STRIPE_SECRET_KEY: "sk_pretend", STRIPE_WEBHOOK_SECRET: HOOK, STRIPE_PRICE_ID: "price_1", APP_URL: "https://sparrow.test"
    });
    vi.stubGlobal("fetch", pretend);
    await import("@sparrow/db/push");
    const api = await import("./index.js"); app = api.app;
    await api.bootstrap();
    m = await import("@sparrow/db");
    const home = (await m.db.select().from(m.workspaces))[0].id;
    for (const [name, appRole] of [["boss", "keeper"], ["ada", "member"], ["bob", "member"]]) {
      const [u] = await m.db.insert(m.users).values({ email: `${name}@t.co`, username: `${name}_1`, displayName: name, passwordHash: "x:y", emailVerified: true, appRole }).returning();
      id[name!] = u.id;
      await m.db.insert(m.memberships).values({ workspaceId: home, userId: u.id });
      await m.db.insert(m.sessions).values({ id: u.id, userId: u.id, device: "Test", expiresAt: new Date(Date.now() + 1e8) });
    }
  }, 60_000);
  afterAll(async () => { vi.unstubAllGlobals(); try { await app?.close(); } catch { /* closing */ } try { await server?.stop(); } catch { /* closing */ } try { await pdb?.close(); } catch { /* closing */ } });
  beforeEach(() => { fake.subs = []; fake.calls = []; fake.down = false; fake.gone = ""; fake.open = []; });

  it("sells it: price, checkout, coming back, and only one subscription", async () => {
    expect((await call("GET", "/premium", "ada")).json.price).toEqual({ amount: 500, currency: "aud", interval: "month" });
    expect((await call("POST", "/me/premium/checkout")).status).toBe(401);
    fake.open = ["cs_old"];
    expect((await call("POST", "/me/premium/checkout", "ada")).json.url).toBe("https://checkout.stripe.com/pay");
    const paid = fake.calls.find((c) => c.path === "/checkout/sessions" && c.method === "POST")!;
    const customer = (await row("ada")).stripeCustomerId;
    expect(Object.fromEntries(paid.form)).toMatchObject({ mode: "subscription", customer, "line_items[0][price]": "price_1", success_url: "https://sparrow.test/?premium=paid" });
    expect(fake.calls.some((c) => c.path === "/checkout/sessions/cs_old/expire")).toBe(true);
    expect((await mine("ada")).premiumUntil).toBeNull(); // opening the page is not paying

    fake.subs = [sub()];
    await call("POST", "/me/premium/refresh", "ada");
    expect((await mine("ada")).subscription.status).toBe("renewing");
    expect((await mine("ada")).premiumUntil).not.toBeNull();
    expect((await call("POST", "/me/premium/checkout", "ada")).status).toBe(409);
    expect((await call("POST", "/me/premium/manage", "ada")).json.url).toBe("https://billing.stripe.com/manage");
    expect((await call("POST", "/me/premium/manage", "bob")).status).toBe(404);
    expect((await mine("bob")).premiumUntil).toBeNull();
  });

  it("believes only signed, recent notices, and asks Stripe rather than trusting them", async () => {
    const customer = (await row("ada")).stripeCustomerId;
    expect(await hook(customer, { secret: "whsec_wrong" })).toBe(400);
    expect(await hook(customer, { at: now() - 600 })).toBe(400);
    expect(await hook(customer, { sent: notice(customer).replace("updated", "deleted") })).toBe(400);
    expect((await app.inject({ method: "POST", url: "/stripe/webhook", payload: {} })).statusCode).toBe(400);
    expect(fake.calls).toHaveLength(0);
    expect((await row("ada")).paidStatus).toBe("renewing"); // untouched
    expect(await hook("cus_someone_elses")).toBe(200);
    expect(fake.calls).toHaveLength(0);
    fake.down = true;
    expect(await hook(customer)).toBe(500); // so Stripe sends it again
    expect((await row("ada")).paidStatus).toBe("renewing");
  });

  it("follows cancelling, failed payments and the end", async () => {
    const customer = (await row("ada")).stripeCustomerId;
    const after = async (s: any[]) => { fake.subs = s; expect(await hook(customer)).toBe(200); return mine("ada"); };
    expect(await after([sub({ cancel_at_period_end: true })])).toMatchObject({ subscription: { status: "ending" }, premiumUntil: expect.any(String) });
    expect(await after([sub({ status: "past_due", current_period_start: now() - 2 * DAY })])).toMatchObject({ subscription: { status: "failed" }, premiumUntil: expect.any(String) });
    expect(await after([sub({ status: "past_due", current_period_start: now() - 9 * DAY })])).toMatchObject({ subscription: { status: "failed" }, premiumUntil: null });
    expect(await after([sub({ status: "incomplete" })])).toMatchObject({ subscription: null, premiumUntil: null });
    // The dates sit on the item in newer Stripe versions.
    const dates = { current_period_start: now(), current_period_end: now() + 30 * DAY };
    expect((await after([sub({ current_period_start: undefined, current_period_end: undefined, items: { data: [dates] } })])).subscription.until).toBe(new Date(dates.current_period_end * 1000).toISOString());
    expect(await after([])).toMatchObject({ subscription: null, premiumUntil: null });
  });

  it("keeps what a keeper gave apart from what was paid", async () => {
    const customer = (await row("ada")).stripeCustomerId;
    fake.subs = [sub()]; await hook(customer);
    await call("POST", `/aviary/people/${id.ada}/premium`, "boss", { months: 3 });
    const person = async () => (await call("GET", "/aviary/people?q=ada", "boss")).json.people[0];
    expect(await person()).toMatchObject({ given: true, subscribed: true });
    expect(JSON.stringify(await person())).not.toContain("cus_");
    await call("POST", `/aviary/people/${id.ada}/premium`, "boss", { months: 0 });
    expect(await person()).toMatchObject({ given: false, subscribed: true, premiumUntil: expect.any(String) });
  });

  it("stops charging someone who is suspended, and says so if it cannot", async () => {
    fake.subs = [sub()];
    expect((await call("POST", `/aviary/people/${id.ada}/suspend`, "boss", { reason: "spam" })).status).toBe(200);
    expect(fake.subs[0].cancel_at_period_end).toBe(true);
    expect((await row("ada")).paidStatus).toBe("ending");
    await call("POST", `/aviary/people/${id.ada}/restore`, "boss");
    // Stripe keeps trying a card that failed, so that one ends at once.
    fake.subs = [sub({ status: "past_due" })];
    expect((await call("POST", `/aviary/people/${id.ada}/suspend`, "boss", { reason: "spam" })).status).toBe(200);
    expect([fake.subs[0].status, (await row("ada")).paidStatus]).toEqual(["canceled", null]);
    await call("POST", `/aviary/people/${id.ada}/restore`, "boss");
    fake.down = true;
    expect((await call("POST", `/aviary/people/${id.ada}/suspend`, "boss", { reason: "spam" })).status).toBe(200);
    expect((await row("ada")).banned).toBe(true); // locked out even so
    expect((await call("GET", "/aviary/log", "boss")).json.entries[0].detail).toMatch(/cancel them in Stripe/);
    await call("POST", `/aviary/people/${id.ada}/restore`, "boss");
  });

  it("keeps nest names to 30 characters, but leaves an older long one alone", async () => {
    const made = await call("POST", "/nests", "boss", { name: "x".repeat(45) });
    expect(made.json.nest.name).toHaveLength(30);
    const id2 = made.json.nest.id, old = "o".repeat(50);
    const named = async () => (await m.db.select().from(m.workspaces).where(eq(m.workspaces.id, id2)))[0].name;
    await m.db.update(m.workspaces).set({ name: old }).where(eq(m.workspaces.id, id2));
    expect((await call("PATCH", `/nests/${id2}`, "boss", { name: old, description: "New words" })).status).toBe(200);
    expect(await named()).toBe(old);
    await call("PATCH", `/nests/${id2}`, "boss", { name: "y".repeat(50) });
    expect(await named()).toHaveLength(30);
    await m.db.delete(m.workspaces).where(eq(m.workspaces.id, id2));
  });

  it("gives everyone one nest, and more with Songbird", async () => {
    await m.db.update(m.users).set({ paidUntil: null, paidStatus: null, premiumUntil: null });
    const start = (who: string, name = "Nest") => call("POST", "/nests", who, { name });
    const needs = async (who: string) => (await call("GET", "/nests", who)).json.needsPremium;
    expect(await needs("bob")).toBe(false);
    // Two at once still only make one.
    const both = await Promise.all([start("bob", "One"), start("bob", "Two")]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 403]);
    expect(both.find((r) => r.status === 403)!.json.error).toMatch(/Songbird/);
    expect(await needs("bob")).toBe(true);
    // Nor can a nest be handed to someone who has theirs.
    const adas = (await start("ada")).json.nest.id;
    await m.db.insert(m.memberships).values({ workspaceId: adas, userId: id.bob });
    const hand = () => call("POST", `/nests/${adas}/owner`, "ada", { userId: id.bob });
    expect((await hand()).status).toBe(400);
    // Nor can two people hand someone their first nest at once.
    const cat = (await m.db.insert(m.users).values({ email: "cat@t.co", username: "cat_1", displayName: "cat", passwordHash: "x:y", emailVerified: true }).returning())[0].id;
    const bobs = both.find((r) => r.status === 200)!.json.nest.id;
    await m.db.insert(m.memberships).values([adas, bobs].map((workspaceId) => ({ workspaceId, userId: cat })));
    const gifts = await Promise.all([call("POST", `/nests/${adas}/owner`, "ada", { userId: cat }), call("POST", `/nests/${bobs}/owner`, "bob", { userId: cat })]);
    expect(gifts.map((r) => r.status).sort()).toEqual([200, 400]);
    await m.db.update(m.workspaces).set({ ownerId: id.ada }).where(eq(m.workspaces.id, adas));
    await m.db.update(m.workspaces).set({ ownerId: id.bob }).where(eq(m.workspaces.id, bobs));
    // Paying opens it up, and lapsing takes nothing away.
    await m.db.update(m.users).set({ paidUntil: new Date(Date.now() + 1e8), paidStatus: "renewing" }).where(eq(m.users.id, id.bob));
    expect([await needs("bob"), (await start("bob", "Three")).status, (await hand()).status]).toEqual([false, 200, 200]);
    for (let n = 3; n < 10; n++) expect((await start("bob")).status).toBe(200);
    expect((await start("bob")).json.error).toMatch(/up to 10/);
    await m.db.update(m.users).set({ paidUntil: new Date(Date.now() - 1e9), paidStatus: null }).where(eq(m.users.id, id.bob));
    expect((await call("GET", "/nests", "bob")).json.nests.filter((n: any) => n.owner)).toHaveLength(10);
    expect((await start("bob")).json.error).toMatch(/Songbird/);
    for (let n = 0; n < 2; n++) expect((await start("boss")).status).toBe(200); // Aviary staff have no limit
  });

  it("copes with Stripe being down, and with a customer Stripe no longer has", async () => {
    fake.down = true;
    expect((await call("POST", "/me/premium/checkout", "ada")).status).toBe(502);
    fake.down = false;
    const old = (await row("ada")).stripeCustomerId;
    fake.gone = old;
    expect((await call("POST", "/me/premium/checkout", "ada")).status).toBe(200);
    expect((await row("ada")).stripeCustomerId).not.toBe(old);
  });

  it("stops payments before deleting an account, and deletes nothing if it cannot", async () => {
    const { hashPassword } = await import("./auth.js");
    await m.db.update(m.users).set({ passwordHash: hashPassword("a good password") }).where(eq(m.users.id, id.ada));
    await m.db.update(m.workspaces).set({ ownerId: null }).where(eq(m.workspaces.ownerId, id.ada));
    const go = () => call("POST", "/me/delete", "ada", { password: "a good password" });
    fake.subs = [sub()]; fake.open = ["cs_open"]; fake.down = true;
    expect((await go()).status).toBe(502);
    expect(await row("ada")).toBeTruthy();
    fake.down = false; fake.calls = [];
    expect((await go()).status).toBe(200);
    expect(fake.calls.filter((c) => c.method === "POST").map((c) => [c.path, c.form.get("cancel_at_period_end")])).toEqual([["/checkout/sessions/cs_open/expire", null], ["/subscriptions/sub_1", "true"]]);
    expect(await row("ada")).toBeUndefined();
  });
});
