import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { WebSocket } from "ws";
import { eq } from "drizzle-orm";
import { signToken } from "@sparrow/shared/token";

// The real API and the real gateway sharing one database, driven the way the
// web client drives them. Gated like the other DB tests.
const RUN = process.env.RUN_DB_TESTS === "1";
const DB_PORT = 59447;
const WS_PORT = 59448;
const SECRET = "realtime-secret";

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

(RUN ? describe : describe.skip)("realtime integration", () => {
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

  describe("security", () => {
    it("answers a health check, and nothing else, over plain http", async () => {
    const get = async (path: string) => (await fetch(`http://127.0.0.1:${WS_PORT}${path}`)).status;
    expect(await get("/health")).toBe(200);
    expect(await get("/")).toBe(426);
  });

  it("refuses a token that has not passed two-factor", async () => {
      const c = await Client.open(tok(id.ada, "mfa")); open.push(c);
      await c.wait((x) => x.type === "auth.error");
      c.send({ type: "channel.join", channelId: id.general });
      await expect(c.wait((x) => x.type === "history", 300)).rejects.toThrow();
    });
    it("ends sign-ins one by one, all at once, and on a password reset", async () => {
      const { totpCode } = await import("../../api/src/totp.js");
      const CHROME = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";
      const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Mobile/15E148 Safari/604.1";
      const as = async (token: string | undefined, method: string, url: string, body?: unknown, agent = CHROME) => {
        const res = await api.app.inject({ method, url, headers: { "user-agent": agent, ...(body ? { "content-type": "application/json" } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) }, payload: body as any });
        return { status: res.statusCode as number, json: JSON.parse(res.body) };
      };
      const who = { email: "dee@t.co", username: "dee_1", displayName: "Dee", password: "first password" };
      const reg = (await as(undefined, "POST", "/auth/register", who)).json;
      const dee = reg.user.id as string;
      const { secret } = (await as(undefined, "POST", "/auth/mfa/setup", { mfaToken: reg.mfaToken })).json;
      const laptop = (await as(undefined, "POST", "/auth/mfa/enable", { mfaToken: reg.mfaToken, code: totpCode(secret) })).json.token as string;
      await m.db.delete(m.sessions).where(eq(m.sessions.id, dee)); // the made-up one from the test set-up
      const half = async (password: string) => (await as(undefined, "POST", "/auth/login", { email: who.email, password })).json.mfaToken as string;
      const signIn = async (password: string, agent?: string) => (await as(undefined, "POST", "/auth/mfa/verify", { mfaToken: await half(password), method: "totp", code: totpCode(secret) }, agent)).json.token as string;
      const phone = await signIn(who.password, IPHONE), tablet = await signIn(who.password);
      const works = async (t: string) => (await as(t, "GET", "/me")).status;
      const live = async (t: string) => { const c = await Client.open(t); open.push(c); return { c, first: await c.wait((x) => x.type === "auth.ok" || x.type === "auth.error") }; };

      const list = (await as(laptop, "GET", "/me/sessions")).json.sessions;
      expect(list.map((s: any) => s.device).sort()).toEqual(["Chrome on Windows", "Chrome on Windows", "Safari on iPhone"]);
      expect(list.filter((s: any) => s.current)).toHaveLength(1);
      expect(JSON.stringify(list)).not.toMatch(/127\.0\.0\.1|Mozilla/);

      // A token that names no sign-in, or someone else's, opens nothing.
      const { sid: _none, ...bare } = { userId: dee, displayName: "x", exp: Date.now() + 60_000, sid: "" };
      for (const t of [signToken(bare, SECRET), signToken({ ...bare, sid: id.ada }, SECRET), signToken({ ...bare, sid: "nonsense" }, SECRET)]) {
        expect(await works(t)).toBe(401);
        expect((await live(t)).first.type).toBe("auth.error");
      }

      // Nobody can end another person's sign-in.
      const phoneId = list.find((s: any) => s.device === "Safari on iPhone").id;
      await call("DELETE", `/me/sessions/${phoneId}`, "ada");
      expect(await works(phone)).toBe(200);

      const onPhone = (await live(phone)).c, onLaptop = (await live(laptop)).c;
      await as(laptop, "DELETE", `/me/sessions/${phoneId}`);
      await gateway.onBusEvent({ type: "sessions", userId: dee });
      expect((await onPhone.wait((x) => x.type === "auth.error")).reason).toMatch(/signed out/);
      expect(await works(phone)).toBe(401);
      expect((await live(phone)).first.type).toBe("auth.error");
      await onLaptop.join(id.general); // still connected

      await as(laptop, "POST", "/me/sessions/end-others");
      expect([await works(tablet), await works(laptop)]).toEqual([401, 200]);
      const out = await signIn(who.password);
      await as(out, "POST", "/auth/logout");
      expect([await works(out), await works(laptop)]).toEqual([401, 200]);

      // Changing a name keeps the same sign-in.
      await m.db.update(m.users).set({ emailVerified: true }).where(eq(m.users.id, dee));
      const renamed = (await as(laptop, "PATCH", "/me/display-name", { displayName: "Dee Two" })).json.token;
      expect(await works(renamed)).toBe(200);
      expect((await as(renamed, "GET", "/me/sessions")).json.sessions).toHaveLength(1);

      // A reset signs out everything, spends other reset links and cancels a half-finished sign-in.
      const waiting = await half(who.password);
      const later = new Date(Date.now() + 60_000);
      await m.db.insert(m.emailTokens).values(["reset-a", "reset-b"].map((token) => ({ token, userId: dee, type: "reset", expiresAt: later })));
      expect((await as(undefined, "POST", "/auth/reset-password", { token: "reset-a", password: "second password" })).status).toBe(200);
      await gateway.onBusEvent({ type: "sessions", userId: dee });
      await onLaptop.wait((x) => x.type === "auth.error");
      expect([await works(laptop), await works(renamed)]).toEqual([401, 401]);
      expect((await as(undefined, "POST", "/auth/mfa/verify", { mfaToken: waiting, method: "totp", code: totpCode(secret) })).status).toBe(401);
      expect((await as(undefined, "POST", "/auth/reset-password", { token: "reset-b", password: "third password" })).status).toBe(400);
      const back = await signIn("second password");
      expect(await works(back)).toBe(200);

      // Sign-ins that have run out stop working even if the token says otherwise.
      await m.db.update(m.sessions).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(m.sessions.userId, dee));
      expect(await works(back)).toBe(401);
    });
    it("keeps staff channels from members on every path", async () => {
      const mod = await login("mod"); await mod.join(id.staff);
      const secret = (await mod.say(id.staff, "secretword plans")).message;
      mod.send({ type: "message.pin", channelId: id.staff, messageId: secret.id, pinned: true });
      await mod.wait((x) => x.type === "message.pinned");
      const ada = await login("ada");
      ada.send({ type: "channel.join", channelId: id.staff });
      await ada.wait((x) => x.type === "error");
      expect((await ada.say(id.staff, "let me in")).type).toBe("error");
      ada.send({ type: "message.react", channelId: id.general, messageId: secret.id, emoji: "x" });
      expect((await call("GET", "/search?q=secretword", "ada")).json.results).toEqual([]);
      expect((await call("GET", "/search?q=secretword", "mod")).json.results).toHaveLength(1);
      for (const p of ["pins", "messages"]) expect((await call("GET", `/channels/${id.staff}/${p}`, "ada")).status).toBe(404);
      expect((await call("POST", "/reports", "ada", { messageId: secret.id, reason: "probe" })).status).toBe(404);
      const [row] = await m.db.select().from(m.messageReactions).where(eq(m.messageReactions.messageId, secret.id));
      expect(row).toBeUndefined();
      expect(ada.seen.some((x) => x.channelId === id.staff)).toBe(false);
    });
    it("only takes emoji as reactions, but lets older odd ones be removed", async () => {
      const ada = await login("ada"); await ada.join(id.random);
      const msg = (await ada.say(id.random, "react to me")).message;
      const react = (emoji: string) => ada.send({ type: "message.react", channelId: id.random, messageId: msg.id, emoji });
      react("buy at x.co");
      expect((await ada.wait((x) => x.type === "error")).reason).toMatch(/only react with an emoji/);
      react("\u{1F468}\u200D\u{1F469}\u200D\u{1F467}\u200D\u{1F466}");
      await ada.wait((x) => JSON.stringify(x).includes("\u{1F468}"));
      await m.db.insert(m.messageReactions).values({ messageId: msg.id, userId: id.ada, emoji: "old" });
      react("old");
      for (let i = 0; i < 40; i++) { if (!(await m.db.select().from(m.messageReactions).where(eq(m.messageReactions.emoji, "old"))).length) break; await new Promise((r) => setTimeout(r, 25)); }
      const left = await m.db.select().from(m.messageReactions).where(eq(m.messageReactions.messageId, msg.id));
      expect(left).toHaveLength(1);
      expect(left[0].emoji).toContain("\u{1F468}");
    });
    it("stops someone from editing where they can no longer post", async () => {
      const ada = await login("ada");
      const [row] = await m.db.insert(m.messages).values({ channelId: id.news, authorId: id.ada, content: "from when this was an ordinary channel" }).returning();
      await ada.join(id.news);
      ada.send({ type: "message.edit", channelId: id.news, messageId: row.id, content: "an announcement of my own" });
      expect((await ada.wait((x) => x.type === "error")).reason).toMatch(/no longer post/);
      expect((await m.db.select().from(m.messages).where(eq(m.messages.id, row.id)))[0].content).toMatch(/ordinary/);
      await m.db.delete(m.messages).where(eq(m.messages.id, row.id));
    });
    it("lets only staff post announcements and only channel managers make channels", async () => {
      const ada = await login("ada"), mod = await login("mod");
      expect((await ada.say(id.news, "hi")).reason).toMatch(/announcement/);
      await mod.join(id.news);
      expect((await mod.say(id.news, "Welcome")).type).toBe("message.new");
      expect((await call("POST", "/channels", "ada", { name: "mine" })).status).toBe(403);
    });
    it("cuts off a banned member at once, on both services", async () => {
      const cat = await login("cat");
      expect((await call("POST", `/admin/members/${id.cat}/ban`, "admin", {})).status).toBe(200);
      await gateway.onBusEvent({ type: "user", userId: id.cat });
      await cat.wait((x) => x.type === "nests.changed");
      cat.send({ type: "channel.join", channelId: id.general });
      expect((await cat.wait((x) => x.type === "error")).reason).toMatch(/not available/);
      expect((await call("GET", "/channels", "cat")).status).toBe(403);
      expect((await call("GET", "/nests", "cat")).json.nests).toEqual([]);
      expect((await call("GET", "/me", "cat")).json.permissions).toEqual([]); // still signed in, just not here
      await call("POST", `/admin/members/${id.cat}/unban`, "admin", {});
    });
    it("stops a muted member from editing around the mute", async () => {
      const bob = await login("bob"); await bob.join(id.random);
      const msg = (await bob.say(id.random, "fine")).message;
      await call("POST", `/admin/members/${id.bob}/mute`, "admin", { minutes: 5 });
      bob.send({ type: "message.edit", channelId: id.random, messageId: msg.id, content: "not fine" });
      expect((await bob.wait((x) => x.type === "error")).reason).toMatch(/muted/);
      await call("POST", `/admin/members/${id.bob}/unmute`, "admin", {});
    });
  });

  it("shows the latest message in each channel, and keeps it right when that is edited or deleted", async () => {
    const ada = await login("ada"), bob = await login("bob"), mod = await login("mod");
    await ada.join(id.random); await bob.join(id.general); await mod.join(id.staff);
    const first = (await ada.say(id.random, "the first one")).message, second = (await ada.say(id.random, "the second one")).message;
    expect(await bob.wait((x) => x.type === "channel.activity" && x.messageId === second.id)).toMatchObject({ preview: "the second one", at: second.createdAt });
    expect((await unread("bob", id.random)).last).toEqual({ id: second.id, authorId: id.ada, authorName: second.authorName, text: "the second one", system: false, at: second.createdAt });
    // Bob is looking at another channel, and still hears that it changed.
    ada.send({ type: "message.edit", channelId: id.random, messageId: second.id, content: "second thoughts" });
    expect(await bob.wait((x) => x.type === "message.edited" && x.messageId === second.id)).toMatchObject({ content: "second thoughts" });
    ada.send({ type: "message.delete", channelId: id.random, messageId: second.id });
    await bob.wait((x) => x.type === "message.deleted" && x.messageId === second.id);
    expect((await unread("bob", id.random)).last.id).toBe(first.id);
    // But not about a channel he cannot see.
    const hidden = (await mod.say(id.staff, "just for staff")).message;
    mod.send({ type: "message.edit", channelId: id.staff, messageId: hidden.id, content: "still just for staff" });
    mod.send({ type: "message.delete", channelId: id.staff, messageId: hidden.id });
    await mod.wait((x) => x.type === "message.deleted" && x.messageId === hidden.id);
    await ada.say(id.general, "a marker");
    await bob.wait((x) => x.type === "message.new" && x.message.content === "a marker");
    expect(bob.seen.some((x) => x.channelId === id.staff)).toBe(false);
    expect(await unread("bob", id.staff)).toBeUndefined();
  });
  it("counts unread and mentions, and clears them when read", async () => {
    const ada = await login("ada"), bob = await login("bob");
    await ada.join(id.random); await bob.join(id.general);
    const before = await unread("bob", id.random);
    await ada.say(id.random, "plain");
    const last = (await ada.say(id.random, "hey @bob")).message;
    expect((await bob.wait((x) => x.type === "channel.activity" && x.mention))).toMatchObject({ preview: "hey @bob", authorId: id.ada }); // the app leaves out people bob ignores
    const now = await unread("bob", id.random);
    expect([now.unread - before.unread, now.mentions - before.mentions]).toEqual([2, 1]);
    expect(await unread("ada", id.random)).toMatchObject({ unread: 0, mentions: 0 });
    bob.send({ type: "channel.ack", channelId: id.random, messageId: last.id });
    await bob.join(id.random);
    expect(await unread("bob", id.random)).toMatchObject({ unread: 0, mentions: 0 });
  });

  it("only lets permitted people ping everyone", async () => {
    const ada = await login("ada"), admin = await login("admin");
    await ada.join(id.general); await admin.join(id.general);
    const start = (await unread("bob", id.general)).mentions;
    expect((await ada.say(id.general, "@everyone hi")).message.pingsAll).toBe(false);
    expect((await unread("bob", id.general)).mentions).toBe(start);
    expect((await admin.say(id.general, "@everyone hi")).message.pingsAll).toBe(true);
    expect((await unread("bob", id.general)).mentions).toBe(start + 1);
  });

  it("replies with a preview, and pings unless told not to", async () => {
    const ada = await login("ada"), bob = await login("bob");
    await ada.join(id.general); await bob.join(id.general);
    const root = (await ada.say(id.general, "question?")).message;
    const start = (await unread("ada", id.general)).mentions;
    const quiet = (await bob.say(id.general, "quiet answer", { replyToId: root.id, replyPing: false })).message;
    expect(quiet.replyTo).toMatchObject({ id: root.id, authorName: "ada", content: "question?", deleted: false });
    expect((await unread("ada", id.general)).mentions).toBe(start);
    await bob.say(id.general, "answer", { replyToId: root.id });
    expect((await unread("ada", id.general)).mentions).toBe(start + 1);
    ada.send({ type: "message.delete", channelId: id.general, messageId: root.id });
    await ada.wait((x) => x.type === "message.deleted");
    const page = await ada.join(id.general);
    expect(page.messages.find((x: any) => x.id === quiet.id).replyTo).toMatchObject({ deleted: true, content: "" });
  });

  it("pages through history without gaps or repeats, and jumps to a message", async () => {
    const ch = (await call("POST", "/channels", "admin", { name: "long" })).json.channel.id;
    // Identical timestamps are the worst case for a time-based cursor.
    const at = new Date();
    const rows = await m.db.insert(m.messages).values(Array.from({ length: 120 }, (_, i) => ({ channelId: ch, authorId: id.ada, content: `n${i}`, createdAt: at }))).returning();
    const seen: string[] = [];
    let page = (await call("GET", `/channels/${ch}/messages`, "bob")).json;
    for (;;) { seen.unshift(...page.messages.map((x: any) => x.id)); if (!page.hasMore) break; page = (await call("GET", `/channels/${ch}/messages?before=${seen[0]}`, "bob")).json; }
    expect(seen).toHaveLength(120);
    expect(new Set(seen)).toEqual(new Set(rows.map((r: any) => r.id)));
    const around = (await call("GET", `/channels/${ch}/messages?around=${seen[60]}`, "bob")).json;
    expect(around.messages.map((x: any) => x.id)).toEqual(seen.slice(36, 86));
    expect(around).toMatchObject({ hasMore: true, hasNewer: true });
    const after = (await call("GET", `/channels/${ch}/messages?after=${seen[85]}`, "bob")).json;
    expect(after.messages.map((x: any) => x.id)).toEqual(seen.slice(86));
    expect(after.hasNewer).toBe(false);
    expect((await call("GET", `/channels/${id.random}/messages?before=${seen[0]}`, "bob")).status).toBe(404);
  });

  it("starts one thread per message and keeps it as private as its channel", async () => {
    const ada = await login("ada"); await ada.join(id.random);
    const root = (await ada.say(id.random, "lunch?")).message;
    const [a, b] = await Promise.all(["ada", "bob"].map((w) => call("POST", `/channels/${id.random}/threads`, w, { messageId: root.id })));
    expect(a!.json.channel.id).toBe(b!.json.channel.id);
    const thread = a!.json.channel;
    expect(thread).toMatchObject({ kind: "thread", name: "lunch?", parentId: id.random });
    const bob = await login("bob"); await bob.join(thread.id); await bob.say(thread.id, "yes");
    expect((await ada.wait((x) => x.type === "message.thread" && x.thread.count === 1)).messageId).toBe(root.id);
    await call("PATCH", `/channels/${id.random}`, "admin", { visibility: "staff" });
    expect((await call("GET", `/channels/${thread.id}/messages`, "ada")).status).toBe(404);
    await gateway.onBusEvent({ type: "channels", nestId: id.home });
    expect((await bob.say(thread.id, "still here?")).type).toBe("error");
    await call("PATCH", `/channels/${id.random}`, "admin", { visibility: "public" });
  });

  it("shares files by signed link, and stops when the message is deleted", async () => {
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]), Buffer.from("pixels")]);
    const file = (await call("POST", "/uploads?filename=cat.png&width=10&height=5", "ada", png, true)).json.attachment;
    expect(file).toMatchObject({ mime: "image/png", width: 10, height: 5, filename: "cat.png" });
    const ada = await login("ada"), bob = await login("bob"); await ada.join(id.general);
    expect((await bob.say(id.general, "", { attachmentIds: [file.id] })).type).toBe("error"); // not bob's file
    // A file taken back out before sending is gone, but only its owner can do that.
    const unsent = (await call("POST", "/uploads?filename=oops.png", "ada", png, true)).json.attachment;
    await call("DELETE", `/uploads/${unsent.id}`, "bob");
    expect((await call("GET", unsent.url)).status).toBe(200);
    await call("DELETE", `/uploads/${unsent.id}`, "ada");
    expect((await call("GET", unsent.url)).status).toBe(404);
    const sent = (await ada.say(id.general, "", { attachmentIds: [file.id] })).message;
    expect(sent.attachments[0].id).toBe(file.id);
    await call("DELETE", `/uploads/${file.id}`, "ada"); // already sent, so this does nothing
    const got = await call("GET", sent.attachments[0].url);
    expect(got.status).toBe(200);
    expect(got.res.rawPayload).toEqual(png);
    expect(got.res.headers["x-content-type-options"]).toBe("nosniff");
    expect((await call("GET", `/files/${file.id}`)).status).toBe(404);
    const [one, two] = [(await call("POST", "/uploads?filename=1.png", "ada", png, true)).json.attachment.id, (await call("POST", "/uploads?filename=2.png", "ada", png, true)).json.attachment.id];
    expect((await ada.say(id.general, "", { attachmentIds: [two, one] })).message.attachments.map((a: any) => a.filename)).toEqual(["2.png", "1.png"]);
    expect((await call("GET", "/search?q=has:image", "bob")).json.results.map((r: any) => r.id)).toContain(sent.id);
    // Hidden ones say so to everyone, and only files in the message can be marked.
    const [cover, open] = [(await call("POST", "/uploads?filename=3.png", "ada", png, true)).json.attachment.id, (await call("POST", "/uploads?filename=4.png", "ada", png, true)).json.attachment.id];
    const mixed = (await ada.say(id.general, "", { attachmentIds: [cover, open], hiddenIds: [cover, file.id] })).message;
    expect(mixed.attachments.map((a: any) => a.hidden)).toEqual([true, false]);
    const history = (await bob.join(id.general)).messages;
    expect(history.find((m: any) => m.id === mixed.id).attachments.map((a: any) => a.hidden)).toEqual([true, false]);
    expect(history.find((m: any) => m.id === sent.id).attachments[0].hidden).toBe(false);
    const html = (await call("POST", "/uploads?filename=x.png", "ada", Buffer.from("<script>1</script>"), true)).json.attachment;
    expect((await call("GET", html.url)).res.headers["content-disposition"]).toMatch(/^attachment/);
    ada.send({ type: "message.delete", channelId: id.general, messageId: sent.id });
    await ada.wait((x) => x.type === "message.deleted");
    expect((await call("GET", sent.attachments[0].url)).status).toBe(404);
  });

  it("sets and replaces a profile picture", async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]);
    const up = async (b: Buffer) => (await call("POST", "/uploads?filename=me.png", "ada", b, true)).json.attachment.id;
    expect((await call("PUT", "/me/avatar", "ada", { attachmentId: await up(Buffer.from("nope")) })).status).toBe(400);
    const first = (await call("PUT", "/me/avatar", "ada", { attachmentId: await up(png) })).json.avatarUrl;
    expect((await call("GET", first)).status).toBe(200);
    await call("PUT", "/me/avatar", "ada", { attachmentId: await up(png) });
    expect((await call("GET", first)).status).toBe(404);
    expect((await call("GET", "/members", "bob")).json.members.find((x: any) => x.id === id.ada).avatarUrl).toMatch(/^\/files\//);
  });

  it("gives a nest a picture, which only its staff can change", async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]);
    const up = async (who: string, b = png) => (await call("POST", "/uploads?filename=nest.png", who, b, true)).json.attachment.id;
    const set = (who: string, attachmentId: unknown) => call("PUT", `/nests/${id.home}/picture`, who, { attachmentId });
    const shown = async (who = "bob") => (await call("GET", "/nests", who)).json.nests.find((n: any) => n.id === id.home).iconUrl;
    expect(await shown()).toBeNull();
    expect((await set("bob", await up("bob"))).status).toBe(403);
    expect((await set("admin", await up("admin", Buffer.from("nope")))).status).toBe(400);
    expect((await set("admin", await up("bob"))).status).toBe(400); // somebody else's file
    expect((await call("PUT", `/nests/${id.ada}/picture`, "admin", { attachmentId: null })).status).toBe(404);
    const first = (await set("admin", await up("admin"))).json.iconUrl;
    expect((await call("GET", first)).status).toBe(200);
    expect(await shown()).toBe(first);
    const second = (await set("admin", await up("admin"))).json.iconUrl;
    const wide = await up("admin");
    await m.db.update(m.attachments).set({ kind: "nest-banner" }).where(eq(m.attachments.id, wide));
    await m.db.update(m.workspaces).set({ bannerId: wide }).where(eq(m.workspaces.id, id.home));
    expect([(await call("GET", first)).status, (await call("GET", second)).status]).toEqual([404, 200]);
    expect((await call("POST", `/aviary/nests/${id.home}/clear-picture`, "bob")).status).toBe(403);
    await m.db.update(m.users).set({ appRole: "warden" }).where(eq(m.users.id, id.mod));
    expect((await call("POST", `/aviary/nests/${id.home}/clear-picture`, "mod")).status).toBe(200);
    await m.db.update(m.users).set({ appRole: "member" }).where(eq(m.users.id, id.mod));
    expect([await shown(), (await call("GET", second)).status]).toEqual([null, 404]);
    expect(await m.db.select().from(m.attachments).where(eq(m.attachments.id, wide))).toEqual([]); // its banner goes too
    await set("admin", await up("admin"));
    expect((await set("admin", null)).json.iconUrl).toBeNull();
    expect(await shown()).toBeNull();
  });

  it("removes someone's files from the disk when they delete their account", async () => {
    const { hashPassword } = await import("../../api/src/auth.js");
    const [u] = await m.db.insert(m.users).values({ email: "gone@t.co", username: "gone_1", displayName: "Gone", passwordHash: hashPassword("a good password"), emailVerified: true }).returning();
    await m.db.insert(m.memberships).values({ workspaceId: id.home, userId: u.id });
    id.gone = u.id;
    const file = (await call("POST", "/uploads?filename=g.png", "gone", Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]), true)).json.attachment;
    const { readdirSync } = await import("node:fs");
    expect(readdirSync(process.env.UPLOAD_DIR!)).toContain(file.id);
    expect((await call("POST", "/me/delete", "gone", { password: "a good password" })).status).toBe(200);
    expect(readdirSync(process.env.UPLOAD_DIR!)).not.toContain(file.id);
  });

  it("shows a banner on profiles, and lets Aviary staff take pictures down", async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]);
    const up = async (b: Buffer) => (await call("POST", "/uploads?filename=wide.png", "ada", b, true)).json.attachment.id;
    const seen = async () => (await call("GET", `/users/${id.ada}`, "bob")).json.profile;
    const marked = async () => [(await seen()).songbird, (await call("GET", "/members", "bob")).json.members.find((x: any) => x.id === id.ada).songbird];
    expect((await seen()).bannerUrl).toBeNull();
    expect(await marked()).toEqual([false, false]);
    // Banners are for Songbird, which only keepers can give, one month at a time or more.
    const early = await up(png);
    expect((await call("PUT", "/me/banner", "ada", { attachmentId: early })).status).toBe(403);
    await m.db.update(m.users).set({ appRole: "keeper" }).where(eq(m.users.id, id.admin));
    await m.db.update(m.users).set({ appRole: "warden" }).where(eq(m.users.id, id.mod));
    const premium = (months: unknown, who = "admin", to = id.ada) => call("POST", `/aviary/people/${to}/premium`, who, { months });
    for (const who of ["ada", "mod"]) expect((await premium(1, who)).status).toBe(403);
    for (const odd of [-1, 1.5, 25, "1", undefined]) expect((await premium(odd)).status).toBe(400);
    const days = (r: any) => Math.round((Date.parse(r.json.premiumUntil) - Date.now()) / 86_400_000);
    const one = days(await premium(1)), three = days(await premium(2)); // more time is added on, not started again
    expect(one >= 28 && one <= 31 && three >= 89 && three <= 92, `${one}, ${three}`).toBe(true);
    for (const to of [id.admin, id.bob]) expect((await premium(1, "admin", to)).status).toBe(200);
    expect((await call("PUT", "/me/banner", "ada", { attachmentId: await up(Buffer.from("nope")) })).status).toBe(400);
    const file = await up(png);
    expect((await call("PUT", "/me/banner", "bob", { attachmentId: file })).status).toBe(400); // not bob's file
    const first = (await call("PUT", "/me/banner", "ada", { attachmentId: file })).json.bannerUrl;
    expect((await seen()).bannerUrl).toBe(first);
    expect((await call("GET", "/me", "ada")).json.profile.bannerUrl).toBe(first);
    expect(await marked()).toEqual([true, true]);
    expect(JSON.stringify((await call("GET", "/members", "bob")).json)).not.toMatch(/premiumUntil|paidUntil/); // the dates stay private
    // When it runs out the banner is hidden, not deleted, and comes back on renewal.
    await m.db.update(m.users).set({ premiumUntil: new Date(Date.now() - 1000) }).where(eq(m.users.id, id.ada));
    expect((await seen()).bannerUrl).toBeNull();
    expect(await marked()).toEqual([false, false]);
    expect((await call("GET", "/me", "ada")).json.profile).toMatchObject({ bannerUrl: first, premiumUntil: null });
    expect((await call("PUT", "/me/banner", "ada", { attachmentId: early })).status).toBe(403);
    expect(days(await premium(1))).toBe(one); // counted from today, not from when it ran out
    expect((await seen()).bannerUrl).toBe(first);
    // One file cannot be both, or removing one would break the other.
    expect((await call("PUT", "/me/avatar", "ada", { attachmentId: file })).status).toBe(400);
    const second = (await call("PUT", "/me/banner", "ada", { attachmentId: await up(png) })).json.bannerUrl;
    const face = (await call("PUT", "/me/avatar", "ada", { attachmentId: await up(png) })).json.avatarUrl;
    expect([(await call("GET", first)).status, (await call("GET", second)).status]).toEqual([404, 200]);

    expect((await call("POST", `/aviary/people/${id.ada}/clear-pictures`, "bob")).status).toBe(403);
    expect((await call("GET", "/aviary/people?q=ada", "mod")).json.people[0]).toMatchObject({ avatarUrl: face, bannerUrl: second });
    expect((await call("POST", `/aviary/people/${id.ada}/clear-pictures`, "mod")).status).toBe(200);
    expect(await seen()).toMatchObject({ avatarUrl: null, bannerUrl: null });
    for (const url of [second, face]) expect((await call("GET", url)).status).toBe(404);
    expect((await call("GET", "/aviary/log", "mod")).json.entries[0].action).toBe("person.pictures");
    // Ending Songbird stops new banners, but nobody is stuck with an old one.
    await call("PUT", "/me/banner", "ada", { attachmentId: early });
    expect((await premium(0)).json.premiumUntil).toBeNull();
    expect((await seen()).bannerUrl).toBeNull();
    expect((await call("PUT", "/me/banner", "ada", { attachmentId: null })).status).toBe(200);
    for (const who of ["mod", "admin", "bob"]) await m.db.update(m.users).set({ appRole: "member", premiumUntil: null }).where(eq(m.users.id, id[who]));
  });

  it("hides invisible people and shares statuses", async () => {
    const ada = await login("ada"), bob = await login("bob");
    ada.send({ type: "presence.set", status: "dnd", customStatus: "at church" });
    await bob.wait((x) => x.type === "presence.update" && x.online.some((p: any) => p.userId === id.ada && p.status === "dnd" && p.customStatus === "at church"));
    ada.send({ type: "presence.set", status: "invisible", customStatus: null });
    await bob.wait((x) => x.type === "presence.update" && !x.online.some((p: any) => p.userId === id.ada));
    ada.send({ type: "presence.set", status: "online", customStatus: null });
  });

  it("records staff actions for those allowed to see them", async () => {
    const log = (await call("GET", "/admin/audit", "admin")).json.entries;
    expect(log.map((e: any) => e.action)).toEqual(expect.arrayContaining(["member.ban", "member.mute", "channel.create", "channel.update"]));
    expect(log.find((e: any) => e.action === "member.ban")).toMatchObject({ actorName: "admin", target: "@cat_1" });
    expect((await call("GET", "/admin/audit", "mod")).status).toBe(403);
  });
});
