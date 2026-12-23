import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { eq } from "drizzle-orm";
import { signToken } from "@sparrow/shared/token";

const RUN = process.env.RUN_DB_TESTS === "1";
const DB_PORT = 59461, WS_PORT = 59462, SECRET = "emoji-secret";
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
let pdb: any, server: any, api: any, gateway: any, m: any, dir = "";
const id: any = {};
const sockets: WebSocket[] = [];
const auth = (who: string) => signToken({ userId: id[who], sid: id[who], displayName: who, exp: Date.now() + 3_600_000 }, SECRET);
async function call(method: string, url: string, who: string, body?: unknown, nest = id.nest) {
  const raw = Buffer.isBuffer(body);
  const res = await api.app.inject({ method, url, payload: body as any, headers: { authorization: `Bearer ${auth(who)}`, "x-sparrow-nest": nest, ...(body === undefined ? {} : { "content-type": raw ? "application/octet-stream" : "application/json" }) } });
  return { status: res.statusCode as number, json: JSON.parse(res.body) };
}
const upload = async (who: string, data: Buffer = PNG) => (await call("POST", "/uploads?filename=a.png", who, data)).json.attachment.id as string;
const add = async (who: string, kind: string, name: string, nest?: string) => call("POST", "/emojis", who, { kind, name, attachmentId: await upload(who) }, nest);
const list = async (who: string, nest?: string) => (await call("GET", "/emojis", who, undefined, nest)).json;
async function login(who: string) {
  const ws = new WebSocket(`ws://127.0.0.1:${WS_PORT}`), seen: any[] = [];
  sockets.push(ws);
  ws.on("message", (d) => seen.push(JSON.parse(d.toString())));
  await new Promise((ok, bad) => { ws.once("open", ok); ws.once("error", bad); });
  const send = (msg: unknown) => ws.send(JSON.stringify(msg));
  const wait = async (match: (x: any) => boolean) => {
    for (const end = Date.now() + 4000; Date.now() < end;) { const i = seen.findIndex(match); if (i >= 0) return seen.splice(i, 1)[0]; await new Promise((r) => setTimeout(r, 10)); }
    throw new Error(`timed out; saw ${JSON.stringify(seen)}`);
  };
  send({ type: "auth", token: auth(who) });
  await wait((x) => x.type === "auth.ok");
  const post = (channelId: string, more: object) => { const nonce = Math.random().toString(36); send({ type: "message.send", channelId, content: "", nonce, ...more }); return wait((x) => x.nonce === nonce); };
  return { send, wait, post };
}

(RUN ? describe : describe.skip)("emojis and stickers people upload", () => {
  beforeAll(async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const { PGLiteSocketServer } = await import("@electric-sql/pglite-socket");
    dir = mkdtempSync(path.join(tmpdir(), "sparrow-emoji-"));
    pdb = await PGlite.create();
    server = new PGLiteSocketServer({ db: pdb, port: DB_PORT, host: "127.0.0.1", maxConnections: 20 });
    await server.start();
    Object.assign(process.env, {
      DATABASE_URL: `postgres://sparrow@127.0.0.1:${DB_PORT}/postgres?max=1`, GATEWAY_TOKEN_SECRET: SECRET, SESSION_SECRET: "x", SPARROW_SKIP_LISTEN: "1",
      SPARROW_NO_LISTEN: "1", ADMIN_EMAILS: "", GATEWAY_PORT: String(WS_PORT), UPLOAD_DIR: dir
    });
    await import("@sparrow/db/push");
    api = await import("../../api/src/index.js");
    await api.bootstrap();
    m = await import("@sparrow/db");
    id.home = (await m.db.select().from(m.workspaces))[0].id;
    for (const [name, appRole] of [["boss", "keeper"], ["ada", "member"], ["bob", "member"], ["cat", "member"]] as const) {
      const [u] = await m.db.insert(m.users).values({ email: `${name}@t.co`, username: `${name}_1`, displayName: name, passwordHash: "x:y", emailVerified: true, appRole }).returning();
      id[name] = u.id;
      await m.db.insert(m.sessions).values({ id: u.id, userId: u.id, device: "Test", expiresAt: new Date(Date.now() + 1e8) });
      await m.db.insert(m.memberships).values({ workspaceId: id.home, userId: u.id, welcomedAt: new Date() });
    }
    gateway = await import("./index.js");
    id.nest = (await call("POST", "/nests", "ada", { name: "Ada's" }, id.home)).json.nest.id;
    await m.db.insert(m.memberships).values({ workspaceId: id.nest, userId: id.bob, welcomedAt: new Date() });
    id.general = (await call("GET", "/channels", "ada")).json.channels[0].id;
  }, 60_000);
  afterAll(async () => {
    for (const ws of sockets) ws.close();
    gateway?.wss.close();
    await api?.app.close();
    await m?.client.end({ timeout: 1 }).catch(() => {});
    await server?.stop().catch(() => {});
    await pdb?.close().catch(() => {});
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it("lets any member add their own, and only pictures with sensible names", async () => {
    const live = await login("ada");
    expect((await add("bob", "emoji", "party")).status).toBe(200);
    await gateway.onBusEvent({ type: "emojis", nestId: id.nest }); // the test database does not pass notifications on
    await live.wait((x) => x.type === "emojis.changed");
    expect((await list("ada")).items).toMatchObject([{ kind: "emoji", name: "party", addedBy: "bob", mine: false }]);
    expect((await add("cat", "emoji", "sneaky")).status).toBe(403); // not in this nest
    expect((await call("GET", "/emojis", "cat")).status).toBe(403);
    expect((await add("ada", "emoji", "party")).status).toBe(409);
    for (const bad of ["a", "30", "two words", "x".repeat(33)]) expect((await add("ada", "emoji", bad)).status, bad).toBe(400);
    expect((await add("ada", "nonsense", "thing")).status).toBe(400);
    const text = await upload("ada", Buffer.from("just words"));
    expect((await call("POST", "/emojis", "ada", { kind: "emoji", name: "words", attachmentId: text })).json.error).toMatch(/PNG/);
    expect((await call("POST", "/emojis", "ada", { kind: "emoji", name: "stolen", attachmentId: await upload("bob") })).status).toBe(400);
    const big = await upload("ada", Buffer.concat([Buffer.from("GIF89a"), Buffer.alloc(600 * 1024)]));
    expect((await call("POST", "/emojis", "ada", { kind: "emoji", name: "big", attachmentId: big })).json.error).toMatch(/512 KB/);
    await m.db.insert(m.blockedWords).values({ word: "rude" });
    expect((await add("ada", "emoji", "very_rude")).json.error).toMatch(/not allowed/);
  });

  it("gives each person 5 of each for free, over all their nests, and 50 with Songbird", async () => {
    for (const n of ["b2", "b3"]) expect((await add("bob", "emoji", n)).status).toBe(200);
    // One in another nest counts too. Three at once for the last place: only one gets it.
    expect((await add("bob", "emoji", "b4", id.home)).status).toBe(200);
    const files = await Promise.all([1, 2, 3].map(() => upload("bob")));
    const last = await Promise.all(files.map((attachmentId, i) => call("POST", "/emojis", "bob", { kind: "emoji", name: `last${i}`, attachmentId })));
    expect(last.map((r) => r.status).sort()).toEqual([200, 403, 403]);
    expect((await add("bob", "emoji", "b6")).json.error).toMatch(/5 free emojis.*Songbird/);
    const mine = await list("bob");
    expect([mine.limit, mine.items.filter((e: any) => e.mine).length, mine.elsewhere.map((e: any) => e.name)]).toEqual([5, 4, ["b4"]]);
    // Stickers are counted apart, and other people have their own five.
    for (let i = 0; i < 5; i++) expect((await add("bob", "sticker", `s${i}x`)).status).toBe(200);
    expect((await add("bob", "sticker", "s5x")).status).toBe(403);
    expect((await add("ada", "emoji", "adas")).status).toBe(200);
    await m.db.update(m.users).set({ premiumUntil: new Date(Date.now() + 1e8) }).where(eq(m.users.id, id.bob));
    expect((await add("bob", "emoji", "b6")).status).toBe(200);
    expect((await list("bob")).limit).toBe(50);
    // Songbird ending takes nothing away, but adding stops.
    await m.db.update(m.users).set({ premiumUntil: null }).where(eq(m.users.id, id.bob));
    expect((await list("bob")).items.filter((e: any) => e.mine && e.kind === "emoji")).toHaveLength(5);
    expect((await add("bob", "emoji", "b7")).status).toBe(403);
  });

  it("takes messages of 1,000 words, and 3,000 with Songbird", async () => {
    const words = (n: number) => Array(n).fill("bird").join(" "), songbird = (until: Date | null) => m.db.update(m.users).set({ premiumUntil: until }).where(eq(m.users.id, id.bob));
    const bob = await login("bob");
    bob.send({ type: "channel.join", channelId: id.general });
    await bob.wait((x) => x.type === "history");
    expect((await bob.post(id.general, { content: words(1000) })).type).toBe("message.new");
    expect((await bob.post(id.general, { content: words(1001) })).reason).toMatch(/1,000 words.*Songbird/);
    await songbird(new Date(Date.now() + 1e8));
    const long = await bob.post(id.general, { content: words(3000) });
    expect(long.type).toBe("message.new");
    expect((await bob.post(id.general, { content: words(3001) })).reason).toBe("messages can be up to 3,000 words");
    // Once it ends, a long message can still be corrected, but not made longer.
    await songbird(null);
    const edit = (content: string) => bob.send({ type: "message.edit", channelId: id.general, messageId: long.message.id, content });
    edit(words(3001));
    await bob.wait((x) => x.type === "error" && /1,000 words/.test(x.reason));
    edit(words(2999));
    await bob.wait((x) => x.type === "message.edited" && x.messageId === long.message.id);
  });

  it("uses them in reactions and messages, only in their own nest", async () => {
    const bob = await login("bob");
    bob.send({ type: "channel.join", channelId: id.general });
    await bob.wait((x) => x.type === "history");
    const s = (await list("bob")).items.find((e: any) => e.kind === "sticker");
    const { message } = await bob.post(id.general, { stickerId: s.id });
    expect(message).toMatchObject({ content: "", sticker: { id: s.id, name: s.name } });
    expect((await api.app.inject({ method: "GET", url: message.sticker.url })).statusCode).toBe(200);
    expect((await bob.post(id.general, { content: "reply", replyToId: message.id })).message.replyTo.content).toBe(`Sticker: ${s.name}`);
    const react = (emoji: string) => bob.send({ type: "message.react", channelId: id.general, messageId: message.id, emoji });
    react(":party:");
    expect((await bob.wait((x) => x.type === "message.reactions")).reactions).toMatchObject([{ emoji: ":party:", count: 1 }]);
    await m.db.update(m.messages).set({ pinnedAt: new Date() }).where(eq(m.messages.id, message.id));
    expect((await call("GET", `/channels/${id.general}/pins`, "bob")).json.pins[0].content).toBe(`Sticker: ${s.name}`);
    react(":nothing_here:");
    expect((await bob.wait((x) => x.type === "error")).reason).toMatch(/no longer available/);
    const home = (await call("GET", "/channels", "bob", undefined, id.home)).json.channels[0].id;
    expect((await bob.post(home, { stickerId: s.id })).type).toBe("error");
    const emoji = (await list("bob")).items.find((e: any) => e.kind === "emoji");
    expect((await bob.post(id.general, { stickerId: emoji.id })).type).toBe("error"); // an emoji is not a sticker
    // Removing it deletes the file, and leaves its name behind. A reaction can still be taken back.
    expect((await call("DELETE", `/emojis/${s.id}`, "bob")).status).toBe(200);
    const party = (await list("bob")).items.find((e: any) => e.name === "party");
    expect((await call("DELETE", `/emojis/${party.id}`, "bob")).status).toBe(200);
    expect((await api.app.inject({ method: "GET", url: message.sticker.url })).statusCode).toBe(404);
    const history = (await call("GET", `/channels/${id.general}/messages`, "bob")).json.messages;
    expect(history.find((x: any) => x.id === message.id).sticker).toEqual({ id: s.id, name: s.name, url: null });
    react(":party:");
    expect((await bob.wait((x) => x.type === "message.reactions")).reactions).toEqual([]);
  });

  it("lets nest staff and the Aviary remove anyone's, and nobody else", async () => {
    const of = async (name: string) => (await list("ada")).items.find((e: any) => e.name === name).id;
    expect((await call("DELETE", `/emojis/${await of("adas")}`, "bob")).status).toBe(403);
    expect((await call("DELETE", `/emojis/${await of("adas")}`, "cat")).status).toBe(404);
    expect((await call("DELETE", `/aviary/emojis/${await of("b2")}`, "ada")).status).toBe(403);
    expect((await call("DELETE", `/emojis/${await of("b2")}`, "ada")).status).toBe(200);
    expect((await call("GET", "/admin/audit", "ada")).json.entries[0]).toMatchObject({ action: "emoji.remove", target: ":b2:" });
    expect((await call("GET", `/aviary/nests/${id.nest}`, "boss")).json.emojis.length).toBeGreaterThan(0);
    expect((await call("DELETE", `/aviary/emojis/${await of("b3")}`, "boss")).status).toBe(200);
    // Someone who has left can still remove their own.
    const own = await of("b6");
    await m.db.delete(m.memberships).where(eq(m.memberships.userId, id.bob));
    expect((await call("DELETE", `/emojis/${own}`, "bob")).status).toBe(200);
    const kept = (await m.db.select().from(m.nestEmojis)).map((e: any) => e.fileId);
    expect(kept.every((f: string) => existsSync(path.join(dir, f)))).toBe(true);
    expect(readdirSync(dir)).not.toContain(own);
  });
});
