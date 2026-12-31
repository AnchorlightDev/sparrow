import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createDecipheriv, createECDH, hkdfSync, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { WebSocket } from "ws";
import { eq } from "drizzle-orm";
import { signToken } from "@sparrow/shared/token";

const RUN = process.env.RUN_DB_TESTS === "1";
const DB_PORT = 59501, WS_PORT = 59502, SECRET = "push-secret";
let pdb: any, server: any, api: any, gateway: any, m: any;
const id: any = {};
const tok = (who: string) => signToken({ userId: id[who], sid: id[who], displayName: "x", exp: Date.now() + 3_600_000 }, SECRET);
const call = async (method: string, url: string, who?: string, payload?: any) => {
  const res = await api.app.inject({ method, url, payload, headers: who ? { authorization: `Bearer ${tok(who)}` } : {} });
  return { status: res.statusCode as number, json: JSON.parse(res.body) };
};

// A pretend phone: it can read what was encrypted for it and nothing else.
function phone(name: string) {
  const pair = createECDH("prime256v1"), auth = randomBytes(16);
  pair.generateKeys();
  const read = (data: Buffer) => {
    const salt = data.subarray(0, 16), theirs = data.subarray(21, 86), sealed = data.subarray(86);
    const hk = (k: any, s: any, i: any, n: number) => Buffer.from(hkdfSync("sha256", k, s, i, n));
    const key = hk(pair.computeSecret(theirs), auth, Buffer.concat([Buffer.from("WebPush: info\0"), pair.getPublicKey(), theirs]), 32);
    const open = createDecipheriv("aes-128-gcm", hk(key, salt, "Content-Encoding: aes128gcm\0", 16), hk(key, salt, "Content-Encoding: nonce\0", 12));
    open.setAuthTag(sealed.subarray(-16));
    return JSON.parse(Buffer.concat([open.update(sealed.subarray(0, -16)), open.final()]).subarray(0, -1).toString());
  };
  return { read, device: { endpoint: `https://fcm.googleapis.com/fcm/send/${name}`, p256dh: pair.getPublicKey("base64url"), auth: auth.toString("base64url") } };
}
const phones: Record<string, ReturnType<typeof phone>> = { ada: phone("ada"), bob: phone("bob"), cat: phone("cat") };
let got: { who: string; notice: any; headers: any }[] = [], answer = 201;
const settle = () => new Promise((r) => setTimeout(r, 250));
const to = () => got.map((g) => g.who).sort();

(RUN ? describe : describe.skip)("notifications while Sparrow is closed", () => {
  let ws: WebSocket;
  const say = async (content: string, extra: object = {}) => {
    const nonce = Math.random().toString(36);
    const back = new Promise<any>((ok) => { const on = (d: any) => { const x = JSON.parse(d.toString()); if (x.nonce === nonce) { ws.off("message", on); ok(x); } }; ws.on("message", on); });
    ws.send(JSON.stringify({ type: "message.send", channelId: id.general, content, nonce, ...extra }));
    const reply = await back;
    await settle();
    return reply;
  };

  beforeAll(async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const { PGLiteSocketServer } = await import("@electric-sql/pglite-socket");
    pdb = await PGlite.create();
    server = new PGLiteSocketServer({ db: pdb, port: DB_PORT, host: "127.0.0.1", maxConnections: 20 });
    await server.start();
    Object.assign(process.env, { DATABASE_URL: `postgres://sparrow@127.0.0.1:${DB_PORT}/postgres?max=1`, GATEWAY_TOKEN_SECRET: SECRET, SPARROW_SKIP_LISTEN: "1", SPARROW_NO_LISTEN: "1", ADMIN_EMAILS: "", GATEWAY_PORT: String(WS_PORT), READ_GRACE_MS: "600", PUSH_RETRY_MS: "50,100" });
    vi.stubGlobal("fetch", async (url: any, init: any) => {
      const who = String(url).split("/").pop()!;
      expect(String(url)).toMatch(/^https:\/\/fcm\.googleapis\.com\//); // nothing here reaches the real one
      got.push({ who, headers: init.headers, notice: phones[who]!.read(Buffer.from(init.body)) });
      return new Response(null, { status: answer });
    });
    await import("@sparrow/db/push");
    api = await import("../../api/src/index.js");
    await api.bootstrap();
    m = await import("@sparrow/db");
    id.home = (await m.db.select().from(m.workspaces))[0].id;
    for (const [name, role] of [["boss", "admin"], ["ada", "member"], ["bob", "member"], ["cat", "member"]] as const) {
      const [u] = await m.db.insert(m.users).values({ email: `${name}@t.co`, username: name, displayName: name, passwordHash: "x:y", emailVerified: true }).returning();
      id[name] = u.id;
      await m.db.insert(m.memberships).values({ workspaceId: id.home, userId: u.id, role, welcomedAt: new Date() });
      await m.db.insert(m.sessions).values({ id: u.id, userId: u.id, device: "Test", expiresAt: new Date(Date.now() + 1e8) });
    }
    gateway = await import("./index.js");
    id.general = (await call("GET", "/channels", "boss")).json.channels[0].id;
    ws = new WebSocket(`ws://127.0.0.1:${WS_PORT}`);
    await new Promise((ok) => ws.once("open", ok));
    const ready = new Promise<void>((ok) => ws.on("message", (d) => { if (JSON.parse(d.toString()).type === "auth.ok") ok(); }));
    ws.send(JSON.stringify({ type: "auth", token: tok("boss") }));
    await ready;
  }, 60_000);
  beforeEach(async () => {
    got = []; answer = 201;
    for (const who of ["ada", "bob", "cat"]) expect((await call("POST", "/push/subscribe", who, phones[who]!.device)).status).toBe(200);
  });
  afterAll(async () => {
    vi.unstubAllGlobals();
    ws?.close(); gateway?.wss.close();
    await api?.app.close();
    await m?.client.end({ timeout: 1 }).catch(() => {});
    await server?.stop().catch(() => {});
    await pdb?.close().catch(() => {});
  });

  it("reaches the person mentioned, and only them", async () => {
    await say("nobody in particular");
    expect(got).toEqual([]);
    await say("hello @ada");
    expect(to()).toEqual(["ada"]);
    expect(got[0]!.notice).toEqual({ title: "boss in #general", body: "hello @ada", tag: id.general, nestId: id.home, channelId: id.general, from: "boss", place: "#general" });
    expect(got[0]!.headers).toMatchObject({ "content-encoding": "aes128gcm", ttl: "86400", authorization: expect.stringContaining((await call("GET", "/push/key", "ada")).json.key) });
  });

  it("tries again when the push service is busy, and gives up when it says no", async () => {
    answer = 503;
    await say("hello @ada");
    expect(to()).toEqual(["ada", "ada", "ada"]); // once, then twice more
    got = []; answer = 400;
    await say("refused @ada");
    expect(to()).toEqual(["ada"]);
  });

  it("follows a device to its new address, for someone who knows the old one", async () => {
    const old = phones.ada!.device, next = { ...old, endpoint: old.endpoint.replace(/ada$/, "bob2") };
    phones.bob2 = phones.ada!;
    const renew = (over: object) => call("POST", "/push/renew", "ada", { oldEndpoint: old.endpoint, oldAuth: old.auth, ...next, ...over });
    expect((await renew({ oldAuth: phones.bob!.device.auth })).status).toBe(404);
    expect((await renew({ oldAuth: undefined })).status).toBe(400);
    expect((await renew({ endpoint: "https://evil.example/x" })).status).toBe(400);
    expect((await renew({ p256dh: "junk" })).status).toBe(400);
    expect((await renew({ endpoint: phones.bob!.device.endpoint })).status).toBe(409);
    expect((await renew({})).status).toBe(200);
    await say("hello @ada");
    expect(to()).toEqual(["bob2"]);
    expect((await renew({})).status).toBe(404); // the old address is spent
  });

  it("stays quiet for do not disturb, ignored people, and people who left or signed out", async () => {
    await m.db.update(m.users).set({ status: "dnd" }).where(eq(m.users.id, id.ada));
    await call("POST", "/push/subscribe", "bob", { ...phones.bob!.device, ignored: [id.boss, "junk"] });
    await say("@everyone hello");
    expect(to()).toEqual(["cat"]);
    await m.db.update(m.users).set({ status: "online" }).where(eq(m.users.id, id.ada));
    await call("POST", "/push/subscribe", "bob", phones.bob!.device);
    // Blocking belongs to the account, so it works without the device knowing.
    expect((await call("PUT", `/me/blocks/${id.boss}`, "bob")).status).toBe(200);
    got = [];
    await say("@everyone hello again");
    expect(to().sort()).toEqual(["ada", "cat"]);
    // Nor does it count as a mention for them.
    const mentions = async (who: string) => (await m.db.select().from(m.readStates).where(eq(m.readStates.userId, id[who]))).reduce((n: number, r: any) => n + r.mentionCount, 0);
    const before = [await mentions("ada"), await mentions("bob")];
    await say("@ada @bob look");
    expect([await mentions("ada"), await mentions("bob")]).toEqual([before[0]! + 1, before[1]!]);
    expect((await call("DELETE", `/me/blocks/${id.boss}`, "bob")).status).toBe(200);
    await m.db.update(m.memberships).set({ banned: true }).where(eq(m.memberships.userId, id.ada));
    await call("POST", "/auth/logout", "cat");
    got = [];
    await say("@everyone again");
    expect(to()).toEqual(["bob"]);
    await m.db.update(m.memberships).set({ banned: false }).where(eq(m.memberships.userId, id.ada));
    await m.db.insert(m.sessions).values({ id: id.cat, userId: id.cat, device: "Test", expiresAt: new Date(Date.now() + 1e8) });
  });

  it("follows what each person chose for the nest, the channel and its threads", async () => {
    const nest = (who: string, level: unknown) => call("PUT", `/nests/${id.home}/notify`, who, { level });
    const channel = (who: string, level: unknown, at = id.general) => call("PUT", `/channels/${at}/notify`, who, { level });
    expect((await nest("ada", "all")).status).toBe(200);
    expect((await nest("bob", "none")).status).toBe(200);
    await say("plain message");
    expect(to()).toEqual(["ada"]);
    got = [];
    await say("@everyone hello"); // nothing really means nothing
    expect(to()).toEqual(["ada", "cat"]);
    got = [];
    expect([(await channel("ada", "none")).status, (await channel("bob", "all")).status]).toEqual([200, 200]);
    await say("@ada only bob hears this");
    expect(to()).toEqual(["bob"]);
    const [thread] = await m.db.insert(m.channels).values({ workspaceId: id.home, name: "side", kind: "thread", parentId: id.general }).returning();
    got = [];
    await say("in the thread", { channelId: thread.id });
    expect(to()).toEqual(["bob"]);
    await channel("ada", "all", thread.id);
    got = [];
    await say("in the thread again", { channelId: thread.id });
    expect(to()).toEqual(["ada", "bob"]);
    const seen = (await call("GET", "/channels", "ada")).json.channels.find((c: any) => c.id === id.general);
    expect([seen.notify, (await call("GET", "/nests", "ada")).json.nests[0].notify]).toEqual(["none", "all"]);
    for (const who of ["ada", "bob"]) { await nest(who, "mentions"); await channel(who, null); }
    got = [];
    await say("back to normal");
    expect(got).toEqual([]);
  });

  it("never tells someone about a channel they cannot see, or lets a stranger choose", async () => {
    const [staff] = await m.db.insert(m.channels).values({ workspaceId: id.home, name: "staff-room", visibility: "staff" }).returning();
    await call("PUT", `/nests/${id.home}/notify`, "ada", { level: "all" });
    await say("secret", { channelId: staff.id });
    expect(got).toEqual([]);
    expect((await call("PUT", `/channels/${staff.id}/notify`, "ada", { level: "all" })).status).toBe(404);
    expect((await call("PUT", `/channels/${id.general}/notify`, "ada", { level: "loud" })).status).toBe(400);
    expect((await call("PUT", `/nests/${id.home}/notify`, "ada", { level: null })).status).toBe(400);
    const [away] = await m.db.insert(m.workspaces).values({ name: "Away", slug: "away" }).returning();
    expect((await call("PUT", `/nests/${away.id}/notify`, "ada", { level: "all" })).status).toBe(404);
    await call("PUT", `/nests/${id.home}/notify`, "ada", { level: "mentions" });
  });

  it("tells the owner about messages and who joins, until they are reading that channel", async () => {
    await m.db.update(m.workspaces).set({ ownerId: id.cat }).where(eq(m.workspaces.id, id.home));
    await say("hi all");
    expect(to()).toEqual(["cat"]);
    got = [];
    const open = async (who: string) => {
      const s = new WebSocket(`ws://127.0.0.1:${WS_PORT}`);
      await new Promise((ok) => s.once("open", ok));
      const ready = new Promise<void>((ok) => s.on("message", (d) => { if (JSON.parse(d.toString()).type === "auth.ok") ok(); }));
      s.send(JSON.stringify({ type: "auth", token: tok(who) }));
      await ready;
      return s;
    };
    await m.db.update(m.memberships).set({ welcomedAt: null }).where(eq(m.memberships.userId, id.bob));
    const bob = await open("bob");
    await settle();
    expect(got.map((g) => [g.who, g.notice.title])).toEqual([["cat", "New member: bob"]]);
    const cat = await open("cat");
    cat.send(JSON.stringify({ type: "channel.join", channelId: id.general }));
    cat.send(JSON.stringify({ type: "presence.focus", focused: true }));
    await settle();
    got = [];
    const read = await say("cat is reading this");
    expect(got).toEqual([]);
    cat.send(JSON.stringify({ type: "channel.ack", channelId: id.general, messageId: read.message.id }));
    await new Promise((ok) => setTimeout(ok, 700));
    expect(got).toEqual([]); // read in time
    await say("cat's phone locked before this one");
    expect(got).toEqual([]);
    await new Promise((ok) => setTimeout(ok, 700));
    expect(got.map((g) => [g.who, g.notice.body])).toEqual([["cat", "cat's phone locked before this one"]]);
    got = [];
    await say("@cat but a mention still counts");
    expect(to()).toEqual(["cat"]);
    got = [];
    cat.send(JSON.stringify({ type: "presence.focus", focused: false }));
    await settle();
    await say("cat looked away");
    expect(to()).toEqual(["cat"]);
    bob.close(); cat.close();
    await m.db.update(m.workspaces).set({ ownerId: null }).where(eq(m.workspaces.id, id.home));
  });

  it("tells the people coming that an event is about to start", async () => {
    const [e] = await m.db.insert(m.events).values({ workspaceId: id.home, title: "Build night", createdBy: id.boss, startsAt: new Date(Date.now() + 10 * 60_000) }).returning();
    await m.db.insert(m.eventReplies).values([{ eventId: e.id, userId: id.ada, answer: "going" }, { eventId: e.id, userId: id.bob, answer: "not_going" }]);
    await gateway.onBusEvent({ type: "event.soon", eventId: e.id });
    await settle();
    expect(got.map((g) => [g.who, g.notice.title, g.notice.body, g.notice.events])).toEqual([["ada", "Build night is starting soon", "Starts in 10 minutes.", true]]);
  });

  it("tells staff about a report, but never the person it is about", async () => {
    const role = (who: string, to: string) => m.db.update(m.memberships).set({ role: to }).where(eq(m.memberships.userId, id[who]));
    const report = async (by: string, about: string, extra: object = {}) => {
      got = [];
      const [r] = await m.db.insert(m.reports).values({ workspaceId: id.home, reporterId: id[by], reportedUserId: id[about], reason: "secret reason", ...extra }).returning();
      const live = new Promise<any>((ok) => { const on = (d: any) => { const x = JSON.parse(d.toString()); if (x.type === "report.new") { ws.off("message", on); ok(x); } }; ws.on("message", on); setTimeout(() => { ws.off("message", on); ok(null); }, 300); });
      await gateway.onBusEvent({ type: "report", reportId: r.id });
      await settle();
      return live;
    };
    await role("ada", "admin"); await role("bob", "admin");
    const name = (await m.db.select().from(m.workspaces).where(eq(m.workspaces.id, id.home)))[0].name;
    expect(await report("cat", "bob")).toEqual({ type: "report.new", nestId: id.home, nestName: name }); // the boss has Sparrow open
    expect(got.map((g) => [g.who, g.notice])).toEqual([["ada", { title: `New report in ${name}`, body: "Someone reported bob.", tag: `reports-${id.home}`, nestId: id.home, reports: true }]]);
    // Nobody here can deal with this one, so it goes to the people who run Sparrow.
    await role("ada", "member"); await role("bob", "member");
    await m.db.update(m.users).set({ appRole: "warden" }).where(eq(m.users.id, id.cat));
    expect(await report("ada", "boss")).toBeNull();
    expect(to()).toEqual(["cat"]);
    await m.db.update(m.users).set({ appRole: "member" }).where(eq(m.users.id, id.cat));
    await m.db.delete(m.reports);
  });

  it("tells staff who wants to join, and the person once they are let in", async () => {
    const role = (to: string) => m.db.update(m.memberships).set({ role: to }).where(eq(m.memberships.userId, id.ada));
    const name = (await m.db.select().from(m.workspaces).where(eq(m.workspaces.id, id.home)))[0].name;
    await role("admin");
    await gateway.onBusEvent({ type: "request", nestId: id.home, userId: id.cat, approved: false });
    await settle();
    expect(got.map((g) => [g.who, g.notice])).toEqual([["ada", { title: `New request to join ${name}`, body: "cat would like to join.", tag: `requests-${id.home}`, nestId: id.home, requests: true }]]);
    got = [];
    await gateway.onBusEvent({ type: "request", nestId: id.home, userId: id.cat, approved: true });
    await settle();
    expect(got.map((g) => [g.who, g.notice.title])).toEqual([["cat", `You're in: ${name}`]]);
    await role("member");
  });

  it("sends a test to this device only, and can be turned off", async () => {
    expect((await call("POST", "/push/test", "ada")).status).toBe(200);
    expect(got.map((g) => [g.who, g.notice.test])).toEqual([["ada", true]]);
    await call("POST", "/push/unsubscribe", "ada");
    expect((await call("POST", "/push/test", "ada")).status).toBe(502);
    await say("@ada there?");
    expect(got).toHaveLength(1);
  });

  it("tries a new device again, because Google can turn those away for a moment", async () => {
    await call("POST", "/push/subscribe", "ada", phones.ada!.device);
    answer = 410;
    const sent = say("@ada one");
    await vi.waitFor(() => expect(got.length).toBeGreaterThan(0), { interval: 5 });
    answer = 201;
    await sent;
    await vi.waitFor(() => expect(got).toHaveLength(2));
    await say("@ada two");
    expect(got).toHaveLength(3);
  });

  it("forgets a device that has gone, and still delivers the message", async () => {
    await m.db.update(m.pushSubscriptions).set({ createdAt: new Date(Date.now() - 3_600_000) });
    answer = 410;
    expect((await say("@ada one")).message.content).toBe("@ada one");
    expect(got).toHaveLength(1);
    await say("@ada two");
    expect(got).toHaveLength(1);
  });

  it("refuses strangers, other addresses and broken keys", async () => {
    expect((await call("POST", "/push/subscribe", undefined, phones.ada!.device)).status).toBe(401);
    expect((await call("GET", "/push/key")).status).toBe(401);
    expect((await call("POST", "/push/subscribe", "ada", { ...phones.ada!.device, endpoint: "http://169.254.169.254/latest" })).status).toBe(400);
    expect((await call("POST", "/push/subscribe", "ada", { ...phones.ada!.device, p256dh: "AAAA" })).status).toBe(400);
  });
});

describe("the service worker on the device", () => {
  function worker(pages: any[] = [], more: object = {}) {
    const on: Record<string, (e: any) => void> = {}, shown: any[] = [], opened: string[] = [];
    const self = { addEventListener: (t: string, f: any) => { on[t] = f; }, clients: { matchAll: async () => pages, openWindow: async (u: string) => { opened.push(u); } }, registration: { getNotifications: async ({ tag }: any) => shown.filter((n) => n.tag === tag).slice(-1), showNotification: async (title: string, o: any) => { shown.push({ title, ...o }); } } };
    vm.runInNewContext(readFileSync(new URL("../../web/public/push-sw.js", import.meta.url), "utf8"), { self, ...more });
    const fire = async (type: string, e: object) => { let work: any; on[type]!({ ...e, waitUntil: (p: any) => { work = p; } }); await work; };
    return { shown, opened, fire, push: (n: object) => fire("push", { data: { json: () => n } }), tap: (data: object) => fire("notificationclick", { notification: { data, close() {} } }) };
  }
  const note = { title: "boss in #general", body: "hi", tag: "c", nestId: "n", channelId: "c" };

  it("shows it, unless Sparrow is already in front of them", async () => {
    const closed = worker(), behind = worker([{ focused: false }]), open = worker([{ focused: true, visibilityState: "visible" }]), locked = worker([{ focused: true, visibilityState: "hidden" }]);
    for (const w of [closed, behind, open, locked]) await w.push(note);
    expect([closed, behind, open, locked].map((w) => w.shown.length)).toEqual([1, 1, 0, 1]);
    expect(closed.shown[0]).toMatchObject({ title: note.title, body: "hi", tag: "c", data: { nestId: "n", channelId: "c" } });
    await open.push({ ...note, test: true });
    expect(open.shown).toHaveLength(1);
  });

  it("keeps the last few messages of a channel together", async () => {
    const w = worker(), say = (from: string, body: string) => w.push({ ...note, title: `${from} in #general`, from, body, place: "#general" });
    await say("Ada", "one");
    expect(w.shown[0]).toMatchObject({ title: "Ada in #general", body: "one" });
    for (const [from, body] of [["Bob", "two"], ["Ada", "three"], ["Ada", "four"], ["Bob", "five"]] as const) await say(from, body);
    expect(w.shown.at(-1)).toMatchObject({ title: "5 new messages in #general", body: "Bob: two\nAda: three\nAda: four\nBob: five", tag: "c", data: { nestId: "n", channelId: "c" } });
    await w.push({ title: "Build night is starting soon", body: "Starts in 5 minutes.", tag: "e" });
    expect(w.shown.at(-1)).toMatchObject({ title: "Build night is starting soon", body: "Starts in 5 minutes." });
  });

  it("passes on a new address, and remembers it for the next change", async () => {
    let kept: Response | undefined = new Response(JSON.stringify({ renew: "https://api.example/push/renew", key: "4,1", endpoint: "old", auth: "a1" }));
    const sent: any[] = [], store = { match: async () => kept?.clone(), put: async (_: string, r: Response) => { kept = r; } };
    const w = worker([], { Response, caches: { open: async () => store }, fetch: async (url: string, init: any) => { sent.push([url, JSON.parse(init.body)]); return { ok: true }; } });
    await w.fire("pushsubscriptionchange", { newSubscription: { endpoint: "new", toJSON: () => ({ keys: { p256dh: "p2", auth: "a2" } }) } });
    expect(sent).toEqual([["https://api.example/push/renew", { oldEndpoint: "old", oldAuth: "a1", endpoint: "new", p256dh: "p2", auth: "a2" }]]);
    expect(await kept!.json()).toMatchObject({ endpoint: "new", auth: "a2", renew: "https://api.example/push/renew" });
    kept = undefined;
    await w.fire("pushsubscriptionchange", {}); // notifications are off here
    expect(sent).toHaveLength(1);
  });

  it("opens the right channel when tapped", async () => {
    const closed = worker();
    await closed.tap({ nestId: "n", channelId: "c" });
    await closed.tap({ nestId: "n", reports: true });
    await closed.tap({ nestId: "n", events: true });
    expect(closed.opened).toEqual(["/?open=n.c", "/?open=n.reports", "/?open=n.events"]);
    const page = { postMessage: vi.fn(), focus: vi.fn(async () => {}) }, w = worker([page]);
    await w.tap({ nestId: "n", channelId: "c" });
    expect(page.postMessage).toHaveBeenCalledWith({ sparrow: "open", nestId: "n", channelId: "c" });
    expect([page.focus.mock.calls.length, w.opened.length]).toEqual([1, 0]);
  });
});
