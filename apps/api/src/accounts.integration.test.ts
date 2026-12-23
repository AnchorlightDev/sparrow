import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { and, eq } from "drizzle-orm";
import { sha256, totpCode } from "./totp.js";

// Signing up, signing in, two-factor, emailed links, names, reports and roles,
// through the real routes.
const RUN = process.env.RUN_DB_TESTS === "1";
const PORT = 59511, SECRET = "accounts-secret", PASSWORD = "a good password";
let server: any, pdb: any, app: any, m: any, home: string;

async function call(method: string, url: string, body?: unknown, token?: string) {
  const res = await app.inject({ method, url, payload: body, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }) } });
  return { status: res.statusCode as number, headers: res.headers, json: (() => { try { return JSON.parse(res.body); } catch { return null; } })() };
}
const register = (over: object = {}) => call("POST", "/auth/register", { email: "zed@t.co", username: "zed_1", displayName: "Zed", password: PASSWORD, ...over });
// Someone who has finished signing up.
async function member(name: string, role = "member") {
  const reg = await register({ email: `${name}@t.co`, username: name, displayName: name });
  const { secret } = (await call("POST", "/auth/mfa/setup", { mfaToken: reg.json.mfaToken })).json;
  const done = (await call("POST", "/auth/mfa/enable", { mfaToken: reg.json.mfaToken, code: totpCode(secret) })).json;
  const id = reg.json.user.id as string;
  await m.db.update(m.users).set({ emailVerified: true }).where(eq(m.users.id, id));
  await m.db.update(m.memberships).set({ role }).where(eq(m.memberships.userId, id));
  return { id, secret: secret as string, token: done.token as string, recovery: done.recoveryCodes as string[], mfaToken: reg.json.mfaToken as string };
}
const half = async (email: string) => (await call("POST", "/auth/login", { email, password: PASSWORD })).json.mfaToken as string;

(RUN ? describe : describe.skip)("accounts", () => {
  beforeAll(async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const { PGLiteSocketServer } = await import("@electric-sql/pglite-socket");
    pdb = await PGlite.create();
    server = new PGLiteSocketServer({ db: pdb, port: PORT, host: "127.0.0.1" });
    await server.start();
    Object.assign(process.env, { DATABASE_URL: `postgres://sparrow@127.0.0.1:${PORT}/postgres?max=1`, GATEWAY_TOKEN_SECRET: SECRET, SPARROW_SKIP_LISTEN: "1", ADMIN_EMAILS: "", RESEND_API_KEY: "", APP_URL: "https://app.example.com" });
    await import("@sparrow/db/push");
    const api = await import("./index.js");
    app = api.app;
    await api.bootstrap();
    m = await import("@sparrow/db");
    home = (await m.db.select().from(m.workspaces))[0].id;
    await register({ email: "founder@t.co", username: "founder" }); // the first person runs the app, so keep them out of the way
  }, 60_000);
  afterAll(async () => {
    await app?.close();
    await m?.client.end({ timeout: 1 }).catch(() => {});
    await server?.stop().catch(() => {});
    await pdb?.close().catch(() => {});
  });

  describe("signing up and in", () => {
    it("explains what is wrong with a sign-up", async () => {
      for (const [over, status, error] of [
        [{ email: "" }, 400, /required/], [{ email: "not-an-email" }, 400, /email address/], [{ password: "short" }, 400, /8 characters/],
        [{ username: "x" }, 409, /./], [{ username: "everyone" }, 409, /./], [{ username: "founder" }, 409, /./], [{ email: "founder@t.co" }, 409, /already registered/],
        [{ email: { a: 1 } }, 400, /required/], [{ password: 12345678 }, 400, /required/], [{ username: ["a"] }, 400, /required/]
      ] as const) {
        const res = await register(over);
        expect([res.status, res.json.error], JSON.stringify(over)).toEqual([status, expect.stringMatching(error)]);
      }
      expect((await call("GET", "/username/available?u=founder")).json.available).toBe(false);
      expect((await call("GET", "/username/available?u=nobody_yet")).json.available).toBe(true);
      expect((await call("GET", "/username/available?u=a&u=b")).status).toBe(200);
    });
    it("treats an address the same whatever its capitals", async () => {
      expect((await register({ email: " Cap@T.co ", username: "cap_1" })).json.user.email).toBe("cap@t.co");
      expect((await register({ email: "CAP@t.co", username: "cap_2" })).status).toBe(409);
      expect((await call("POST", "/auth/login", { email: "cAp@t.co", password: PASSWORD })).status).toBe(200);
      expect((await call("POST", "/auth/login", { email: "cap@t.co", password: "wrong password" })).status).toBe(401);
      expect((await call("POST", "/auth/login", { email: "nobody@t.co", password: PASSWORD })).status).toBe(401);
      expect((await call("POST", "/auth/login", { email: ["cap@t.co"], password: {} })).status).toBe(400);
    });
    it("says so, rather than failing, when two people take a name at once", async () => {
      const both = await Promise.all(["one@t.co", "two@t.co"].map((email) => register({ email, username: "same_name" })));
      expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    });
    it("keeps names to a sensible length", async () => {
      expect((await register({ email: "long@t.co", username: "long_1", displayName: "n".repeat(500) })).json.user.displayName).toHaveLength(50);
      const p = await member("renamer");
      expect((await call("PATCH", "/me/display-name", { displayName: "m".repeat(500) }, p.token)).json.user.displayName).toHaveLength(50);
      for (const bad of ["  ", 7, null]) expect((await call("PATCH", "/me/display-name", { displayName: bad }, p.token)).status).toBe(400);
    });
  });

  describe("emailed links", () => {
    const link = (type: string, token: string, userId: string, ms = 60_000) => m.db.insert(m.emailTokens).values({ token, userId, type, expiresAt: new Date(Date.now() + ms) });
    const verified = async (id: string) => (await m.db.select().from(m.users).where(eq(m.users.id, id)))[0].emailVerified;
    it("confirms an address only when the person presses the button", async () => {
      const id = (await register({ email: "ver@t.co", username: "ver_1" })).json.user.id;
      await link("verify", "v-token", id); await link("verify", "v-old", id, -1000); await link("reset", "r-token", id);
      // Opening an old link, as mail scanners do, only leads to the page with the button.
      const opened = await call("GET", "/auth/verify?token=v-token");
      expect([opened.status, opened.headers.location]).toEqual([302, "https://app.example.com/verify?token=v-token"]);
      expect(await verified(id)).toBe(false);
      for (const token of ["v-old", "r-token", "nope", "", { a: 1 }]) expect((await call("POST", "/auth/verify", { token })).status).toBe(400);
      expect(await verified(id)).toBe(false);
      expect((await call("POST", "/auth/verify", { token: "v-token" })).status).toBe(200);
      expect(await verified(id)).toBe(true);
      expect((await call("POST", "/auth/verify", { token: "v-token" })).status).toBe(400);
    });
    it("spends a reset link once, even when used twice at the same moment", async () => {
      const id = (await register({ email: "res@t.co", username: "res_1" })).json.user.id;
      await link("reset", "once", id);
      expect((await call("POST", "/auth/reset-password", { token: "once", password: "short" })).status).toBe(400);
      const both = await Promise.all(["password one", "password two"].map((password) => call("POST", "/auth/reset-password", { token: "once", password })));
      expect(both.map((r) => r.status).sort()).toEqual([200, 400]);
      expect((await call("POST", "/auth/reset-password", { token: {}, password: PASSWORD })).status).toBe(400);
    });
    it("answers the same for a stranger, and will not flood an inbox", async () => {
      const id = (await register({ email: "inbox@t.co", username: "inbox_1" })).json.user.id;
      for (const url of ["/auth/forgot-password", "/auth/resend-verification"]) {
        const known = await call("POST", url, { email: "INBOX@t.co" }), stranger = await call("POST", url, { email: "stranger@t.co" });
        expect([known.status, known.json]).toEqual([stranger.status, stranger.json]);
        expect((await call("POST", url, { email: 5 })).status).toBe(200);
        for (let i = 0; i < 9; i++) await call("POST", url, { email: "inbox@t.co" });
      }
      await new Promise((r) => setTimeout(r, 300)); // emails go out in the background
      for (const type of ["reset", "verify"]) expect((await m.db.select().from(m.emailTokens).where(and(eq(m.emailTokens.userId, id), eq(m.emailTokens.type, type)))).length, type).toBe(5);
    });
    it("names the account, so a stranger knows it is not theirs", async () => {
      const { mfaCodeEmail, verificationEmail } = await import("./email.js");
      const { html } = verificationEmail("https://app.example.com/verify?token=x", "zed_1");
      expect(html).toContain("@zed_1"); expect(html).toMatch(/did not create this account/);
      expect(mfaCodeEmail("123456").html).toContain('href="https://app.example.com"');
    });
  });

  describe("two-factor", () => {
    const verify = (mfaToken: string, method: string, code: unknown) => call("POST", "/auth/mfa/verify", { mfaToken, method, code });
    it("needs the first step, and can only be set up once", async () => {
      const p = await member("setup");
      expect((await call("POST", "/auth/mfa/setup", { mfaToken: "junk" })).status).toBe(401);
      for (const url of ["/auth/mfa/setup", "/auth/mfa/enable"]) expect((await call("POST", url, { mfaToken: p.mfaToken, code: totpCode(p.secret) })).status, url).toBe(400);
      const again = await verify(await half("setup@t.co"), "recovery", p.recovery[0]);
      expect(again.status).toBe(200); // so the first recovery codes still stand
    });
    it("takes a recovery code or an emailed code once", async () => {
      const p = await member("codes"), t = await half("codes@t.co");
      const both = await Promise.all([verify(t, "recovery", p.recovery[0]), verify(t, "recovery", p.recovery[0])]);
      expect(both.map((r) => r.status).sort()).toEqual([200, 400]);
      expect((await call("POST", "/auth/mfa/email-code", { mfaToken: t })).status).toBe(200);
      await m.db.insert(m.mfaEmailCodes).values([{ userId: p.id, codeHash: sha256("111222"), expiresAt: new Date(Date.now() + 60_000) }, { userId: p.id, codeHash: sha256("333444"), expiresAt: new Date(Date.now() - 1000) }]);
      expect((await verify(t, "email", "333444")).status).toBe(400);
      expect((await verify(t, "email", "111 222")).status).toBe(200);
      expect((await verify(t, "email", "111222")).status).toBe(400);
      expect((await verify(t, "email", { a: 1 })).status).toBe(400);
    });
    it("can be set up with emailed codes alone, by someone with no authenticator app", async () => {
      const reg = (await register({ email: "phone@t.co", username: "phone" })).json, mfaToken = reg.mfaToken, id = reg.user.id;
      const { secret } = (await call("POST", "/auth/mfa/setup", { mfaToken })).json; // looked at the app way first
      const enable = (code: unknown, method = "email") => call("POST", "/auth/mfa/enable", { mfaToken, method, code });
      const emailed = (code: string) => m.db.insert(m.mfaEmailCodes).values({ userId: id, codeHash: sha256(code), expiresAt: new Date(Date.now() + 60_000) });
      await emailed("111222");
      expect((await enable("999999")).status).toBe(400);
      const done = await enable("111 222");
      expect([done.status, done.json.user.emailVerified, done.json.recoveryCodes.length]).toEqual([200, true, 10]);
      expect((await call("GET", "/me", undefined, done.json.token)).json.user.emailVerified).toBe(true);
      const login = (await call("POST", "/auth/login", { email: "phone@t.co", password: PASSWORD })).json;
      expect(login).toMatchObject({ mfaRequired: true, methods: ["email", "recovery"] });
      expect((await verify(login.mfaToken, "totp", totpCode(secret))).status).toBe(400); // that key was never finished
      expect((await verify(login.mfaToken, "email", "111222")).status).toBe(400); // already used to set up
      await emailed("333444");
      expect((await verify(login.mfaToken, "email", "333444")).status).toBe(200);
    });
    it("can be put off 3 times, and not by people who run the app", async () => {
      const reg = (await register({ email: "later@t.co", username: "later" })).json;
      const later = (mfaToken: string) => call("POST", "/auth/mfa/later", { mfaToken });
      const login = async () => (await call("POST", "/auth/login", { email: "later@t.co", password: PASSWORD })).json;
      expect(reg.laterLeft).toBe(3);
      const first = await later(reg.mfaToken);
      expect((await call("GET", "/me", undefined, first.json.token)).status).toBe(200);
      expect((await login()).laterLeft).toBe(2);
      const rush = await Promise.all(Array.from({ length: 4 }, () => later(reg.mfaToken)));
      expect(rush.map((r) => r.status).sort()).toEqual([200, 200, 403, 403]);
      expect(await login()).toMatchObject({ enrollRequired: true, laterLeft: 0 });
      expect((await later("junk")).status).toBe(401);
      expect((await later((await member("ready")).mfaToken)).status).toBe(400); // cannot be used to get round two-factor
      const boss = (await call("POST", "/auth/login", { email: "founder@t.co", password: PASSWORD })).json;
      expect([boss.laterLeft, (await later(boss.mfaToken)).status]).toEqual([0, 403]);
    });
    it("can be changed later from the profile, with the password", async () => {
      const reg = (await register({ email: "change@t.co", username: "change" })).json, id = reg.user.id;
      const token = (await call("POST", "/auth/mfa/later", { mfaToken: reg.mfaToken })).json.token;
      const go = (what: string, body: object) => call("POST", `/me/security/${what}`, body, token);
      const state = async () => (await call("GET", "/me/security", undefined, token)).json;
      const row = async () => (await m.db.select().from(m.users).where(eq(m.users.id, id)))[0];
      expect(await state()).toEqual({ method: "none", email: "change@t.co", recoveryLeft: 0 });
      expect((await call("GET", "/me/security")).status).toBe(401);
      expect((await go("start", { method: "app", password: "wrong one" })).status).toBe(403);
      expect((await go("recovery", { password: PASSWORD })).status).toBe(400); // nothing to recover yet
      // Turned on with an app, which brings recovery codes.
      const first = (await go("start", { method: "app", password: PASSWORD })).json.secret;
      expect((await go("finish", { method: "app", code: "000000x" })).status).toBe(400);
      const on = await go("finish", { method: "app", code: totpCode(first) });
      expect(on.json.recoveryCodes).toHaveLength(10);
      expect(await state()).toMatchObject({ method: "app", recoveryLeft: 10 });
      // Starting on a new app changes nothing until its code is right.
      const second = (await go("start", { method: "app", password: PASSWORD })).json.secret;
      expect((await verify(await half("change@t.co"), "totp", totpCode(first))).status).toBe(200);
      expect((await go("finish", { method: "app", code: totpCode(second) })).json.recoveryCodes).toBeNull();
      expect((await verify(await half("change@t.co"), "totp", totpCode(first))).status).toBe(400);
      expect((await verify(await half("change@t.co"), "totp", totpCode(second))).status).toBe(200);
      expect((await go("finish", { method: "app", code: totpCode(second) })).status).toBe(400); // already finished
      // Over to email.
      expect((await go("start", { method: "email", password: PASSWORD })).status).toBe(200);
      await m.db.insert(m.mfaEmailCodes).values({ userId: id, codeHash: sha256("555666"), expiresAt: new Date(Date.now() + 60_000) });
      expect((await go("finish", { method: "email", code: "555666" })).status).toBe(200);
      expect(await row()).toMatchObject({ mfaSecret: null, mfaPendingSecret: null, emailVerified: true });
      expect((await go("start", { method: "email", password: PASSWORD })).status).toBe(400);
      // New recovery codes replace the old ones.
      const fresh = (await go("recovery", { password: PASSWORD })).json.recoveryCodes;
      expect((await verify(await half("change@t.co"), "recovery", on.json.recoveryCodes[0])).status).toBe(400);
      expect((await verify(await half("change@t.co"), "recovery", fresh[0])).status).toBe(200);
      expect((await state()).recoveryLeft).toBe(9);
      const wrong = [];
      for (let i = 0; i < 6; i++) wrong.push((await go("recovery", { password: "wrong one" })).status);
      expect(wrong).toEqual([403, 403, 403, 403, 403, 429]);
    });
    it("limits guesses while setting up", async () => {
      const { mfaToken } = (await register({ email: "slow@t.co", username: "slow_1" })).json;
      const tries = [];
      for (let i = 0; i < 6; i++) tries.push((await call("POST", "/auth/mfa/enable", { mfaToken, method: "email", code: "000000" })).status);
      expect(tries).toEqual([400, 400, 400, 400, 400, 429]);
    });
    it("stops someone who keeps guessing, and only for that account", async () => {
      const p = await member("guess"), other = await member("other"), t = await half("guess@t.co");
      const guesses = await Promise.all(Array.from({ length: 8 }, () => verify(t, "totp", "000000x")));
      expect(guesses.filter((r) => r.status === 400)).toHaveLength(5);
      expect(guesses.filter((r) => r.status === 429)).toHaveLength(3);
      expect((await verify(await half("guess@t.co"), "totp", totpCode(p.secret))).status).toBe(429); // signing in again does not help
      expect((await verify(await half("other@t.co"), "totp", totpCode(other.secret))).status).toBe(200);
    });
    it("limits emailed codes", async () => {
      await member("mailed"); const t = await half("mailed@t.co");
      const sent = [];
      for (let i = 0; i < 6; i++) sent.push((await call("POST", "/auth/mfa/email-code", { mfaToken: t })).status);
      expect(sent).toEqual([200, 200, 200, 200, 200, 429]);
    });
  });

  it("changes a username, and keeps the old one if that fails", async () => {
    const p = await member("before");
    expect((await call("PATCH", "/me/username", { username: "after" }, p.token)).status).toBe(429); // new accounts wait too
    await m.db.update(m.users).set({ usernameChangedAt: null }).where(eq(m.users.id, p.id));
    expect((await call("PATCH", "/me/username", { username: "founder" }, p.token)).status).toBe(409);
    expect((await call("PATCH", "/me/username", { username: { a: 1 } }, p.token)).status).toBe(409);
    expect((await call("PATCH", "/me/username", { username: "after" }, p.token)).json.user.username).toBe("after");
    expect((await call("GET", "/username/available?u=before")).json.available).toBe(false); // held for a while
    expect((await call("PATCH", "/me/username", { username: "third" }, p.token)).status).toBe(429);
  });

  it("takes reports, and closes each one once", async () => {
    const a = await member("reporter"), b = await member("reported"), boss = await member("boss", "admin");
    for (const body of [{}, { reason: "  " }, { reason: { a: 1 } }, { reason: "x", messageId: "nope" }]) expect((await call("POST", "/reports", body, a.token)).status).toBe(400);
    expect((await call("POST", "/reports", { reason: "rude", reportedUserId: b.id }, a.token)).status).toBe(200);
    expect((await call("GET", "/admin/reports", undefined, a.token)).status).toBe(403);
    const [report] = (await call("GET", "/admin/reports", undefined, boss.token)).json.reports;
    expect(report).toMatchObject({ reason: "rude", reportedUserId: b.id });
    for (const id of ["nonsense", home]) expect((await call("POST", `/admin/reports/${id}/resolve`, {}, boss.token)).status).toBe(404);
    expect((await call("POST", `/admin/reports/${report.id}/resolve`, {}, boss.token)).status).toBe(200);
    expect((await call("POST", `/admin/reports/${report.id}/resolve`, {}, boss.token)).status).toBe(404);
    expect((await call("GET", "/admin/reports", undefined, boss.token)).json.reports).toEqual([]);
    expect((await call("DELETE", "/admin/words/nonsense", undefined, boss.token)).status).toBe(200);
    const stats = await call("GET", "/admin/stats", undefined, boss.token);
    expect([stats.status, stats.json.messages]).toEqual([200, 0]);
    expect(stats.json.members).toBeGreaterThan(3);
    expect((await call("GET", "/admin/stats", undefined, a.token)).status).toBe(403);
  });

  it("does not let someone who manages roles hand out more than they have", async () => {
    const boss = await member("boss2", "admin");
    const role = async (label: string, rank: number, permissions: string[], token = boss.token) => call("POST", "/admin/roles", { label, rank, permissions }, token);
    expect((await role("Keyholder", 40, ["manage_roles", "manage_events"])).status).toBe(200);
    const strong = (await role("Strong", 10, ["ban_members"])).json.role;
    const holder = await member("holder", "keyholder"), friend = await member("friend");
    expect((await role("Sneaky", 5, ["ban_members"], holder.token)).json.error).toMatch(/do not have/);
    const mine = (await role("Fair", 5, ["manage_events"], holder.token)).json.role;
    expect(mine.permissions).toEqual(["manage_events"]);
    const edit = (id: string, body: object, token = holder.token) => call("PATCH", `/admin/roles/${id}`, body, token);
    expect((await edit(mine.id, { permissions: ["manage_events", "ban_members"] })).json.error).toMatch(/do not have/);
    // What a role already had is not theirs to grant, but does not stop other changes either.
    expect((await edit(strong.id, { label: "s".repeat(90), permissions: ["ban_members", "manage_events"] })).json.role).toMatchObject({ label: "s".repeat(40), permissions: expect.arrayContaining(["ban_members", "manage_events"]) });
    const give = (name: string, token = holder.token) => call("POST", `/admin/members/${friend.id}/role`, { role: name }, token);
    expect((await give("strong")).json.error).toMatch(/do not have/);
    expect((await give("fair")).status).toBe(200);
    expect((await give("member")).status).toBe(200);
    expect((await give("strong", boss.token)).status).toBe(200);
    expect((await role("Bottom", 0, [])).json.role.rank).toBe(0);
  });

  it("keeps the rules to a sensible length", async () => {
    const boss = await member("boss3", "admin");
    expect((await call("PUT", "/rules", { rules: "r".repeat(20_000) }, boss.token)).status).toBe(200);
    expect((await call("GET", "/rules", undefined, boss.token)).json.rules).toHaveLength(10_000);
    for (const body of [{}, { rules: { a: 1 } }]) expect((await call("PUT", "/rules", body, boss.token)).status).toBe(400);
    expect((await call("GET", "/rules", undefined, boss.token)).json.rules).toHaveLength(10_000); // still there
    expect((await call("PUT", "/rules", { rules: "" }, boss.token)).status).toBe(200);
    expect((await call("GET", "/rules", undefined, boss.token)).json.rules).toBeNull();
  });
});
