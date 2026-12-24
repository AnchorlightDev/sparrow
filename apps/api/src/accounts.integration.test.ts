import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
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

  describe("protecting signing in", () => {
    const from = (url: string, body: object, headers: Record<string, string> = {}, token?: string, method = "POST") => app.inject({ method, url, payload: body, headers: { "content-type": "application/json", ...headers, ...(token ? { authorization: `Bearer ${token}` } : {}) } })
      .then((r: any) => ({ status: r.statusCode as number, json: r.json() }));
    const phone = { "x-sparrow-device": "a".repeat(64) }, laptop = { "x-sparrow-device": "b".repeat(64) }, tablet = { "x-sparrow-device": "c".repeat(64) };
    const guess = (email: string, headers = {}, password = "wrong password") => from("/auth/login", { email, password }, headers).then((r: any) => r.status as number);
    const many = async (n: number, go: (i: number) => Promise<number>) => { const all: number[] = []; for (let i = 0; i < n; i++) all.push(await go(i)); return all; };
    // An account that has been around a while, and has signed in on a phone.
    async function settled(name: string) {
      const p = await member(name);
      await m.db.update(m.users).set({ createdAt: new Date("2026-01-01") }).where(eq(m.users.id, p.id));
      const signIn = async (headers = {}) => {
        const { mfaToken } = (await from("/auth/login", { email: `${name}@t.co`, password: PASSWORD }, headers)).json;
        return (await from("/auth/mfa/verify", { mfaToken, method: "totp", code: totpCode(p.secret) }, headers)).json.token as string;
      };
      return { ...p, email: `${name}@t.co`, signIn, first: await signIn(phone) };
    }
    async function mailsDuring(go: () => Promise<unknown>) {
      const log = vi.spyOn(console, "log").mockImplementation(() => {});
      try { await go(); await new Promise((r) => setTimeout(r, 50)); return log.mock.calls.map((c) => String(c[0])).filter((l) => l.includes("New sign-in")).length; } finally { log.mockRestore(); }
    }

    it("stops guessing at a password, without locking out a device the owner uses", async () => {
      const p = await settled("guessed");
      expect(await many(11, () => guess(p.email))).toEqual([...Array(10).fill(401), 429]);
      expect(await guess(p.email, laptop, PASSWORD)).toBe(429); // even with the right one, or it could still be guessed
      expect(await guess(p.email, phone, PASSWORD)).toBe(200);
      // A made-up or borrowed key gets nobody round it.
      expect(await guess(p.email, { "x-sparrow-device": "a" })).toBe(429);
      expect(await many(11, () => guess(p.email, phone))).toEqual([...Array(10).fill(401), 429]);
      expect(await many(11, () => guess("not.an.account@t.co"))).toEqual([...Array(10).fill(401), 429]);
    });
    it("starts the count again after the right password, and after a reset", async () => {
      const p = await settled("fumbles");
      await many(9, () => guess(p.email));
      expect(await guess(p.email, {}, PASSWORD)).toBe(200);
      expect(await many(11, () => guess(p.email))).toEqual([...Array(10).fill(401), 429]);
      await m.db.insert(m.emailTokens).values({ token: "fumble", userId: p.id, type: "reset", expiresAt: new Date(Date.now() + 60_000) });
      expect((await from("/auth/reset-password", { token: "fumble", password: "another password" }, laptop)).status).toBe(200);
      expect(await guess(p.email, {}, "another password")).toBe(200);
      const known = await m.db.select().from(m.knownDevices).where(eq(m.knownDevices.userId, p.id));
      expect(known.map((d: any) => d.keyHash)).toEqual([sha256("b".repeat(64))]); // only the one that did the reset
    });
    it("stops one address trying many accounts, and not its neighbours", async () => {
      const at = (ip: string) => ({ "cf-connecting-ip": ip });
      expect(await guess("cap@t.co", at("203.0.113.9"), PASSWORD)).toBe(200); // the right password is not held against them
      expect(new Set(await many(50, (i) => guess(`spray${i}@t.co`, at("203.0.113.9"))))).toEqual(new Set([401]));
      expect(await guess("spray99@t.co", at("203.0.113.9"))).toBe(429);
      expect(await guess("spray99@t.co", at("203.0.113.10"))).toBe(401);
    });
    it("treats one IPv6 network as one address", async () => {
      const { addressOf } = await import("./devices.js");
      const of = (ip?: string) => addressOf({ headers: { "cf-connecting-ip": ip } } as any);
      expect(of("2001:db8:0:12::1")).toBe(of("2001:0DB8:0000:0012:9:8:7:6"));
      expect(of("2001:db8::1")).toBe("2001:db8:0:0");
      expect(of("::1")).toBe("0:0:0:0");
      expect(of("2001:db8:0:13::1")).not.toBe(of("2001:db8:0:12::1"));
      expect([of("203.0.113.9"), of(undefined)]).toEqual(["203.0.113.9", null]);
    });
    it("emails about a new device once, and not about the one used to sign up", async () => {
      expect(await mailsDuring(() => member("fresh"))).toBe(0);
      const p = await settled("devices");
      expect(await mailsDuring(() => p.signIn(phone))).toBe(0);
      expect(await mailsDuring(() => p.signIn(laptop))).toBe(1);
      expect(await mailsDuring(() => p.signIn(laptop))).toBe(0);
      expect(await mailsDuring(() => p.signIn())).toBe(1); // a browser that will not say
      expect(await mailsDuring(() => guess(p.email, tablet, PASSWORD))).toBe(0); // not in yet
    });
    it("forgets a device that is signed out from the list", async () => {
      const p = await settled("forget"), laptopToken = await p.signIn(laptop);
      const { sessions } = (await call("GET", "/me/sessions", undefined, laptopToken)).json;
      const phoneSession = (await m.db.select().from(m.sessions).where(and(eq(m.sessions.userId, p.id), eq(m.sessions.deviceKey, sha256("a".repeat(64))))))[0].id;
      expect(sessions.map((s: any) => s.id)).toContain(phoneSession);
      expect(JSON.stringify(sessions)).not.toContain(sha256("a".repeat(64)));
      await call("DELETE", `/me/sessions/${phoneSession}`, undefined, laptopToken);
      expect(await mailsDuring(() => p.signIn(phone))).toBe(1);
      await call("POST", "/me/sessions/end-others", {}, laptopToken);
      expect(await mailsDuring(() => p.signIn(laptop))).toBe(0);
      expect(await mailsDuring(() => p.signIn(phone))).toBe(1);
      // Signing yourself out is not a reason to be warned next time.
      await call("POST", "/auth/logout", {}, await p.signIn(phone));
      expect(await mailsDuring(() => p.signIn(phone))).toBe(0);
    });
    it("says when and on what in the email", async () => {
      const { newDeviceEmail } = await import("./email.js");
      const at = new Date("2026-12-24T06:10:00Z");
      expect(newDeviceEmail("Chrome on Android", at, "Australia/Sydney").html).toMatch(/Chrome on Android<\/strong> on 24 December 2026 at 5:10\spm \(Australia\/Sydney time\)/);
      for (const zone of [null, "Not/AZone"]) expect(newDeviceEmail("Firefox", at, zone).html).toContain("(UTC time)");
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
    it("puts someone listed as staff in charge only once they have signed in with a second step", async () => {
      const { env } = await import("./env.js");
      env.ADMIN_EMAILS.push("listed@t.co");
      const reg = (await register({ email: "listed@t.co", username: "listed" })).json;
      const role = async () => (await m.db.select().from(m.users).where(eq(m.users.id, reg.user.id)))[0].appRole;
      const first = (await call("POST", "/auth/mfa/later", { mfaToken: reg.mfaToken })).json.token;
      await m.db.update(m.users).set({ emailVerified: true }).where(eq(m.users.id, reg.user.id));
      const mfaToken = await half("listed@t.co");
      expect([await role(), (await call("GET", "/aviary/reports", undefined, first)).status]).toEqual(["member", 403]);
      const { secret } = (await call("POST", "/auth/mfa/setup", { mfaToken })).json;
      const done = await call("POST", "/auth/mfa/enable", { mfaToken, code: totpCode(secret) });
      expect([done.json.user.appRole, await role()]).toEqual(["keeper", "keeper"]);
      env.ADMIN_EMAILS.pop();
      await m.db.update(m.users).set({ appRole: "member" }).where(eq(m.users.id, reg.user.id));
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
    // Staff cannot see or close one about themselves. Another member of staff can.
    const other = await member("secondboss", "admin");
    expect((await call("POST", "/reports", { reason: "unfair", reportedUserId: boss.id }, a.token)).status).toBe(200);
    const [about] = (await call("GET", "/admin/reports", undefined, other.token)).json.reports;
    expect((await call("GET", "/admin/reports", undefined, boss.token)).json.reports).toEqual([]);
    expect((await call("GET", "/admin/reports/count", undefined, boss.token)).json.count).toBe(0);
    expect((await call("GET", "/admin/reports/count", undefined, other.token)).json.count).toBe(1);
    expect((await call("POST", `/admin/reports/${about.id}/resolve`, {}, boss.token)).status).toBe(404);
    expect((await call("POST", `/admin/reports/${about.id}/resolve`, {}, other.token)).status).toBe(200);
    // Each one notifies staff, so there is a limit.
    const many = [];
    for (let i = 0; i < 9; i++) many.push((await call("POST", "/reports", { reason: "again", reportedUserId: b.id }, a.token)).status);
    expect(many).toEqual([...Array(8).fill(200), 429]);
    await m.db.delete(m.reports);
    // Staff read what was reported, not what it was changed to afterwards.
    const [room] = await m.db.select().from(m.channels).where(eq(m.channels.workspaceId, home));
    const [said] = await m.db.insert(m.messages).values({ channelId: room.id, authorId: b.id, content: "nothing to see" }).returning();
    await m.db.insert(m.reports).values({ workspaceId: home, reportedUserId: b.id, reporterId: a.id, messageId: said.id, reason: "rude", snapshot: "something awful" });
    const seen = async () => (await call("GET", "/admin/reports", undefined, boss.token)).json.reports[0];
    expect(await seen()).toMatchObject({ messageContent: "something awful", messageDeleted: false });
    await m.db.update(m.messages).set({ deletedAt: new Date() }).where(eq(m.messages.id, said.id));
    expect(await seen()).toMatchObject({ messageContent: "something awful", messageDeleted: true });
    await m.db.delete(m.reports);
    await m.db.delete(m.messages).where(eq(m.messages.id, said.id));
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

  it("lets someone download what is kept about them, and nothing about anyone else", async () => {
    const me = await member("exporter"), other = await member("exporter2");
    const [room] = await m.db.select().from(m.channels).where(eq(m.channels.workspaceId, home));
    const say = async (authorId: string, content: string, over: object = {}) => (await m.db.insert(m.messages).values({ channelId: room.id, authorId, content, ...over }).returning())[0].id;
    const id = await say(me.id, "hello from me");
    await say(me.id, "taken back", { deletedAt: new Date() });
    const theirs = await say(other.id, "private to them");
    await m.db.insert(m.messageReactions).values({ messageId: theirs, userId: me.id, emoji: "👍" });
    await m.db.insert(m.attachments).values([{ uploaderId: me.id, messageId: id, filename: "mine.png", mime: "image/png", size: 4 }, { uploaderId: other.id, filename: "theirs.png", mime: "image/png", size: 4 }]);
    await m.db.insert(m.reports).values({ workspaceId: home, messageId: theirs, reporterId: me.id, reason: "rude", snapshot: "private to them" });
    await m.db.insert(m.warnings).values({ workspaceId: home, userId: me.id, issuedBy: other.id, reason: "be kind" });
    expect((await call("GET", "/me/export")).status).toBe(401);
    const res = await call("GET", "/me/export", undefined, me.token);
    expect(res.status).toBe(200);
    expect(res.json.account).toMatchObject({ email: "exporter@t.co", username: "exporter", twoFactor: "app" });
    expect(res.json.messages).toEqual([expect.objectContaining({ text: "hello from me", channel: room.name, files: ["mine.png"], deletedAt: null }), expect.objectContaining({ text: "taken back", deletedAt: expect.any(String) })]);
    expect(res.json.files).toEqual([expect.objectContaining({ name: "mine.png", link: expect.stringMatching(/^http.*\/files\/.+sig=/) })]);
    expect([res.json.reactions.length, res.json.reportsYouMade[0].reason, res.json.warnings[0].reason, res.json.nests.length, res.json.signIns.length]).toEqual([1, "rude", "be kind", 1, 1]);
    const all = JSON.stringify(res.json);
    const [row] = await m.db.select().from(m.users).where(eq(m.users.id, me.id));
    for (const secret of ["private to them", "theirs.png", "exporter2", other.id, me.secret, row.passwordHash]) expect(all).not.toContain(secret);
    for (let i = 0; i < 4; i++) expect((await call("GET", "/me/export", undefined, me.token)).status).toBe(200);
    expect((await call("GET", "/me/export", undefined, me.token)).status).toBe(429);
  });

  it("removes deleted messages for good after 30 days, but not while a report is open", async () => {
    const { clearDeletedMessages, KEEP_DELETED_DAYS } = await import("./cleanup.js");
    const me = await member("tidy"), other = await member("tidy2");
    const [room] = await m.db.select().from(m.channels).where(eq(m.channels.workspaceId, home));
    const ago = (days: number) => new Date(Date.now() - days * 24 * 60 * 60 * 1000);
    const say = async (content: string, deletedAt: Date | null, over: object = {}) => (await m.db.insert(m.messages).values({ channelId: room.id, authorId: me.id, content, deletedAt, createdAt: ago(90), ...over }).returning())[0].id as string;
    const kept = await say("still here", null), recent = await say("just deleted", ago(KEEP_DELETED_DAYS - 1)), old = await say("long gone", ago(KEEP_DELETED_DAYS + 1));
    const open = await say("being looked at", ago(60)), done = await say("dealt with", ago(60)), answer = await say("a reply", null, { replyToId: old });
    await m.db.insert(m.messageReactions).values({ messageId: old, userId: other.id, emoji: "👍" });
    const report = async (messageId: string, over: object) => (await m.db.insert(m.reports).values({ workspaceId: home, messageId, reportedUserId: me.id, reporterId: other.id, reason: "rude", ...over }).returning())[0].id as string;
    const openReport = await report(open, {}), doneReport = await report(done, { status: "resolved" });
    const left = async () => (await m.db.select({ id: m.messages.id }).from(m.messages).where(eq(m.messages.authorId, me.id))).map((x: { id: string }) => x.id).sort();

    expect(await clearDeletedMessages()).toBe(2);
    expect(await left()).toEqual([kept, recent, open, answer].sort());
    expect(await m.db.select().from(m.messageReactions).where(eq(m.messageReactions.userId, other.id))).toEqual([]);
    const [closed] = await m.db.select().from(m.reports).where(eq(m.reports.id, doneReport));
    expect(closed).toMatchObject({ messageId: null, snapshot: "dealt with" });

    // The channel still loads, and the reply says its message is gone.
    const page = (await call("GET", `/channels/${room.id}/messages`, undefined, other.token)).json;
    expect(page.messages.find((x: { id: string }) => x.id === answer).replyTo).toMatchObject({ content: "", deleted: true });

    await m.db.update(m.reports).set({ status: "resolved" }).where(eq(m.reports.id, openReport));
    expect(await clearDeletedMessages()).toBe(1);
    expect(await clearDeletedMessages()).toBe(0);
    expect(await left()).toEqual([kept, recent, answer].sort());
  });

  it("blocks people for the account, whatever the device", async () => {
    const me = await member("blocker"), them = await member("blockee");
    const list = async () => (await call("GET", "/me/blocks", undefined, me.token)).json.people;
    expect((await call("GET", "/me/blocks")).status).toBe(401);
    expect(await list()).toEqual([]);
    for (let i = 0; i < 2; i++) expect((await call("PUT", `/me/blocks/${them.id}`, undefined, me.token)).status).toBe(200); // twice does no harm
    expect(await list()).toEqual([{ id: them.id, displayName: "blockee", username: "blockee" }]);
    expect((await call("GET", "/me/blocks", undefined, them.token)).json.people).toEqual([]); // theirs is their own, and does not say who blocked them
    expect((await call("GET", "/me/export", undefined, me.token)).json.peopleYouBlocked).toMatchObject([{ username: "blockee" }]);
    expect((await call("PUT", `/me/blocks/${me.id}`, undefined, me.token)).status).toBe(400);
    for (const id of ["junk", "00000000-0000-4000-8000-0000000000ff"]) expect((await call("PUT", `/me/blocks/${id}`, undefined, me.token)).status).toBe(404);
    expect((await call("DELETE", "/me/blocks/junk", undefined, me.token)).status).toBe(200);
    expect((await call("DELETE", `/me/blocks/${them.id}`, undefined, me.token)).status).toBe(200);
    expect(await list()).toEqual([]);
  });

  it("deletes an account for good, and only with the password", async () => {
    const me = await member("leaver"), other = await member("stayer");
    const go = (password: unknown = PASSWORD, token = me.token) => call("POST", "/me/delete", { password }, token);
    const [room] = await m.db.select().from(m.channels).where(eq(m.channels.workspaceId, home));
    const [said] = await m.db.insert(m.messages).values({ channelId: room.id, authorId: me.id, content: "bye" }).returning();
    const [kept] = await m.db.insert(m.messages).values({ channelId: room.id, authorId: other.id, content: "stay", replyToId: said.id }).returning();
    const [icon] = await m.db.insert(m.attachments).values({ uploaderId: me.id, kind: "nest", filename: "n.png", mime: "image/png", size: 4 }).returning();
    await m.db.update(m.workspaces).set({ iconId: icon.id }).where(eq(m.workspaces.id, home));
    await m.db.insert(m.reports).values({ workspaceId: home, reportedUserId: me.id, reporterId: other.id, reason: "rude", snapshot: "bye" });
    const [mine] = await m.db.insert(m.reports).values({ workspaceId: home, reportedUserId: other.id, reporterId: me.id, reason: "keeps shouting" }).returning();
    expect((await call("POST", "/me/delete", { password: PASSWORD })).status).toBe(401);
    expect((await go("wrong one")).status).toBe(403);
    expect((await go({ a: 1 })).status).toBe(403);
    const [nest] = await m.db.insert(m.workspaces).values({ name: "Mine", slug: "leaver-nest", ownerId: me.id }).returning();
    expect(await go()).toMatchObject({ status: 409, json: { error: expect.stringMatching(/you own Mine/) } });
    // One the Aviary closed is out of their hands, so it does not hold them back.
    await m.db.update(m.workspaces).set({ closedAt: new Date() }).where(eq(m.workspaces.id, nest.id));
    // The only keeper has to stay.
    const [boss] = await m.db.select().from(m.users).where(eq(m.users.email, "founder@t.co"));
    await m.db.update(m.users).set({ appRole: "member" }).where(eq(m.users.id, boss.id));
    await m.db.update(m.users).set({ appRole: "keeper" }).where(eq(m.users.id, me.id));
    expect((await go()).json.error).toMatch(/only keeper/);
    await m.db.update(m.users).set({ appRole: boss.appRole }).where(eq(m.users.id, boss.id));
    expect(await m.db.select().from(m.messages).where(eq(m.messages.id, said.id))).toHaveLength(1); // nothing gone so far

    expect((await go()).status).toBe(200);
    expect(await m.db.select().from(m.users).where(eq(m.users.id, me.id))).toEqual([]);
    expect(await m.db.select().from(m.messages).where(eq(m.messages.authorId, me.id))).toEqual([]);
    expect(await m.db.select().from(m.messages).where(eq(m.messages.id, kept.id))).toHaveLength(1);
    expect((await m.db.select().from(m.workspaces).where(eq(m.workspaces.id, home)))[0].iconId).toBeNull();
    expect((await m.db.select().from(m.workspaces).where(eq(m.workspaces.id, nest.id)))[0].ownerId).toBeNull();
    await m.db.delete(m.workspaces).where(eq(m.workspaces.id, nest.id));
    expect(await m.db.select().from(m.reports).where(eq(m.reports.reporterId, other.id))).toEqual([expect.objectContaining({ reportedUserId: null, snapshot: "bye" })]);
    // What they reported still needs looking at, without their name.
    const staff = await member("leftstaff", "admin");
    expect((await call("GET", "/admin/reports", undefined, staff.token)).json.reports.find((r: any) => r.id === mine.id)).toMatchObject({ reason: "keeps shouting", reportedUserId: other.id, reporterName: null });
    // And what the person who left was reported for can still be read.
    expect((await call("GET", "/admin/reports", undefined, staff.token)).json.reports.find((r: any) => r.reason === "rude")).toMatchObject({ messageContent: "bye", messageDeleted: true });
    await m.db.delete(m.reports).where(eq(m.reports.id, mine.id));
    expect((await call("GET", "/me", undefined, me.token)).status).toBe(401);
    expect((await call("POST", "/auth/login", { email: "leaver@t.co", password: PASSWORD })).status).toBe(401);
    // The name is held, but they may come back with the same address.
    expect((await register({ email: "leaver@t.co", username: "leaver" })).status).toBe(409);
    expect((await register({ email: "leaver@t.co", username: "leaver_again" })).status).toBe(200);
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
