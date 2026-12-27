import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { WebSocket } from "ws";
import { eq } from "drizzle-orm";
import { signToken } from "@sparrow/shared/token";

// Apps posting through their links, and calendars people follow. Set up like the realtime tests.
const RUN = process.env.RUN_DB_TESTS === "1";
const DB_PORT = 59521;
const WS_PORT = 59522;
const SECRET = "apps-secret";

let pdb: any, server: any, api: any, gateway: any, m: any, uploads = "";
const id: any = {};
const tok = (userId: string, scope?: string) => signToken({ userId, sid: userId, displayName: "x", exp: Date.now() + 3_600_000, ...(scope ? { scope } : {}) }, SECRET);

async function call(method: string, url: string, who?: string, body?: unknown, raw = false, nest?: string) {
  const headers: Record<string, string> = {};
  if (who) headers.authorization = `Bearer ${tok(id[who])}`;
  if (nest) headers["x-sparrow-nest"] = nest;
  if (body !== undefined) headers["content-type"] = raw ? "application/octet-stream" : "application/json";
  const res = await api.app.inject({ method, url, headers, payload: body as any });
  let json: any = null;
  try { json = JSON.parse(res.body); } catch { /* not json */ }
  return { status: res.statusCode as number, json, res };
}

class Client {
  seen: any[] = [];
  private constructor(readonly ws: WebSocket) { ws.on("message", (d) => this.seen.push(JSON.parse(d.toString()))); }
  static async open(token: string): Promise<Client> {
    const c = new Client(new WebSocket(`ws://127.0.0.1:${WS_PORT}`));
    await new Promise((ok, bad) => { c.ws.once("open", ok); c.ws.once("error", bad); });
    c.send({ type: "auth", token });
    return c;
  }
  static async login(who: string): Promise<Client> { const c = await Client.open(tok(id[who])); await c.wait((x) => x.type === "auth.ok"); return c; }
  send(msg: unknown) { this.ws.send(JSON.stringify(msg)); }
  async wait(match: (msg: any) => boolean, ms = 4000): Promise<any> {
    for (const end = Date.now() + ms; Date.now() < end;) {
      const i = this.seen.findIndex(match);
      if (i >= 0) return this.seen.splice(i, 1)[0];
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error(`timed out; saw ${JSON.stringify(this.seen.map((s) => s.type))}`);
  }
  async join(channelId: string) { this.send({ type: "channel.join", channelId }); return this.wait((x) => x.type === "history" && x.channelId === channelId); }
  async say(channelId: string, content: string, extra: object = {}) {
    const nonce = Math.random().toString(36);
    this.send({ type: "message.send", channelId, content, nonce, ...extra });
    return this.wait((x) => x.nonce === nonce);
  }
}
const open: Client[] = [];
const login = async (who: string) => { const c = await Client.login(who); open.push(c); return c; };
const unread = async (who: string, channelId: string) => (await call("GET", "/channels", who)).json.channels.find((c: any) => c.id === channelId);

(RUN ? describe : describe.skip)("apps and calendars", () => {
  beforeAll(async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const { PGLiteSocketServer } = await import("@electric-sql/pglite-socket");
    pdb = await PGlite.create();
    server = new PGLiteSocketServer({ db: pdb, port: DB_PORT, host: "127.0.0.1", maxConnections: 20 });
    await server.start();
    uploads = await mkdtemp(path.join(tmpdir(), "sparrow-uploads-"));
    Object.assign(process.env, {
      DATABASE_URL: `postgres://sparrow@127.0.0.1:${DB_PORT}/postgres?max=1`, GATEWAY_TOKEN_SECRET: SECRET, SESSION_SECRET: "x", SPARROW_SKIP_LISTEN: "1",
      SPARROW_NO_LISTEN: "1", ADMIN_EMAILS: "", GATEWAY_PORT: String(WS_PORT), UPLOAD_DIR: uploads
    });
    await import("@sparrow/db/push");
    await pdb.exec(`CREATE FUNCTION test_sign_in() RETURNS trigger AS $$ BEGIN INSERT INTO sessions (id, user_id, device, expires_at) VALUES (NEW.id, NEW.id, 'Test', now() + interval '1 day'); RETURN NEW; END $$ LANGUAGE plpgsql;
      CREATE TRIGGER test_sign_in AFTER INSERT ON users FOR EACH ROW EXECUTE FUNCTION test_sign_in()`); // so tok() can name one
    api = await import("../../api/src/index.js");
    await api.bootstrap();
    m = await import("@sparrow/db");
    id.home = (await m.db.select().from(m.workspaces))[0].id;
    for (const [name, role] of [["admin", "admin"], ["mod", "moderator"], ["ada", "member"], ["bob", "member"], ["cat", "member"]] as const) {
      const [u] = await m.db.insert(m.users).values({ email: `${name}@t.co`, username: name === "cat" ? "cat_1" : name, displayName: name, passwordHash: "x:y", emailVerified: true }).returning();
      id[name] = u.id;
      await m.db.insert(m.memberships).values({ workspaceId: id.home, userId: u.id, role, welcomedAt: new Date() });
    }
    gateway = await import("./index.js");
    id.general = (await call("GET", "/channels", "admin")).json.channels[0].id;
    for (const [key, body] of [["staff", { name: "staff-room", visibility: "staff" }], ["news", { name: "news", kind: "announcement" }], ["random", { name: "random" }]] as const) {
      id[key] = (await call("POST", "/channels", "admin", body)).json.channel.id;
    }
  }, 60_000);

  afterAll(async () => {
    for (const c of open) c.ws.close();
    gateway?.wss.close();
    await api?.app.close();
    await m?.client.end({ timeout: 1 }).catch(() => {});
    await server?.stop().catch(() => {});
    await pdb?.close().catch(() => {});
    if (uploads) await rm(uploads, { recursive: true, force: true });
  });

  // Something on the internet using a link: it has no account and sends no token.
  const hit = async (url: string, payload: unknown, headers: Record<string, string> = {}) => {
    const res = await api.app.inject({ method: "POST", url: new URL(url).pathname, headers: { "content-type": "application/json", ...headers }, payload: typeof payload === "string" ? payload : JSON.stringify(payload) });
    const json = JSON.parse(res.body);
    if (json.id) { // the test database does not pass notifications on
      const [row] = await m.db.select().from(m.messages).where(eq(m.messages.id, json.id));
      await gateway.onBusEvent({ type: "message.posted", channelId: row.channelId, messageId: row.id });
    }
    return { status: res.statusCode as number, json, headers: res.headers };
  };
  const add = async (over: object = {}, who = "admin") => call("POST", "/apps", who, { name: "Weather", channelId: id.general, mentions: false, ...over });

  it("lets only staff add an app, and only shows its link once", async () => {
    expect((await add({}, "ada")).status).toBe(403);
    for (const bad of [{ name: " " }, { channelId: "nope" }, { channelId: undefined }, { attachmentId: id.ada }]) expect((await add(bad)).status, JSON.stringify(bad)).toBe(400);
    const { status, json } = await add();
    expect(status).toBe(200);
    expect(json.url).toMatch(/\/hooks\/[0-9a-f-]{36}\/[\w-]{43}$/);
    const list = await call("GET", "/apps", "ada");
    expect(list.json.apps).toMatchObject([{ id: json.id, name: "Weather", channel: { name: "general" }, addedBy: "admin", mentions: false, switchedOff: false, lastUsedAt: null }]);
    const secret = json.url.split("/").at(-1);
    const [row] = await m.db.select().from(m.apps).where(eq(m.apps.id, json.id));
    expect(JSON.stringify([list.json, row, (await call("GET", "/admin/audit", "admin")).json])).not.toContain(secret);
    await call("DELETE", `/apps/${json.id}`, "admin");
  });

  it("shows what an app posts to everyone, live and later", async () => {
    const ada = await login("ada"), bob = await login("bob");
    await ada.join(id.general);
    await bob.join(id.random);
    const { json: { id: appId, url } } = await add();
    const sent = await hit(url, { message: "Rain at 3", title: "Forecast", link: "https://example.com/rain", colour: "#336699" });
    expect(sent).toMatchObject({ status: 200, json: { ok: true } });
    const seen = await ada.wait((x) => x.type === "message.new" && x.message.id === sent.json.id);
    const shown = { authorId: appId, authorName: "Weather", app: { id: appId, name: "Weather", pictureUrl: null, mentions: false }, content: "Rain at 3", card: { title: "Forecast", link: "https://example.com/rain", colour: "#336699" } };
    expect(seen.message).toMatchObject(shown);
    expect(await bob.wait((x) => x.type === "channel.activity" && x.messageId === sent.json.id)).toMatchObject({ authorName: "Weather", preview: "Rain at 3", mention: false });
    expect(await unread("bob", id.general)).toMatchObject({ unread: 1, last: { authorName: "Weather", text: "Rain at 3" } });
    expect((await call("GET", "/nests", "bob")).json.nests[0].unread).toBeTruthy();
    expect((await ada.join(id.general)).messages.at(-1)).toMatchObject(shown);
    // Replying, reacting, searching, pinning, reporting and deleting work as they do for a person's message.
    expect((await ada.say(id.general, "Thanks", { replyToId: sent.json.id })).message.replyTo).toMatchObject({ authorName: "Weather", content: "Rain at 3" });
    expect((await call("GET", "/search?q=forecast", "bob")).json.results).toMatchObject([{ authorName: "Weather" }]);
    const mod = await login("mod");
    await mod.join(id.general);
    mod.send({ type: "message.pin", channelId: id.general, messageId: sent.json.id, pinned: true });
    await mod.wait((x) => x.type === "message.pinned");
    expect((await call("GET", `/channels/${id.general}/pins`, "ada")).json.pins).toMatchObject([{ authorName: "Weather" }]);
    expect((await call("POST", "/reports", "ada", { messageId: sent.json.id, reason: "wrong" })).status).toBe(200);
    expect((await call("GET", "/admin/reports", "admin")).json.reports).toMatchObject([{ reportedName: "Weather (an app)", messageContent: "Forecast\nRain at 3", reportedUserId: null }]);
    ada.send({ type: "message.delete", channelId: id.general, messageId: sent.json.id });
    await expect(ada.wait((x) => x.type === "message.deleted", 300)).rejects.toThrow();
    mod.send({ type: "message.delete", channelId: id.general, messageId: sent.json.id });
    await ada.wait((x) => x.type === "message.deleted" && x.messageId === sent.json.id);
    // Removing it stops the link, and leaves what it wrote.
    const kept = (await hit(url, { title: "No words" })).json.id;
    await call("DELETE", `/apps/${appId}`, "admin");
    expect((await hit(url, { message: "Still here?" })).status).toBe(404);
    expect((await ada.join(id.general)).messages.find((x: any) => x.id === kept)).toMatchObject({ authorName: "Weather", content: "", card: { title: "No words" } });
    expect((await unread("bob", id.general)).last.text).toBe("No words");
  });

  it("refuses wrong links, bad messages, and too many", async () => {
    const { json: { id: appId, url } } = await add();
    for (const bad of [url.slice(0, -1), `${url}x`, url.replace(appId, id.ada), url.replace(appId, "nope")]) expect((await hit(bad, { message: "Hi" })).status, bad).toBe(404);
    expect((await hit(url, "{oops")).json.error).toContain("not JSON");
    expect((await hit(url, {})).status).toBe(400);
    expect((await hit(url, { message: "word ".repeat(1001) })).json.error).toContain("1,000 words");
    await call("POST", "/admin/words", "admin", { word: "pineapple" });
    expect((await hit(url, { title: "Pineapple", message: "Hi" })).status).toBe(400);
    const fresh = (await call("POST", `/apps/${appId}/new-link`, "admin")).json.url;
    expect((await hit(url, { message: "Hi" })).status).toBe(404);
    let ok = 0, last: any;
    for (let i = 0; i < 31; i++) { last = await hit(fresh, { message: `Hi ${i}` }); if (last.status === 200) ok++; }
    expect(ok).toBeGreaterThan(20);
    expect(last.status).toBe(429);
    expect(last.headers["retry-after"]).toBe("60");
    await call("DELETE", `/apps/${appId}`, "admin");
  });

  it("keeps to slow mode, and never posts where the person adding it could not", async () => {
    const { json: { id: appId, url } } = await add({ channelId: id.random });
    await call("PATCH", `/channels/${id.random}`, "admin", { slowModeSeconds: 60 });
    expect((await hit(url, { message: "One" })).status).toBe(200);
    expect((await hit(url, { message: "Two" })).status).toBe(429);
    await call("PATCH", `/channels/${id.random}`, "admin", { slowModeSeconds: 0 });
    expect((await hit(url, { message: "Three" })).status).toBe(200);
    await call("DELETE", `/apps/${appId}`, "admin");
    // Someone who may add apps, and nothing else.
    const role = (await call("POST", "/admin/roles", "admin", { label: "Apps", rank: 1, permissions: ["manage_apps"] })).json;
    await m.db.update(m.memberships).set({ role: role.role?.name ?? "apps" }).where(eq(m.memberships.userId, id.cat));
    expect((await add({ channelId: id.news }, "cat")).status).toBe(400);
    expect((await add({ channelId: id.staff }, "cat")).status).toBe(400);
    expect((await add({ mentions: true }, "cat")).json.error).toContain("Mention everyone");
    const own = (await add({}, "cat")).json;
    expect((await call("PATCH", `/apps/${own.id}`, "cat", { name: "Weather", channelId: id.general, mentions: true })).status).toBe(400);
    await call("DELETE", `/apps/${own.id}`, "cat");
  });

  it("only notifies people when staff allow it", async () => {
    const bob = await login("bob");
    await bob.join(id.random);
    const quiet = (await add()).json, loud = (await add({ name: "Alarm", mentions: true })).json;
    const before = (await unread("bob", id.general)).mentions;
    const first = (await hit(quiet.url, { message: "@everyone @bob look" })).json.id;
    expect(await bob.wait((x) => x.type === "channel.activity" && x.messageId === first)).toMatchObject({ mention: false });
    expect((await unread("bob", id.general)).mentions).toBe(before);
    for (const message of ["@bob look", "@everyone look"]) {
      const sent = (await hit(loud.url, { message })).json.id;
      expect(await bob.wait((x) => x.type === "channel.activity" && x.messageId === sent)).toMatchObject({ mention: true });
    }
    expect((await unread("bob", id.general)).mentions).toBe(before + 2);
    for (const a of [quiet, loud]) await call("DELETE", `/apps/${a.id}`, "admin");
  });

  it("understands GitHub, as JSON or as a form", async () => {
    const { json: { id: appId, url } } = await add({ name: "GitHub" });
    const payload = { action: "published", repository: { full_name: "ann/bird" }, release: { tag_name: "v2", body: "Better" } };
    const post = async (body: unknown, event = "release", type = "application/json") => (await hit(url, body, { "x-github-event": event, "content-type": type })).json;
    const ids = [(await post(payload)).id, (await post(`payload=${encodeURIComponent(JSON.stringify(payload))}`, "release", "application/x-www-form-urlencoded")).id];
    for (const x of ids) expect(await m.loadMessage(x, SECRET)).toMatchObject({ content: "Better", card: { title: "ann/bird: v2 released" } });
    expect(await post({ action: "created" }, "star")).toEqual({ ok: true, skipped: true });
    await call("DELETE", `/apps/${appId}`, "admin");
  });

  it("can be switched off by the Aviary, and stops when its channel goes", async () => {
    const extra = (await call("POST", "/channels", "admin", { name: "extra" })).json.channel.id;
    const { json: { id: appId, url } } = await add({ channelId: extra });
    expect((await call("POST", `/aviary/apps/${appId}/off`, "admin")).status).toBe(403);
    await m.db.update(m.users).set({ appRole: "warden" }).where(eq(m.users.id, id.mod));
    expect((await call("GET", `/aviary/nests/${id.home}`, "mod")).json.apps).toMatchObject([{ id: appId }]);
    expect((await call("POST", `/aviary/apps/${appId}/off`, "mod")).status).toBe(200);
    expect((await hit(url, { message: "Hi" })).status).toBe(403);
    expect((await call("POST", `/apps/${appId}/test`, "admin")).status).toBe(403);
    await call("POST", `/aviary/apps/${appId}/on`, "mod");
    expect((await call("POST", `/apps/${appId}/test`, "admin")).status).toBe(200);
    const sent = (await hit(url, { message: "Hi" })).json.id;
    expect((await call("DELETE", `/aviary/messages/${sent}`, "mod")).status).toBe(200);
    await call("DELETE", `/channels/${extra}`, "admin");
    expect((await hit(url, { message: "Hi" })).status).toBe(409);
    expect((await call("GET", "/apps", "ada")).json.apps).toMatchObject([{ channel: null }]);
    await call("DELETE", `/apps/${appId}`, "admin");
  });

  it("stops at ten apps in a nest", async () => {
    const made = await Promise.all(Array.from({ length: 11 }, (_, i) => add({ name: `App ${i}` })));
    expect(made.filter((r) => r.status === 200)).toHaveLength(10);
    expect(made.find((r) => r.status !== 200)!.json.error).toContain("up to 10");
    for (const r of made) if (r.json.id) await call("DELETE", `/apps/${r.json.id}`, "admin");
  });

  it("gives each person a calendar that keeps up, and stops when they leave", async () => {
    const at = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
    const event = (await call("POST", "/events", "admin", { title: "Games", startsAt: at(2), endsAt: null })).json.id;
    expect((await call("GET", "/events/calendar", "ada")).json).toEqual({ link: null });
    const url = (await call("POST", "/events/calendar", "ada")).json.url as string;
    const read = async (link = url) => { const res = await api.app.inject({ method: "GET", url: new URL(link).pathname }); return { status: res.statusCode as number, type: res.headers["content-type"], body: res.body as string }; };
    const first = await read();
    expect(first).toMatchObject({ status: 200, type: "text/calendar; charset=utf-8" });
    expect(first.body).toContain(`UID:${event}@sparrowapp.au\r\n`);
    expect(first.body).toContain("SUMMARY:Games\r\n");
    expect((await call("GET", "/events/calendar", "ada")).json.link.lastUsedAt).toBeTruthy();
    await call("PATCH", `/events/${event}`, "admin", { title: "Board games", startsAt: at(3), endsAt: null });
    expect((await read()).body).toContain(`UID:${event}@sparrowapp.au\r\n`);
    expect((await read()).body).toContain("SUMMARY:Board games\r\n");
    await call("POST", `/events/${event}/cancel`, "admin", {});
    expect((await read()).body).toContain("STATUS:CANCELLED");
    // A new link replaces the old one. A wrong one, or someone who may not be here, gets nothing.
    const next = (await call("POST", "/events/calendar", "ada")).json.url as string;
    expect((await read()).status).toBe(404);
    expect((await read(next)).status).toBe(200);
    expect((await read(next.replace(".ics", "x.ics"))).status).toBe(404);
    const here = eq(m.memberships.userId, id.ada);
    await m.db.update(m.memberships).set({ banned: true }).where(here);
    expect((await read(next)).status).toBe(404);
    await m.db.update(m.memberships).set({ banned: false }).where(here);
    await m.db.update(m.users).set({ banned: true }).where(eq(m.users.id, id.ada));
    expect((await read(next)).status).toBe(404);
    await m.db.update(m.users).set({ banned: false }).where(eq(m.users.id, id.ada));
    expect((await read(next)).status).toBe(200);
    expect((await call("POST", `/nests/${id.home}/leave`, "ada")).status).toBe(200);
    await m.db.insert(m.memberships).values({ workspaceId: id.home, userId: id.ada, role: "member", welcomedAt: new Date() });
    expect((await read(next)).status).toBe(404); // even if they come back
    const bobs = (await call("POST", "/events/calendar", "bob")).json.url as string;
    await call("DELETE", "/events/calendar", "bob");
    expect((await read(bobs)).status).toBe(404);
  });
});
