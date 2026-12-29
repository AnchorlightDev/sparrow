import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { WebSocket } from "ws";
import { and, eq } from "drizzle-orm";
import { signToken } from "@sparrow/shared/token";

// Two nests on one Sparrow, and the Aviary above them. Most of these try to use
// power or knowledge from one nest inside another.
const RUN = process.env.RUN_DB_TESTS === "1";
const DB_PORT = 59451;
const WS_PORT = 59452;
const SECRET = "nests-secret";

let pdb: any, server: any, api: any, gateway: any, m: any;
const id: any = {};
const tok = (userId: string) => signToken({ userId, sid: userId, displayName: "x", exp: Date.now() + 3_600_000 }, SECRET);

async function call(method: string, url: string, who: string, body?: unknown, nest?: string) {
  const headers: Record<string, string> = { authorization: `Bearer ${tok(id[who])}` };
  if (nest) headers["x-sparrow-nest"] = nest;
  if (body !== undefined) headers["content-type"] = "application/json";
  const res = await api.app.inject({ method, url, headers, payload: body as any });
  return { status: res.statusCode as number, json: JSON.parse(res.body) };
}
const open: WebSocket[] = [];
async function login(who: string) {
  const ws = new WebSocket(`ws://127.0.0.1:${WS_PORT}`);
  open.push(ws);
  const seen: any[] = [];
  ws.on("message", (d) => seen.push(JSON.parse(d.toString())));
  await new Promise((ok, bad) => { ws.once("open", ok); ws.once("error", bad); });
  const send = (msg: unknown) => ws.send(JSON.stringify(msg));
  const wait = async (match: (msg: any) => boolean, ms = 4000): Promise<any> => {
    for (const end = Date.now() + ms; Date.now() < end;) {
      const i = seen.findIndex(match);
      if (i >= 0) return seen.splice(i, 1)[0];
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error(`timed out; saw ${JSON.stringify(seen.map((s) => s.type))}`);
  };
  send({ type: "auth", token: tok(id[who]) });
  await wait((x) => x.type === "auth.ok");
  return {
    seen, send, wait,
    join: (channelId: string) => { send({ type: "channel.join", channelId }); return wait((x) => (x.type === "history" && x.channelId === channelId) || x.type === "error"); },
    say: (channelId: string, content: string) => { const nonce = Math.random().toString(36); send({ type: "message.send", channelId, content, nonce }); return wait((x) => x.nonce === nonce); }
  };
}

(RUN ? describe : describe.skip)("nests and the Aviary", () => {
  beforeAll(async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const { PGLiteSocketServer } = await import("@electric-sql/pglite-socket");
    pdb = await PGlite.create();
    server = new PGLiteSocketServer({ db: pdb, port: DB_PORT, host: "127.0.0.1", maxConnections: 20 });
    await server.start();
    Object.assign(process.env, {
      DATABASE_URL: `postgres://sparrow@127.0.0.1:${DB_PORT}/postgres?max=1`, GATEWAY_TOKEN_SECRET: SECRET, SESSION_SECRET: "x", SPARROW_SKIP_LISTEN: "1",
      SPARROW_NO_LISTEN: "1", ADMIN_EMAILS: "", GATEWAY_PORT: String(WS_PORT)
    });
    await import("@sparrow/db/push");
    await pdb.exec(`CREATE FUNCTION test_sign_in() RETURNS trigger AS $$ BEGIN INSERT INTO sessions (id, user_id, device, expires_at) VALUES (NEW.id, NEW.id, 'Test', now() + interval '1 day'); RETURN NEW; END $$ LANGUAGE plpgsql;
      CREATE TRIGGER test_sign_in AFTER INSERT ON users FOR EACH ROW EXECUTE FUNCTION test_sign_in()`); // so tok() can name one
    api = await import("../../api/src/index.js");
    await api.bootstrap();
    m = await import("@sparrow/db");
    id.home = (await m.db.select().from(m.workspaces))[0].id;
    // keeper, keeper2 and warden run the app. ada owns the second nest. bob and cat are ordinary members.
    for (const [name, appRole] of [["keeper", "keeper"], ["keeper2", "keeper"], ["warden", "warden"], ["warden2", "warden"], ["ada", "member"], ["bob", "member"], ["cat", "member"], ["dan", "member"]] as const) {
      const [u] = await m.db.insert(m.users).values({ email: `${name}@t.co`, username: name, displayName: name, passwordHash: "x:y", emailVerified: true, appRole }).returning();
      id[name] = u.id;
      await m.db.insert(m.memberships).values({ workspaceId: id.home, userId: u.id, welcomedAt: new Date() });
    }
    gateway = await import("./index.js");
    id.homeGeneral = (await call("GET", "/channels", "ada")).json.channels[0].id;
    await call("PUT", "/aviary/settings", "keeper", { nestCreation: "everyone" });
    id.nest = (await call("POST", "/nests", "ada", { name: "Ada's nest" })).json.nest.id;
    id.general = (await call("GET", "/channels", "ada", undefined, id.nest)).json.channels[0].id;
    id.secret = (await call("POST", "/channels", "ada", { name: "secret", visibility: "staff" }, id.nest)).json.channel.id;
    const code = (await call("POST", "/admin/invites", "ada", {}, id.nest)).json.code;
    expect((await call("POST", `/invites/${code}/join`, "bob", {})).status).toBe(200);
    id.code = code;
  }, 60_000);

  afterAll(async () => {
    for (const ws of open) ws.close();
    gateway?.wss.close();
    await api?.app.close();
    await m?.client.end({ timeout: 1 }).catch(() => {});
    await server?.stop().catch(() => {});
    await pdb?.close().catch(() => {});
  });

  describe("keeping nests apart", () => {
    it("gives a new nest its own channels, roles and owner", async () => {
      expect((await call("GET", "/channels", "ada", undefined, id.nest)).json.channels.map((c: any) => c.name)).toEqual(["general", "secret"]);
      expect((await call("GET", "/roles", "ada", undefined, id.nest)).json.roles).toHaveLength(3);
      expect((await call("GET", "/members", "ada", undefined, id.nest)).json.members.map((x: any) => x.displayName)).toEqual(["ada", "bob"]);
      expect((await call("GET", "/nests", "ada")).json.nests.find((n: any) => n.id === id.nest)).toMatchObject({ name: "Ada's nest", owner: true, home: false });
    });

    it("shows nothing of a nest to people outside it", async () => {
      for (const url of ["/channels", "/members", "/roles", "/rules", "/search?q=hello"]) expect((await call("GET", url, "cat", undefined, id.nest)).status, url).toBe(403);
      expect((await call("GET", `/channels/${id.general}/messages`, "cat")).status).toBe(404);
      const cat = await login("cat");
      expect((await cat.join(id.general)).type).toBe("error");
      expect((await cat.say(id.general, "hi")).type).toBe("error");
    });

    it("does not let the owner of one nest act in another", async () => {
      // ada has every power in her nest and none in the home nest. Naming her own
      // nest in the header must not help her reach things in the other one.
      for (const nest of [undefined, id.nest]) {
        expect((await call("PATCH", `/channels/${id.homeGeneral}`, "ada", { topic: "mine now" }, nest)).status).toBe(403);
        expect((await call("DELETE", `/channels/${id.homeGeneral}`, "ada", undefined, nest)).status).toBe(403);
      }
      expect((await call("POST", `/admin/members/${id.cat}/ban`, "ada", {})).status).toBe(403);
      expect((await call("POST", `/admin/members/${id.cat}/ban`, "ada", {}, id.nest)).status).toBe(404);
      const homeRole = (await call("GET", "/roles", "ada")).json.roles.find((r: any) => r.name === "member");
      expect((await call("PATCH", `/admin/roles/${homeRole.id}`, "ada", { permissions: ["administrator"] }, id.nest)).status).toBe(404);
      const cat = await login("cat"), ada = await login("ada");
      await cat.join(id.homeGeneral); await ada.join(id.homeGeneral);
      const said = (await cat.say(id.homeGeneral, "leave this alone")).message;
      ada.send({ type: "message.delete", channelId: id.homeGeneral, messageId: said.id });
      expect((await ada.wait((x) => x.type === "error")).reason).toMatch(/own messages/);
      ada.send({ type: "message.pin", channelId: id.homeGeneral, messageId: said.id, pinned: true });
      expect((await ada.wait((x) => x.type === "error")).reason).toMatch(/only staff/);
      expect((await ada.say(id.homeGeneral, "@everyone hello")).message.pingsAll).toBe(false);
    });

    it("keeps activity, pings and presence inside the nest", async () => {
      const ada = await login("ada"), bob = await login("bob"), cat = await login("cat");
      await ada.join(id.general);
      cat.seen.length = 0;
      expect((await ada.say(id.general, "@everyone @cat hello")).message.pingsAll).toBe(true);
      expect(await bob.wait((x) => x.type === "channel.activity")).toMatchObject({ nestId: id.nest, mention: true });
      expect(cat.seen.some((x) => x.type === "channel.activity" || x.type === "message.new")).toBe(false);
      expect(await m.db.select().from(m.readStates).where(eq(m.readStates.userId, id.cat))).not.toContainEqual(expect.objectContaining({ channelId: id.general }));
      const mine = (await call("GET", "/nests", "bob")).json.nests.find((n: any) => n.id === id.nest);
      expect(mine).toMatchObject({ unread: true, mentions: 1 });
      // dan shares no nest with bob once he leaves the home nest.
      expect((await call("POST", `/nests/${id.home}/leave`, "dan", {})).status).toBe(200);
      await login("dan");
      bob.seen.length = 0;
      bob.send({ type: "presence.ping" });
      const online = (await bob.wait((x) => x.type === "presence.update")).online.map((p: any) => p.userId);
      expect(online).toContain(id.ada);
      expect(online).not.toContain(id.dan);
      expect((await call("GET", `/users/${id.dan}`, "bob")).status).toBe(404);
      expect((await call("GET", `/users/${id.ada}`, "bob")).status).toBe(200);
    });

    it("keeps rules, word filters, search, reports and logs per nest", async () => {
      await call("PUT", "/rules", "ada", { rules: "Be kind" }, id.nest);
      await call("POST", "/admin/words", "ada", { word: "badger" }, id.nest);
      await gateway.onBusEvent({ type: "settings" });
      const bob = await login("bob");
      await bob.join(id.homeGeneral);
      expect((await bob.say(id.homeGeneral, "a badger in the home nest")).type).toBe("message.new");
      expect((await bob.say(id.general, "hi")).reason).toMatch(/rules/);
      expect((await call("GET", "/me", "bob", undefined, id.nest)).json.rulesRequired).toBe(true);
      expect((await call("GET", "/me", "bob")).json.rulesRequired).toBe(false);
      await call("POST", "/me/accept-rules", "bob", {}, id.nest);
      expect((await bob.say(id.general, "a badger")).reason).toMatch(/not allowed/);
      expect((await call("GET", "/search?q=badger", "bob", undefined, id.nest)).json.results).toEqual([]);
      expect((await call("GET", "/search?q=badger", "bob")).json.results).toHaveLength(1);
      expect((await call("GET", "/admin/audit", "ada", undefined, id.nest)).json.entries.map((e: any) => e.action)).toEqual(expect.arrayContaining(["nest.create", "filter.add"]));
      expect((await call("GET", "/admin/audit", "ada")).status).toBe(403);
    });

    it("checks links, shouting and spam in the nests that ask for it, and mutes people who keep going", async () => {
      const set = async (rules: unknown, who = "ada") => { const r = await call("PUT", "/admin/automod", who, rules, id.nest); await gateway.onBusEvent({ type: "settings" }); return r; };
      expect((await call("GET", "/admin/automod", "ada", undefined, id.nest)).json.automod).toMatchObject({ words: true, starterWords: true, links: true, linkMode: "listed", caps: false, spam: false, muteMinutes: 0 });
      expect((await set({ links: true }, "bob")).status).toBe(403);
      const bob = await login("bob"), ada = await login("ada");
      await bob.join(id.general);
      const fine = await bob.say(id.general, "look at https://example.com");
      expect(fine.type).toBe("message.new");

      // On from the start: the starter words, and sites that track people.
      expect((await bob.say(id.general, "just kys")).reason).toMatch(/word that is not allowed/);
      expect((await bob.say(id.general, "what a l0ad of sh1t")).reason).toMatch(/word that is not allowed/);
      await set({ linkMode: "listed", swearing: false });
      expect((await bob.say(id.general, "what a l0ad of sh1t")).type).toBe("message.new");
      await set({});
      expect((await call("POST", "/events", "ada", { title: "kys night", startsAt: new Date(Date.now() + 86_400_000).toISOString() }, id.nest)).json.error).toMatch(/word or link that is not allowed/);
      expect((await bob.say(id.general, "https://grabify.link/abc")).reason).toMatch(/that site/);
      await set({ linkMode: "listed", words: false, blockedSites: ["https://www.bad.example/x"] });
      expect((await bob.say(id.general, "just kys")).type).toBe("message.new");
      expect((await bob.say(id.general, "a badger")).type).toBe("message.new"); // the nest's own word, too
      expect((await bob.say(id.general, "see bad.example/page")).reason).toMatch(/that site/);
      await set({ linkMode: "listed", links: false });
      expect((await bob.say(id.general, "https://grabify.link/def")).type).toBe("message.new");
      await set({ linkMode: "all", allowedSites: ["good.example"] });
      expect((await bob.say(id.general, "https://good.example/a")).type).toBe("message.new");
      expect((await bob.say(id.general, "https://example.com/a")).reason).toMatch(/only links to some sites/);

      await set({ links: true, caps: true, spam: true, muteMinutes: 0 });
      expect((await bob.say(id.general, "look at https://example.com/2")).reason).toMatch(/links/);
      expect((await bob.say(id.general, "WHY WOULD YOU DO THAT")).reason).toMatch(/capitals/);
      bob.send({ type: "message.edit", channelId: id.general, messageId: fine.message.id, content: "now www.example.com" });
      expect((await bob.wait((x) => x.type === "error")).reason).toMatch(/links/); // not through an edit either
      for (let i = 0; i < 3; i++) expect((await bob.say(id.general, "same again")).type).toBe("message.new");
      expect((await bob.say(id.general, "same again")).reason).toMatch(/spam/);
      expect((await ada.say(id.general, "https://example.com is fine from staff")).type).toBe("message.new");
      expect((await bob.say(id.homeGeneral, "https://example.com in another nest")).type).toBe("message.new");

      await set({ links: true, muteMinutes: 10 });
      const reasons = [];
      for (let i = 0; i < 4; i++) reasons.push((await bob.say(id.general, `www.example.com/${i}`)).reason);
      expect(reasons[1]).not.toMatch(/muted/);
      expect(reasons[2]).toMatch(/muted for 10 minutes/);
      expect(reasons[3]).toMatch(/currently muted/);
      expect((await bob.say(id.homeGeneral, "only muted in that nest")).type).toBe("message.new");
      const log = (await call("GET", "/admin/audit", "ada", undefined, id.nest)).json.entries;
      expect(log.find((e: any) => e.action === "automod.mute")).toMatchObject({ actorName: "Automatic moderation", target: "@bob" });
      expect((await call("POST", `/admin/members/${id.bob}/unmute`, "ada", {}, id.nest)).status).toBe(200);
      await set({});
      expect((await bob.say(id.general, "https://example.com again")).type).toBe("message.new");
    });

    it("keeps an ordered list of categories, even empty ones", async () => {
      const nest = (await call("POST", "/nests", "keeper", { name: "Sorted" })).json.nest.id;
      const code = (await call("POST", "/admin/invites", "keeper", {}, nest)).json.code;
      expect((await call("POST", `/invites/${code}/join`, "bob", {})).status).toBe(200);
      const run = (method: string, body?: unknown, who = "keeper", url = "/categories") => call(method, url, who, body, nest);
      const list = async (who = "keeper") => (await call("GET", "/channels", who, undefined, nest)).json;
      const drop = (name: string, who = "keeper") => run("DELETE", undefined, who, `/categories?name=${encodeURIComponent(name)}`);

      for (const name of ["Youth", "Worship / Music"]) expect((await run("POST", { name })).status).toBe(200);
      for (const [name, code] of [["youth", 409], ["  ", 400]] as const) expect((await run("POST", { name })).status).toBe(code);
      expect((await list()).categories).toEqual(["Youth", "Worship / Music"]);
      expect((await list("bob")).categories).toEqual([]); // empty ones only show to people who can fill them
      for (const res of [await run("POST", { name: "Mine" }, "bob"), await run("PATCH", { name: "Youth", to: "Mine" }, "bob"), await drop("Youth", "bob")]) expect(res.status).toBe(403);

      // Filing a channel reuses a category whatever its capitals, or adds a new one at the end.
      const make = (body: unknown) => run("POST", body, "keeper", "/channels");
      expect((await make({ name: "Games Night", category: "YOUTH" })).json.channel).toMatchObject({ name: "games-night", category: "Youth" });
      const staff = (await make({ name: "leaders", category: "Private", visibility: "staff" })).json.channel;
      expect((await list()).categories).toEqual(["Youth", "Worship / Music", "Private"]);
      expect((await list("bob")).categories).toEqual(["Youth"]); // the name of a hidden category stays hidden
      expect((await make({ name: "games-night", category: "Leftover" })).status).toBe(409);
      expect((await list()).categories).not.toContain("Leftover");

      expect((await run("PATCH", { name: "Private", before: "Youth" })).status).toBe(200);
      expect((await run("PATCH", { name: "Youth", before: null })).status).toBe(200);
      expect((await list()).categories).toEqual(["Private", "Worship / Music", "Youth"]);
      expect((await run("PATCH", { name: "Youth", before: "Nope" })).status).toBe(404);
      expect((await run("PATCH", { name: "Youth", to: "private" })).status).toBe(409);
      expect((await run("PATCH", { name: "Youth", to: "YOUTH" })).json.name).toBe("YOUTH");
      expect((await list("bob")).channels.find((c: any) => c.name === "games-night").category).toBe("YOUTH");

      expect((await drop("Private")).status).toBe(200);
      expect((await drop("Private")).status).toBe(404);
      expect((await list()).channels.find((c: any) => c.id === staff.id).category).toBe(null);

      const general = (await list()).channels.find((c: any) => c.name === "general");
      expect((await call("PATCH", `/channels/${general.id}`, "keeper", { category: "YOUTH" })).json.channel.category).toBe("YOUTH");
      expect((await call("PATCH", `/channels/${general.id}`, "keeper", { category: null })).json.channel.category).toBe(null);

      // A channel can start out limited to some roles.
      expect((await make({ name: "quiet", visibility: "roles", viewRoles: [] })).status).toBe(400);
      expect((await make({ name: "quiet", visibility: "roles", viewRoles: ["moderator"] })).json.channel.visibility).toBe("roles");
      expect((await list("bob")).channels.map((c: any) => c.name)).not.toContain("quiet");
      expect((await call("DELETE", `/aviary/nests/${nest}`, "keeper", { confirm: "Sorted" })).status).toBe(200); // later tests count nests
    });

    it("limits a channel to chosen roles, on every route", async () => {
      const role = async (label: string, permissions: string[]) => (await call("POST", "/admin/roles", "ada", { label, permissions, rank: 5 }, id.nest)).json.role;
      const builder = await role("Builder", ["manage_channels"]);
      const ch = (await call("POST", "/channels", "ada", { name: "plans" }, id.nest)).json.channel.id;
      const patch = (body: unknown, who = "ada") => call("PATCH", `/channels/${ch}`, who, body);
      const sync = () => gateway.onBusEvent({ type: "channels", nestId: id.nest });
      const give = async (name: string) => { await call("POST", `/admin/members/${id.bob}/role`, "ada", { role: name }, id.nest); await gateway.onBusEvent({ type: "user", userId: id.bob }); };
      const bob = await login("bob"), ada = await login("ada");
      await bob.join(ch); await ada.join(ch);
      const said = (await ada.say(ch, "secret plans @bob")).message;
      const thread = (await call("POST", `/channels/${ch}/threads`, "ada", { messageId: said.id, name: "inner" })).json.channel.id;

      for (const viewRoles of [[], ["nobody"], undefined, "builder"]) expect((await patch({ visibility: "roles", viewRoles })).status).toBe(400);
      expect((await call("PATCH", `/channels/${id.general}`, "ada", { visibility: "roles", viewRoles: ["builder"] })).status).toBe(400);
      expect((await patch({ visibility: "roles", viewRoles: ["builder", "constructor"] })).json.channel).toMatchObject({ viewRoles: ["builder"], canPost: true });
      await sync();
      const hidden = async () => {
        for (const c of [ch, thread]) {
          expect((await call("GET", `/channels/${c}/messages`, "bob")).status).toBe(404);
          expect((await call("GET", `/channels/${c}/pins`, "bob")).status).toBe(404);
          expect((await bob.join(c)).type).toBe("error");
          expect((await bob.say(c, "let me in")).reason).toMatch(/not available/);
        }
        expect((await call("GET", "/channels", "bob", undefined, id.nest)).json.channels.map((c: any) => c.id)).not.toEqual(expect.arrayContaining([ch]));
        expect((await call("GET", "/search?q=secret", "bob", undefined, id.nest)).json.results).toEqual([]);
        expect((await call("POST", "/reports", "bob", { messageId: said.id, reason: "probing" })).status).toBe(404);
        expect((await call("GET", "/nests", "bob")).json.nests.find((n: any) => n.id === id.nest).mentions).toBe(0);
      };
      await hidden();
      bob.seen.length = 0;
      await ada.say(ch, "more secret plans @bob");
      await ada.say(id.general, "all clear");
      await bob.wait((x) => x.type === "channel.activity" && x.channelId === id.general);
      expect(JSON.stringify(bob.seen)).not.toContain("more secret");

      await give("builder");
      expect((await bob.join(ch)).messages.map((x: any) => x.content)).toContain("more secret plans @bob");
      expect((await bob.join(thread)).type).toBe("history");
      expect((await call("GET", "/search?q=secret", "bob", undefined, id.nest)).json.results).toHaveLength(2);
      expect((await patch({ visibility: "roles", viewRoles: ["member"] }, "bob")).status).toBe(403); // would lock himself out
      expect((await patch({ visibility: "staff" }, "bob")).status).toBe(403);

      // Seeing without posting.
      expect((await patch({ visibility: "public", postRoles: [] })).status).toBe(400);
      expect((await patch({ visibility: "public", postRoles: ["builder"] })).status).toBe(200);
      await sync();
      expect((await bob.say(thread, "allowed")).type).toBe("message.new");
      await give("member");
      for (const c of [ch, thread]) expect((await bob.say(c, "not allowed")).reason).toMatch(/only some roles/);
      expect((await call("POST", `/channels/${ch}/threads`, "bob", { messageId: said.id })).status).toBe(403);
      const seen = (await call("GET", "/channels", "bob", undefined, id.nest)).json.channels.find((c: any) => c.id === ch);
      expect(seen.canPost).toBe(false);
      expect(seen).not.toHaveProperty("postRoles"); // members are not told which roles
      // Chosen roles also open up an announcement channel.
      await patch({ kind: "announcement", postRoles: ["member"] });
      expect((await bob.say(ch, "my news")).type).toBe("message.new");
      await patch({ postRoles: null });
      expect((await bob.say(ch, "my news")).reason).toMatch(/announcement/);

      // A new role with an old name gets nothing from the old one.
      await patch({ visibility: "roles", viewRoles: ["builder"] });
      expect((await call("DELETE", `/admin/roles/${builder.id}`, "ada", undefined, id.nest)).status).toBe(200);
      const again = await role("Builder", []);
      await give("builder");
      await hidden();
      expect((await call("GET", `/channels/${ch}/messages`, "ada")).status).toBe(200); // the owner always can
      await give("member");
      await call("DELETE", `/admin/roles/${again.id}`, "ada", undefined, id.nest);
      expect((await call("DELETE", `/channels/${ch}`, "ada")).status).toBe(200);
      await sync();
    });

    it("bans from one nest only, and a new invite does not undo it", async () => {
      expect((await call("POST", `/admin/members/${id.ada}/ban`, "bob", {}, id.nest)).status).toBe(403);
      const bob = await login("bob"); await bob.join(id.general);
      expect((await call("POST", `/admin/members/${id.bob}/ban`, "ada", {}, id.nest)).status).toBe(200);
      await gateway.onBusEvent({ type: "user", userId: id.bob });
      expect((await bob.say(id.general, "still here?")).type).toBe("error");
      await bob.join(id.homeGeneral);
      expect((await bob.say(id.homeGeneral, "fine over here")).type).toBe("message.new");
      expect((await call("POST", `/invites/${id.code}/join`, "bob", {})).status).toBe(403);
      expect((await call("POST", `/nests/${id.nest}/leave`, "bob", {})).status).toBe(404); // leaving would clear the ban
      expect((await call("POST", `/admin/members/${id.bob}/unban`, "ada", {}, id.nest)).status).toBe(200);
    });
  });

  describe("a nest's banner and personal invites", () => {
    it("lets an owner with Songbird add them, and hides them when it ends", async () => {
      const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]);
      const up = async (name: string) => (await m.db.insert(m.attachments).values({ uploaderId: id[name], filename: "b.png", mime: "image/png", size: png.length }).returning())[0].id;
      const banner = (who: string, attachmentId: unknown) => call("PUT", `/nests/${id.nest}/banner`, who, { attachmentId }, id.nest);
      const message = (who: string, inviteMessage: string) => call("PATCH", `/nests/${id.nest}`, who, { inviteMessage }, id.nest);
      const mine = async (who = "ada") => (await call("GET", "/nests", who)).json.nests.find((n: any) => n.id === id.nest);
      const songbird = (until: Date | null) => m.db.update(m.users).set({ premiumUntil: until }).where(eq(m.users.id, id.ada));
      const soon = new Date(Date.now() + 86_400_000);
      const code = (await call("POST", "/admin/invites", "ada", {}, id.nest)).json.code;
      const invite = async () => (await call("GET", `/invites/${code}`, "cat")).json.nest;
      const card = async () => (await api.app.inject({ method: "GET", url: `/invites/${code}/preview` })).body;

      const file = await up("ada");
      expect((await banner("ada", file)).status).toBe(403); // needs Songbird
      expect((await message("ada", "Come on in")).status).toBe(403);
      expect(await card()).toContain("sparrow-social-card.png");
      await songbird(soon);
      expect((await banner("ada", await up("cat"))).status).toBe(400); // somebody else's file
      const url = (await banner("ada", file)).json.bannerUrl;
      expect(url).toMatch(/^\/files\//);
      expect((await message("ada", '  Come "on" in  ')).status).toBe(200);
      expect(await mine()).toMatchObject({ bannerUrl: url, saved: { bannerUrl: url, inviteMessage: 'Come "on" in' } });
      expect(await invite()).toMatchObject({ bannerUrl: url, inviteMessage: 'Come "on" in' });
      const shared = await card();
      expect(shared).toContain('og:description" content="Come &#34;on&#34; in"');
      expect(shared).toContain(url.replace("&", "&#38;"));

      // An admin of the nest is not its owner, even with Songbird of their own.
      await m.db.insert(m.memberships).values({ workspaceId: id.nest, userId: id.warden, role: "admin" });
      await m.db.update(m.users).set({ premiumUntil: soon }).where(eq(m.users.id, id.warden));
      expect((await banner("warden", await up("warden"))).status).toBe(403);
      expect((await message("warden", "Mine now")).status).toBe(403);
      expect(await mine("warden")).toMatchObject({ bannerUrl: url });
      expect((await mine("warden")).saved).toBeUndefined();
      await m.db.update(m.users).set({ premiumUntil: null }).where(eq(m.users.id, id.warden));
      await m.db.delete(m.memberships).where(and(eq(m.memberships.workspaceId, id.nest), eq(m.memberships.userId, id.warden)));

      // Songbird ends: hidden from everyone, kept for the owner, back on renewal.
      await songbird(null);
      expect(await mine()).toMatchObject({ bannerUrl: null, saved: { bannerUrl: url, inviteMessage: 'Come "on" in' } });
      expect(await invite()).toMatchObject({ bannerUrl: null, inviteMessage: null });
      expect(await card()).not.toContain("Come");
      await songbird(soon);
      expect((await mine()).bannerUrl).toBe(url);
      // Without it, both can still be taken off, and the old file goes.
      await songbird(null);
      expect((await banner("ada", null)).status).toBe(200);
      expect((await message("ada", "")).status).toBe(200);
      expect((await mine()).saved).toEqual({ bannerUrl: null, inviteMessage: null });
      expect(await m.db.select().from(m.attachments).where(eq(m.attachments.id, file))).toEqual([]);
    });
  });

  describe("invites and ownership", () => {
    it("honours limits, cancelling and expiry", async () => {
      const one = (await call("POST", "/admin/invites", "ada", { maxUses: 1 }, id.nest)).json.code;
      expect((await call("GET", `/invites/${one}`, "cat")).json.nest).toMatchObject({ name: "Ada's nest", joined: false });
      // Chat apps read a card for the link without signing in. A nest's own words cannot become markup.
      const card = async (code: string) => (await api.app.inject({ method: "GET", url: `/invites/${encodeURIComponent(code)}/preview` })).body;
      expect(await card(one)).toContain('<meta property="og:title" content="Join Ada&#39;s nest on Sparrow">');
      await m.db.update(m.workspaces).set({ description: '"><script>alert(1)</script>' }).where(eq(m.workspaces.id, id.nest));
      expect(await card(one)).toContain('content="&#34;&#62;&#60;script&#62;');
      for (const bad of ["nope", '"><script>']) { const page = await card(bad); expect(page).toContain("expired or was cancelled"); expect(page).not.toContain("<script"); }
      await m.db.update(m.workspaces).set({ description: null }).where(eq(m.workspaces.id, id.nest));
      expect((await call("POST", `/invites/${one}/join`, "cat", {})).status).toBe(200);
      expect((await call("POST", `/invites/${one}/join`, "warden", {})).status).toBe(404);
      const two = (await call("POST", "/admin/invites", "ada", {}, id.nest)).json.code;
      await m.db.update(m.invites).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(m.invites.code, two));
      expect((await call("POST", `/invites/${two}/join`, "warden", {})).status).toBe(404);
      await call("DELETE", `/admin/invites/${id.code}`, "ada", undefined, id.nest);
      expect((await call("GET", `/invites/${id.code}`, "warden")).status).toBe(404);
      expect((await call("POST", "/admin/invites", "cat", {}, id.nest)).status).toBe(403);
    });
    it("makes people wait for approval in nests that ask for it", async () => {
      const nest = (await call("POST", "/nests", "keeper", { name: "Careful" })).json.nest.id;
      const code = (await call("POST", "/admin/invites", "keeper", { maxUses: 3 }, nest)).json.code;
      const uses = async () => (await m.db.select().from(m.invites).where(eq(m.invites.code, code)))[0].uses;
      const join = (who: string, body: object = {}) => call("POST", `/invites/${code}/join`, who, body);
      const waiting = async (who = "keeper") => (await call("GET", "/admin/requests", who, undefined, nest)).json.requests;
      expect((await call("PATCH", `/nests/${id.home}`, "keeper", { approval: true })).status).not.toBe(200);
      expect((await call("PATCH", `/nests/${nest}`, "keeper", { approval: "yes" })).status).toBe(400);
      expect((await join("bob")).json).toEqual({ nest: { id: nest, name: "Careful" } }); // off until someone turns it on
      expect((await call("PATCH", `/nests/${nest}`, "bob", { approval: true })).status).toBe(403);
      expect((await call("PATCH", `/nests/${nest}`, "keeper", { approval: true })).status).toBe(200);
      expect((await call("GET", "/nests", "keeper")).json.nests.find((n: any) => n.id === nest).approval).toBe(true);

      const keeper = await login("keeper"), cat = await login("cat");
      expect((await call("GET", `/invites/${code}`, "cat")).json.nest).toMatchObject({ approval: true, waiting: false, joined: false });
      expect((await join("cat", { note: ` ${"n".repeat(300)}` })).json.waiting).toBe(true);
      await gateway.onBusEvent({ type: "request", nestId: nest, userId: id.cat, approved: false });
      expect(await keeper.wait((x) => x.type === "request.new")).toEqual({ type: "request.new", nestId: nest, nestName: "Careful" });
      expect(cat.seen.some((x) => x.type === "request.new")).toBe(false);
      expect((await join("cat")).json.waiting).toBe(true); // asking twice is one request, and one use of the link
      expect(await uses()).toBe(2);
      expect((await call("GET", `/invites/${code}`, "cat")).json.nest).toMatchObject({ waiting: true, joined: false });
      expect((await call("GET", "/channels", "cat", undefined, nest)).status).toBe(403); // still outside
      expect((await call("GET", "/nests", "cat")).json.nests.some((n: any) => n.id === nest)).toBe(false);
      expect(await waiting()).toEqual([expect.objectContaining({ id: id.cat, displayName: "cat", note: "n".repeat(200) })]);
      expect(JSON.stringify(await waiting())).not.toContain("@t.co");

      // Only people who can manage this nest's invites may answer, and never from another nest.
      for (const who of ["bob", "cat"]) expect((await call("POST", `/admin/requests/${id.cat}/approve`, who, {}, nest)).status).toBe(403);
      expect((await call("GET", "/admin/requests", "bob", undefined, nest)).status).toBe(403);
      expect((await call("POST", `/admin/requests/${id.cat}/approve`, "ada", {}, id.nest)).status).toBe(404);
      for (const who of ["junk", id.dan]) for (const how of ["approve", "decline"]) expect((await call("POST", `/admin/requests/${who}/${how}`, "keeper", {}, nest)).status).toBe(404);

      expect((await call("POST", `/admin/requests/${id.cat}/approve`, "keeper", {}, nest)).status).toBe(200);
      await gateway.onBusEvent({ type: "request", nestId: nest, userId: id.cat, approved: true });
      expect(await cat.wait((x) => x.type === "request.approved")).toEqual({ type: "request.approved", nestId: nest, nestName: "Careful" });
      expect((await call("GET", "/channels", "cat", undefined, nest)).status).toBe(200);
      expect((await call("POST", `/admin/requests/${id.cat}/approve`, "keeper", {}, nest)).status).toBe(404);
      expect(await waiting()).toEqual([]);

      // Taking it back, then asking again and being turned down.
      expect((await join("dan")).json.waiting).toBe(true);
      expect((await call("DELETE", `/nests/${nest}/request`, "dan")).status).toBe(200);
      expect(await waiting()).toEqual([]);
      await m.db.update(m.invites).set({ maxUses: null }).where(eq(m.invites.code, code));
      expect((await join("dan")).json.waiting).toBe(true);
      expect((await call("POST", `/admin/requests/${id.dan}/decline`, "keeper", {}, nest)).status).toBe(200);
      await call("DELETE", `/nests/${nest}/request`, "dan"); // not a way round it
      expect((await join("dan")).status).toBe(403);
      expect((await call("POST", `/admin/requests/${id.dan}/approve`, "keeper", {}, nest)).status).toBe(404);
      await m.db.update(m.joinRequests).set({ declinedAt: new Date(Date.now() - 8 * 86_400_000) }).where(eq(m.joinRequests.userId, id.dan));
      expect((await join("dan")).json.waiting).toBe(true);
      // Once the nest stops asking, a link works as before, even for someone who was waiting.
      await call("PATCH", `/nests/${nest}`, "keeper", { approval: false });
      expect((await join("dan")).json.waiting).toBeUndefined();
      expect((await call("GET", "/channels", "dan", undefined, nest)).status).toBe(200);
      expect(await m.db.select().from(m.joinRequests)).toEqual([]);
      expect((await call("GET", "/admin/audit", "keeper", undefined, nest)).status).toBeLessThan(500);
      await call("DELETE", `/nests/${nest}`, "keeper", { confirm: "Careful" });
    });
    it("keeps a mute for someone who leaves and comes back", async () => {
      const code = (await call("POST", "/admin/invites", "ada", { days: "soon" }, id.nest)).json.code;
      const [made] = await m.db.select().from(m.invites).where(eq(m.invites.code, code));
      expect(made.expiresAt.getTime()).toBeLessThan(Date.now() + 8 * 86_400_000); // a number of days that makes no sense is not "forever"
      const until = async () => (await m.db.select().from(m.memberships).where(and(eq(m.memberships.workspaceId, id.nest), eq(m.memberships.userId, id.dan))))[0]?.mutedUntil;
      const join = async () => expect((await call("POST", `/invites/${code}/join`, "dan", {})).status).toBe(200);
      const mute = () => call("POST", `/admin/members/${id.dan}/mute`, "ada", { minutes: 60 }, id.nest);
      const ways: Array<() => Promise<any>> = [
        () => call("POST", `/nests/${id.nest}/leave`, "dan", {}),
        () => call("POST", `/admin/members/${id.dan}/remove`, "ada", {}, id.nest),
        () => call("POST", `/aviary/nests/${id.nest}/members/${id.dan}/remove`, "warden", {})
      ];
      await join(); expect(await until()).toBeNull();
      for (const out of ways) {
        await mute(); const before = await until(); expect(before).toBeTruthy();
        expect((await out()).status).toBe(200); expect(await until()).toBeUndefined();
        await join(); expect(await until()).toEqual(before);
      }
      // Dan is offline, and everyone else in the nest still hears that he is gone.
      const ada = await login("ada");
      await ways[1]!();
      await gateway.onBusEvent({ type: "user", userId: id.dan, leftNestId: id.nest });
      await ada.wait((x) => x.type === "roster.changed");
      await join();
      // Kicking needs the permission and a higher role, and shuts the nest to them.
      expect((await call("POST", `/admin/members/${id.ada}/remove`, "dan", {}, id.nest)).status).toBe(403);
      expect((await call("GET", "/members", "dan", undefined, id.nest)).status).toBe(200);
      await ways[1]!();
      expect((await call("GET", "/members", "dan", undefined, id.nest)).status).toBeGreaterThanOrEqual(400);
      await join();
      // Lifted properly, it stays lifted.
      await call("POST", `/admin/members/${id.dan}/unmute`, "ada", {}, id.nest);
      await ways[0]!(); await join(); expect(await until()).toBeNull();
      await ways[0]!();
    });
    it("welcomes a newcomer in the nest they joined", async () => {
      const cat = await login("cat");
      const page = await cat.join(id.general);
      // Posted in the background after signing in, so it is either in the history already or arrives live.
      const mine = (x: any) => x.system && x.authorId === id.cat;
      if (!page.messages.some(mine)) await cat.wait((x) => x.type === "message.new" && mine(x.message));
      expect((await cat.join(id.general)).messages.filter(mine)).toHaveLength(1);
    });
    it("protects the owner and the home nest", async () => {
      await call("POST", `/admin/members/${id.cat}/role`, "ada", { role: "admin" }, id.nest);
      expect((await call("POST", `/admin/members/${id.ada}/ban`, "cat", {}, id.nest)).json.error).toMatch(/owner/);
      expect((await call("POST", `/admin/members/${id.ada}/role`, "cat", { role: "member" }, id.nest)).status).toBe(400);
      expect((await call("DELETE", `/nests/${id.nest}`, "cat", { confirm: "Ada's nest" })).status).toBe(403);
      expect((await call("POST", `/nests/${id.nest}/leave`, "ada", {})).status).toBe(400);
      expect((await call("DELETE", `/aviary/nests/${id.home}`, "keeper", { confirm: "Sparrow" })).status).toBe(400);
      expect((await call("POST", `/aviary/nests/${id.home}/close`, "keeper", { reason: "x" })).status).toBe(400);
      await call("POST", `/admin/members/${id.cat}/role`, "ada", { role: "member" }, id.nest);
    });
    it("lets keepers decide who can start nests", async () => {
      await call("PUT", "/aviary/settings", "keeper", { nestCreation: "staff" });
      expect((await call("POST", "/nests", "cat", { name: "Cat's" })).status).toBe(403);
      expect((await call("GET", "/nests", "cat")).json.canCreate).toBe(false);
      expect((await call("PUT", "/aviary/settings", "warden", { nestCreation: "everyone" })).status).toBe(403);
    });
  });

  describe("events", () => {
    const at = (mins: number) => new Date(Date.now() + mins * 60_000).toISOString();
    const make = (who: string, over: object = {}) => call("POST", "/events", who, { title: "Game night", place: "https://example.com", startsAt: at(600), ...over }, id.nest);
    const list = async (who = "ada") => (await call("GET", "/events", who, undefined, id.nest)).json.events;
    const answer = (who: string, event: string, a: unknown, nest = id.nest) => call("PUT", `/events/${event}/reply`, who, { answer: a }, nest);
    it("lets staff plan them and members answer, all inside one nest", async () => {
      expect((await make("bob")).status).toBe(403);
      expect((await make("dan")).status).toBe(403);
      expect((await make("ada", { title: " " })).json.error).toMatch(/name/);
      expect((await make("ada", { startsAt: at(-5) })).json.error).toMatch(/future/);
      await m.db.insert(m.blockedWords).values({ word: "zonk" });
      expect((await make("ada", { description: "bring your zonk" })).json.error).toMatch(/not allowed/);
      await m.db.delete(m.blockedWords).where(eq(m.blockedWords.word, "zonk"));
      const e = (await make("ada")).json.id;
      expect((await call("GET", "/events", "dan", undefined, id.nest)).status).toBe(403);
      expect((await answer("bob", e, "going")).status).toBe(200);
      expect((await answer("bob", e, "perhaps")).status).toBe(400);
      expect((await answer("cat", e, "going", id.home)).status).toBe(404); // not through another nest
      // Running events in one nest gives no power over another's.
      const inHome = and(eq(m.memberships.workspaceId, id.home), eq(m.memberships.userId, id.cat));
      const [{ role }] = await m.db.select().from(m.memberships).where(inHome);
      await m.db.update(m.memberships).set({ role: "admin" }).where(inHome);
      expect((await call("PATCH", `/events/${e}`, "cat", { title: "Mine", startsAt: at(60) }, id.home)).status).toBe(404);
      expect((await call("POST", `/events/${e}/cancel`, "cat", {}, id.home)).status).toBe(404);
      await m.db.update(m.memberships).set({ role }).where(inHome);
      expect((await list("bob"))[0]).toMatchObject({ title: "Game night", going: [id.bob], interested: [], mine: "going", createdBy: "ada" });
      await answer("bob", e, "interested");
      expect((await list())[0]).toMatchObject({ going: [], interested: [id.bob], mine: null });
      await answer("bob", e, null);
      expect((await list())[0].interested).toEqual([]);
      expect((await call("POST", `/events/${e}/cancel`, "bob", {}, id.nest)).status).toBe(403);
      expect((await call("POST", `/events/${e}/cancel`, "ada", {}, id.nest)).status).toBe(200);
      expect((await list())[0].cancelled).toBe(true);
      expect((await answer("bob", e, "going")).json.error).toMatch(/cancelled/);
      expect((await call("GET", `/aviary/nests/${id.nest}`, "warden")).json.events).toHaveLength(1);
      expect((await call("DELETE", `/aviary/events/${e}`, "ada")).status).toBe(403);
      expect((await call("DELETE", `/aviary/events/${e}`, "warden")).status).toBe(200);
      expect(await list()).toEqual([]);
    });
    it("reminds the people coming, once, and again if it moves", async () => {
      const { remindEvents } = await import("../../api/src/events.js");
      const later = (await make("ada", { startsAt: at(120) })).json.id, soon = (await make("ada", { title: "Soon", startsAt: at(10) })).json.id;
      await answer("bob", soon, "going"); await answer("ada", soon, "not_going");
      const bob = await login("bob"), ada = await login("ada");
      expect(await remindEvents()).toEqual([soon]);
      expect(await remindEvents()).toEqual([]);
      await gateway.onBusEvent({ type: "event.soon", eventId: soon });
      expect(await bob.wait((x) => x.type === "event.soon")).toMatchObject({ title: "Soon", nestId: id.nest, eventId: soon });
      expect(ada.seen.some((x: any) => x.type === "event.soon")).toBe(false);
      const row = (await list()).find((x: any) => x.id === soon);
      const change = (over: object) => call("PATCH", `/events/${soon}`, "ada", { title: "Soon", startsAt: row.startsAt, endsAt: null, ...over }, id.nest);
      expect((await change({ title: "Very soon" })).status).toBe(200);
      expect(await remindEvents()).toEqual([]); // only its name changed
      expect((await change({ startsAt: at(12) })).status).toBe(200);
      expect(await remindEvents()).toEqual([soon]);
      // One that has started can still be reworded, and one that is over drops off.
      const began = new Date(Date.now() - 60_000);
      await m.db.update(m.events).set({ startsAt: began }).where(eq(m.events.id, soon));
      expect((await change({ title: "On now", startsAt: began.toISOString() })).status).toBe(200);
      expect((await change({ startsAt: at(-30) })).json.error).toMatch(/future/);
      await m.db.update(m.events).set({ startsAt: new Date(Date.now() - 4 * 3_600_000) }).where(eq(m.events.id, soon));
      expect((await list()).map((x: any) => x.id)).toEqual([later]);
      expect((await answer("bob", soon, "going")).json.error).toMatch(/over/);
    });
    it("repeats, one date at a time", async () => {
      const { repeatEvents } = await import("../../api/src/events.js");
      const week = { title: "Sunday service", startsAt: at(600), endsAt: at(660), repeats: "weekly", timezone: "Australia/Sydney" };
      const mine = async () => (await list()).filter((x: any) => x.title === "Sunday service");
      expect((await make("ada", { ...week, repeats: "hourly" })).json.error).toMatch(/how often/);
      expect((await make("ada", { ...week, timezone: "Mars/Base" })).json.error).toMatch(/time zone/);
      expect((await make("ada", { ...week, endsAt: at(600 + 8 * 1440) })).json.error).toMatch(/before the next one/);
      const first = (await make("ada", week)).json.id;
      await answer("bob", first, "going");
      expect(await repeatEvents()).toBe(0); // not until it is over
      expect(await mine()).toMatchObject([{ repeats: "weekly", timezone: "Australia/Sydney" }]);

      // Two copies of the API at once still add only one, a week on, with nobody's answer yet.
      const began = new Date(Date.now() - 2 * 3_600_000);
      await m.db.update(m.events).set({ startsAt: began, endsAt: new Date(began.getTime() + 3_600_000), remindedAt: began }).where(eq(m.events.id, first));
      expect((await Promise.all([repeatEvents(), repeatEvents()])).reduce((a, b) => a + b)).toBe(1);
      const [second, ...more] = await mine();
      expect(more).toEqual([]);
      expect(second).toMatchObject({ repeats: "weekly", place: "https://example.com", going: [], createdBy: "ada" });
      expect(Math.abs(Date.parse(second.startsAt) - began.getTime() - 7 * 86_400_000)).toBeLessThanOrEqual(3_600_000); // an hour either way if the clocks change
      expect(Date.parse(second.endsAt) - Date.parse(second.startsAt)).toBe(3_600_000);
      // A window left open on the old one cannot start a second run of them.
      expect((await call("PATCH", `/events/${first}`, "ada", { ...week, startsAt: began.toISOString() }, id.nest)).json.error).toMatch(/over/);

      // An app from before repeating leaves it repeating, and rewording from elsewhere keeps its clock.
      const same = { title: "Sunday service", startsAt: second.startsAt, endsAt: second.endsAt };
      expect((await call("PATCH", `/events/${second.id}`, "ada", same, id.nest)).status).toBe(200);
      expect((await call("PATCH", `/events/${second.id}`, "ada", { ...same, repeats: "weekly", timezone: "Europe/London" }, id.nest)).status).toBe(200);
      expect(await mine()).toMatchObject([{ repeats: "weekly", timezone: "Australia/Sydney" }]);

      // Cancelling one leaves the news up and adds the next. Cancelling all stops it.
      expect((await call("POST", `/events/${second.id}/cancel`, "ada", { all: false }, id.nest)).status).toBe(200);
      const [off, third] = await mine();
      expect(off).toMatchObject({ id: second.id, cancelled: true, repeats: null });
      expect(third).toMatchObject({ cancelled: false, repeats: "weekly" });
      expect((await call("POST", `/events/${third.id}/cancel`, "bob", { all: true }, id.nest)).status).toBe(403);
      expect((await call("POST", `/events/${third.id}/cancel`, "ada", { all: true }, id.nest)).status).toBe(200);
      expect(await repeatEvents()).toBe(0);
      expect((await mine()).map((x: any) => x.cancelled)).toEqual([true, true]);
    });
  });

  describe("polls", () => {
    const poll = { options: ["Tea", "Coffee", "Water"], multiple: false, hours: 24 };
    const ask = (who: any, over: object = {}, content = "What to drink?") => { const nonce = Math.random().toString(36); who.send({ type: "message.send", channelId: id.general, content, nonce, poll: { ...poll, ...over } }); return who.wait((x: any) => x.nonce === nonce); };
    const votes = (p: any) => p.options.map((o: any) => o.userIds.length);
    it("sends one, counts a vote each, and lets people change their mind", async () => {
      const ada = await login("ada"), bob = await login("bob"), cat = await login("cat");
      await ada.join(id.general); await bob.join(id.general);
      const { message } = await ask(ada);
      expect(message).toMatchObject({ content: "What to drink?", poll: { multiple: false, options: [{ text: "Tea", userIds: [] }, { text: "Coffee" }, { text: "Water" }] } });
      const vote = async (who: any, options: unknown) => { who.send({ type: "poll.vote", channelId: id.general, messageId: message.id, options }); return who.wait((x: any) => x.type === "message.poll" || x.type === "error"); };
      expect(votes((await vote(bob, [1])).poll)).toEqual([0, 1, 0]);
      expect(votes((await vote(bob, [0])).poll)).toEqual([1, 0, 0]);
      expect((await vote(bob, [0, 1])).reason).toMatch(/just one/);
      for (const bad of [[3], [-1], [0.5], ["0"]]) expect((await vote(bob, bad)).reason, String(bad)).toMatch(/not in the poll/);
      expect(votes((await vote(bob, [])).poll)).toEqual([0, 0, 0]);
      // Two clicks at once still leave one answer.
      bob.send({ type: "poll.vote", channelId: id.general, messageId: message.id, options: [1] });
      bob.send({ type: "poll.vote", channelId: id.general, messageId: message.id, options: [2] });
      await bob.wait((x) => x.type === "message.poll"); await bob.wait((x) => x.type === "message.poll");
      const saved = async () => (await call("GET", `/channels/${id.general}/messages`, "ada")).json.messages.find((x: any) => x.id === message.id).poll;
      expect(votes(await saved()).reduce((a: number, b: number) => a + b)).toBe(1);
      // Someone outside the nest cannot vote or end it, and the question cannot be changed.
      cat.send({ type: "poll.vote", channelId: id.general, messageId: message.id, options: [0] });
      cat.send({ type: "poll.end", channelId: id.general, messageId: message.id });
      bob.send({ type: "poll.end", channelId: id.general, messageId: message.id });
      expect((await bob.wait((x) => x.type === "error")).reason).toMatch(/your own polls/);
      ada.send({ type: "message.edit", channelId: id.general, messageId: message.id, content: "Who is best?" });
      expect((await ada.wait((x) => x.type === "error")).reason).toMatch(/cannot be edited/);
      expect(votes(await saved()).reduce((a: number, b: number) => a + b)).toBe(1);
      ada.send({ type: "poll.end", channelId: id.general, messageId: message.id });
      await ada.wait((x) => x.type === "message.poll" && Date.parse(x.poll.closesAt) <= Date.now());
      expect((await bob.wait((x) => x.type === "message.poll")).type).toBe("message.poll");
      expect((await vote(bob, [0])).reason).toMatch(/ended/);
    });
    it("allows several answers when asked to, and checks the answers like any message", async () => {
      const bob = await login("bob");
      await bob.join(id.general);
      const { message } = await ask(bob, { multiple: true }, "Pick some");
      bob.send({ type: "poll.vote", channelId: id.general, messageId: message.id, options: [0, 2, 2] });
      expect(votes((await bob.wait((x) => x.type === "message.poll")).poll)).toEqual([1, 0, 1]);
      expect((await ask(bob, { options: ["Only one"] })).reason).toMatch(/two answers/);
      expect((await ask(bob, {}, "")).reason).toMatch(/write something/);
      await m.db.insert(m.blockedWords).values({ word: "zonk" });
      await gateway.onBusEvent({ type: "settings" });
      expect((await ask(bob, { options: ["Fine", "zonk"] }, "Another one")).reason).toMatch(/not allowed/);
      await m.db.delete(m.blockedWords).where(eq(m.blockedWords.word, "zonk"));
      await gateway.onBusEvent({ type: "settings" });
    });
  });

  describe("the Aviary", () => {
    it("is closed to everyone else, on every route", async () => {
      const printed: string = api.app.printRoutes({ commonPrefix: false });
      expect(printed).toContain("aviary");
      const routes: [string, string][] = [
        ["GET", "/aviary/overview"], ["GET", "/aviary/settings"], ["PUT", "/aviary/settings"], ["GET", "/aviary/nests"], ["GET", `/aviary/nests/${id.nest}`],
        ["POST", `/aviary/nests/${id.nest}/close`], ["POST", `/aviary/nests/${id.nest}/reopen`], ["POST", `/aviary/nests/${id.nest}/owner`], ["DELETE", `/aviary/nests/${id.nest}`],
        ["POST", `/aviary/nests/${id.nest}/members/${id.bob}/ban`], ["GET", `/aviary/channels/${id.general}/messages`], ["DELETE", `/aviary/messages/${id.bob}`],
        ["GET", "/aviary/reports"], ["POST", `/aviary/reports/${id.bob}/resolve`], ["GET", "/aviary/people"], ["GET", `/aviary/people/${id.bob}/nests`],
        ["POST", `/aviary/people/${id.bob}/suspend`], ["POST", `/aviary/people/${id.bob}/restore`], ["POST", `/aviary/people/${id.bob}/mute`], ["POST", `/aviary/people/${id.bob}/clear-pictures`], ["POST", `/aviary/people/${id.bob}/premium`], ["POST", `/aviary/people/${id.bob}/role`],
        ["GET", "/aviary/words"], ["POST", "/aviary/words"], ["DELETE", `/aviary/words/${id.bob}`], ["POST", "/aviary/sites"], ["DELETE", "/aviary/sites/bad.example"], ["PUT", "/aviary/built-in"], ["GET", "/aviary/log"]
      ];
      for (const [method, url] of routes) expect((await call(method, url, "ada", method === "GET" ? undefined : {})).status, `${method} ${url}`).toBe(403);
      for (const [method, url] of [["POST", `/aviary/nests/${id.nest}/owner`], ["DELETE", `/aviary/nests/${id.nest}`], ["POST", `/aviary/people/${id.bob}/role`]] as const) {
        expect((await call(method, url, "warden", {})).status, `warden ${url}`).toBe(403);
      }
    });

    it("gives no extra power inside a nest", async () => {
      expect((await call("GET", "/channels", "keeper", undefined, id.nest)).status).toBe(403);
      expect((await call("GET", "/me", "keeper")).json).toMatchObject({ permissions: [], user: { appRole: "keeper" } });
      expect((await call("POST", `/admin/members/${id.cat}/ban`, "keeper", {})).status).toBe(403);
    });

    it("lists every nest and person, with emails for keepers only", async () => {
      const list = (await call("GET", "/aviary/nests", "warden")).json;
      expect(list.nests.map((n: any) => n.name).sort()).toEqual(["Ada's nest", "Sparrow"]);
      expect(list.nests.find((n: any) => n.id === id.nest)).toMatchObject({ ownerName: "ada", members: 3 });
      expect((await call("GET", "/aviary/nests?q=ada", "warden")).json.nests).toHaveLength(1);
      expect((await call("GET", "/aviary/nests?q=%25", "warden")).json.nests).toHaveLength(0);
      const overview = (await call("GET", "/aviary/overview", "warden")).json;
      expect(overview.totals).toMatchObject({ nests: 2, people: 8 });
      expect(overview.messagesPerDay).toHaveLength(14);
      expect((await call("GET", "/aviary/people?q=bob", "warden")).json.people[0]).toMatchObject({ email: null, nests: 2 });
      expect((await call("GET", "/aviary/people?q=bob@t.co", "keeper")).json.people[0].email).toBe("bob@t.co");
      expect((await call("GET", "/aviary/people?q=bob@t.co", "warden")).json.people).toEqual([]);
      const detail = (await call("GET", `/aviary/nests/${id.nest}`, "warden")).json;
      expect(detail.channels.map((c: any) => c.name)).toEqual(["general", "secret"]);
      expect(detail.members.find((x: any) => x.id === id.ada).roleLabel).toBe("Owner");
    });

    it("reads and removes messages anywhere, and logs both", async () => {
      const ada = await login("ada"), cat = await login("cat");
      await ada.join(id.secret); await ada.say(id.secret, "staff plans");
      await cat.join(id.general);
      await call("POST", "/me/accept-rules", "cat", {}, id.nest);
      const bad = (await cat.say(id.general, "something awful")).message;
      expect((await call("GET", `/aviary/channels/${id.secret}/messages`, "warden")).json.messages.map((x: any) => x.content)).toContain("staff plans");
      expect((await call("DELETE", `/aviary/messages/${bad.id}`, "warden")).status).toBe(200);
      await gateway.onBusEvent({ type: "message.removed", channelId: id.general, messageId: bad.id });
      await cat.wait((x) => x.type === "message.deleted" && x.messageId === bad.id);
      const log = (await call("GET", "/aviary/log", "warden")).json.entries;
      expect(log[0]).toMatchObject({ action: "message.delete", target: "@cat", nestName: "Ada's nest", actorName: "warden" });
      expect(log[1]).toMatchObject({ action: "channel.read", target: "#secret" });
      const kept = (await call("GET", `/aviary/channels/${id.secret}/messages`, "warden")).json.messages.length;
      const shown = (await call("GET", `/aviary/nests/${id.nest}`, "warden")).json.channels.find((c: any) => c.id === id.secret);
      expect(kept).toBeGreaterThan(0);
      expect(shown.messages).toBe(kept);
      // The nest's own staff see the removal, but not who did it or what was read.
      const own = (await call("GET", "/admin/audit", "ada", undefined, id.nest)).json.entries;
      expect(own.find((e: any) => e.action === "message.delete").actorName).toBe("The Aviary");
      expect(own.some((e: any) => e.action === "channel.read")).toBe(false);
    });

    it("gathers reports from every nest and keeps what was said", async () => {
      const cat = await login("cat"), ada = await login("ada");
      await cat.join(id.general);
      const said = (await cat.say(id.general, "original words")).message;
      expect((await call("POST", "/reports", "warden", { messageId: said.id, reason: "probe" })).status).toBe(404); // not in that nest
      expect((await call("POST", "/reports", "bob", { messageId: said.id, reason: "rude", reportedUserId: id.ada })).status).toBe(200);
      cat.send({ type: "message.edit", channelId: id.general, messageId: said.id, content: "nothing to see" });
      await cat.wait((x) => x.type === "message.edited");
      cat.send({ type: "message.delete", channelId: id.general, messageId: said.id });
      await cat.wait((x) => x.type === "message.deleted");
      const [r] = (await call("GET", "/aviary/reports", "warden")).json.reports;
      // The author comes from the message, not from whoever the reporter named.
      expect(r).toMatchObject({ content: "original words", removed: true, nestName: "Ada's nest", reportedName: "cat", reporterName: "bob" });
      expect((await call("GET", "/aviary/people?q=cat", "warden")).json.people[0].reports).toBe(1);
      expect((await call("GET", "/admin/reports/count", "ada", undefined, id.nest)).json.count).toBe(1);
      expect((await call("POST", `/aviary/reports/${r.id}/resolve`, "warden", {})).status).toBe(200);
      expect((await call("POST", `/aviary/reports/${r.id}/resolve`, "warden", {})).status).toBe(404);
      expect((await call("GET", "/aviary/reports?status=resolved", "warden")).json.reports[0].handledBy).toBe("warden");
      void ada;
    });

    it("closes a nest for everyone in it, then reopens it", async () => {
      const ada = await login("ada"); await ada.join(id.general);
      expect((await call("POST", `/aviary/nests/${id.nest}/close`, "warden", {})).status).toBe(400); // needs a reason
      await call("POST", `/aviary/nests/${id.nest}/close`, "warden", { reason: "Under review" });
      await gateway.onBusEvent({ type: "nest", nestId: id.nest });
      await ada.wait((x) => x.type === "nests.changed");
      expect((await ada.say(id.general, "hello?")).type).toBe("error");
      expect((await call("GET", "/channels", "ada", undefined, id.nest)).status).toBe(403);
      expect((await call("GET", "/nests", "ada")).json.nests.find((n: any) => n.id === id.nest)).toMatchObject({ closed: true, closedReason: "Under review", unread: false });
      expect((await call("DELETE", `/nests/${id.nest}`, "ada", { confirm: "Ada's nest" })).status).toBe(404); // cannot destroy it while it is looked into
      await call("POST", `/aviary/nests/${id.nest}/reopen`, "warden", {});
      await gateway.onBusEvent({ type: "nest", nestId: id.nest });
      expect((await ada.say(id.general, "back")).type).toBe("message.new");
    });

    it("suspends and mutes people everywhere", async () => {
      const cat = await login("cat");
      await call("POST", `/aviary/people/${id.cat}/mute`, "warden", { minutes: 5 });
      for (const ch of [id.general, id.homeGeneral]) expect((await cat.say(ch, "hi")).reason).toMatch(/muted/);
      await call("POST", `/aviary/people/${id.cat}/mute`, "warden", { minutes: 0 });
      await call("POST", `/aviary/people/${id.cat}/suspend`, "warden", { reason: "spam" });
      await gateway.onBusEvent({ type: "user", userId: id.cat });
      await cat.wait((x) => x.type === "auth.error");
      expect((await call("GET", "/me", "cat")).status).toBe(403);
      await call("POST", `/aviary/people/${id.cat}/restore`, "warden", {});
      expect((await call("GET", "/me", "cat")).status).toBe(200);
    });

    it("warns someone, in one nest or everywhere, until they say they read it", async () => {
      const pending = async (who: string) => (await call("GET", "/me/warnings", who)).json.warnings;
      const warn = (who: string, target: string, body: unknown = { reason: "be kind" }) => call("POST", `/admin/members/${id[target]}/warnings`, who, body, id.nest);
      expect((await call("POST", `/admin/members/${id.keeper}/warnings`, "bob", { reason: "no" }, id.home)).status).toBe(403);
      expect((await warn("bob", "ada")).status).toBe(403); // an ordinary member
      expect((await warn("ada", "dan")).status).toBe(404); // not in this nest
      expect((await warn("ada", "bob", { reason: "  " })).status).toBe(400);
      expect((await call("POST", `/aviary/people/${id.bob}/warnings`, "ada", { reason: "no" })).status).toBe(403);
      expect((await call("POST", `/aviary/people/${id.keeper}/warnings`, "warden", { reason: "no" })).status).toBe(403);

      const bob = await login("bob");
      expect((await warn("ada", "bob")).status).toBe(200);
      await gateway.onBusEvent({ type: "user", userId: id.bob });
      await bob.wait((x) => x.type === "me.changed");
      expect((await call("POST", `/aviary/people/${id.bob}/warnings`, "warden", { reason: "everywhere" })).status).toBe(200);
      const [first, second] = await pending("bob");
      expect(first).toMatchObject({ reason: "be kind", aviary: false, nestName: "Ada's nest" });
      expect(second).toMatchObject({ reason: "everywhere", aviary: true, nestName: null });
      expect(JSON.stringify([first, second])).not.toMatch(/issuedBy|warden|"ada"/); // never who sent it

      await call("POST", `/me/warnings/${first.id}/acknowledge`, "cat"); // someone else's
      expect(await pending("bob")).toHaveLength(2);
      await call("POST", `/me/warnings/${first.id}/acknowledge`, "bob");
      expect((await pending("bob")).map((w: any) => w.id)).toEqual([second.id]);

      // A nest sees only its own warnings, the Aviary sees them all.
      const inNest = (await call("GET", `/admin/members/${id.bob}/warnings`, "ada", undefined, id.nest)).json.warnings;
      expect(inNest).toHaveLength(1);
      expect(inNest[0]).toMatchObject({ issuedBy: "ada", acknowledgedAt: expect.any(String) });
      expect((await call("GET", `/admin/members/${id.bob}/warnings`, "bob", undefined, id.nest)).status).toBe(403);
      expect((await call("GET", `/aviary/people/${id.bob}/warnings`, "warden")).json.warnings).toHaveLength(2);
      const counts = async () => [
        (await call("GET", "/admin/members", "ada", undefined, id.nest)).json.members.find((x: any) => x.id === id.bob).warnings,
        (await call("GET", "/aviary/people?q=bob", "warden")).json.people[0].warnings,
        (await call("GET", "/aviary/people?q=cat", "warden")).json.people[0].warnings
      ];
      expect(await counts()).toEqual([1, 2, 0]);

      const drop = (warning: string, who = "ada") => call("DELETE", `/admin/members/${id.bob}/warnings/${warning}`, who, undefined, id.nest);
      expect((await drop(second.id)).status).toBe(404); // the Aviary's, not this nest's
      expect((await drop(first.id, "bob")).status).toBe(403);
      expect((await drop(first.id)).status).toBe(200);
      expect((await call("DELETE", `/aviary/people/${id.bob}/warnings/${second.id}`, "warden")).status).toBe(200);
      expect(await counts()).toEqual([0, 0, 0]);
      expect(await pending("bob")).toEqual([]);
      const log = (await call("GET", "/admin/audit", "ada", undefined, id.nest)).json.entries.map((e: any) => e.action);
      expect(log).toEqual(expect.arrayContaining(["member.warn", "member.unwarn"]));
    });

    it("protects Aviary staff from each other and always leaves a keeper", async () => {
      for (const who of ["keeper", "warden2"]) expect((await call("POST", `/aviary/people/${id[who]}/suspend`, "warden", { reason: "coup" })).status).toBe(403);
      expect((await call("POST", `/aviary/people/${id.keeper}/role`, "keeper", { role: "member" })).status).toBe(400);
      expect((await call("POST", `/aviary/people/${id.bob}/role`, "keeper", { role: "constructor" })).status).toBe(400);
      expect((await call("POST", `/aviary/people/${id.keeper2}/role`, "keeper", { role: "member" })).status).toBe(200);
      expect((await call("GET", "/aviary/overview", "keeper2")).status).toBe(403); // at once, on the same token
      expect((await call("POST", `/aviary/people/${id.warden2}/suspend`, "keeper", { reason: "left" })).status).toBe(200);
    });

    it("filters words in every nest", async () => {
      await call("POST", "/aviary/words", "warden", { word: "wombat" });
      await gateway.onBusEvent({ type: "settings" });
      const ada = await login("ada");
      for (const ch of [id.general, id.homeGeneral]) expect((await ada.say(ch, "a wombat")).reason).toMatch(/not allowed/);
      expect((await call("GET", "/admin/words", "ada", undefined, id.nest)).json.words.map((w: any) => w.word)).toEqual(["badger"]);
    });

    it("keeps a system list of sites, and can allow built-in entries, for every nest", async () => {
      const change = async (method: string, path: string, body?: unknown) => { const r = await call(method, `/aviary${path}`, "warden", body); await gateway.onBusEvent({ type: "settings" }); return r; };
      const list = async () => (await call("GET", "/aviary/words", "warden")).json.list;
      const ada = await login("ada"); // she owns the nest, so its own link filter does not apply to her
      expect((await change("POST", "/sites", { site: "nope" })).status).toBe(400);
      await Promise.all([change("POST", "/sites", { site: "https://www.Awful.example/page" }), change("POST", "/sites", { site: "worse.example" })]);
      expect((await list()).sites).toEqual(["awful.example", "worse.example"]);
      const saved = await call("PUT", "/admin/automod", "ada", { linkMode: "listed", links: false, words: false }, id.nest);
      expect(saved.status).toBe(200);
      await gateway.onBusEvent({ type: "settings" });
      for (const ch of [id.general, id.homeGeneral]) expect((await ada.say(ch, "see awful.example/1")).reason).toMatch(/not allowed on Sparrow/);
      expect((await call("POST", "/events", "ada", { title: "Game night", place: "https://awful.example", startsAt: new Date(Date.now() + 86_400_000).toISOString() }, id.nest)).json.error).toMatch(/not allowed/);
      await change("DELETE", "/sites/awful.example");
      expect((await ada.say(id.general, "see awful.example/2")).type).toBe("message.new");

      await call("PUT", "/admin/automod", "ada", { linkMode: "listed" }, id.nest);
      await gateway.onBusEvent({ type: "settings" });
      expect((await ada.say(id.general, "bollocks")).reason).toMatch(/not allowed/);
      expect((await change("PUT", "/built-in", { entry: "bollocks", blocked: false })).status).toBe(200);
      expect((await ada.say(id.general, "bollocks")).type).toBe("message.new");
      await change("PUT", "/built-in", { entry: "bollocks", blocked: true });
      expect((await ada.say(id.general, "bollocks")).reason).toMatch(/not allowed/);
      expect((await change("PUT", "/built-in", { entry: "teapot", blocked: false })).status).toBe(400);
      expect((await list()).allowed).toEqual([]);
      await change("DELETE", "/sites/worse.example");
      expect((await call("GET", "/aviary/log", "warden")).json.entries.map((e: any) => e.action)).toEqual(expect.arrayContaining(["filter.add", "filter.remove", "filter.allow", "filter.block"]));
    });

    it("hands over and deletes nests, keeping the reports", async () => {
      expect((await call("POST", `/aviary/nests/${id.nest}/owner`, "keeper", { userId: id.dan })).status).toBe(400); // not a member
      expect((await call("POST", `/aviary/nests/${id.nest}/owner`, "keeper", { userId: id.cat })).status).toBe(200);
      expect((await call("GET", "/nests", "cat")).json.nests.find((n: any) => n.id === id.nest).owner).toBe(true);
      expect((await call("DELETE", `/aviary/nests/${id.nest}`, "keeper", { confirm: "wrong" })).status).toBe(400);
      expect((await call("DELETE", `/aviary/nests/${id.nest}`, "keeper", { confirm: "Ada's nest" })).status).toBe(200);
      await gateway.onBusEvent({ type: "nest", nestId: id.nest });
      expect((await call("GET", "/nests", "cat")).json.nests.map((n: any) => n.home)).toEqual([true]);
      expect(await m.db.select().from(m.roles).where(eq(m.roles.workspaceId, id.nest))).toEqual([]);
      expect((await call("GET", "/aviary/reports?status=resolved", "keeper")).json.reports[0]).toMatchObject({ content: "original words", nestName: null });
    });
  });
});
