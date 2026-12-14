import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { eq } from "drizzle-orm";
import { signToken } from "@sparrow/shared/token";

// DB-backed integration tests. Gated on RUN_DB_TESTS so the default unit run
// stays fast; CI sets RUN_DB_TESTS=1. Uses PGlite (Postgres compiled to WASM)
// over a socket, so no native binary, external database or service is required.
const RUN = process.env.RUN_DB_TESTS === "1";
const PORT = 59441;
const SECRET = "integration-secret";

let server: any;
let pdb: any;
let app: any;
let db: any;
let users: any;
let channels: any;
let workspaces: any;
const ids: Record<string, string> = {};

function tok(userId: string, role: string): string {
  return signToken({ userId, displayName: role, exp: Date.now() + 3_600_000, role }, SECRET);
}
function inject(method: string, url: string, token?: string, body?: unknown) {
  const headers: Record<string, string> = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers["content-type"] = "application/json";
  return app.inject({ method, url, headers, payload: body });
}

(RUN ? describe : describe.skip)("api integration: moderator role and permissions", () => {
  beforeAll(async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const { PGLiteSocketServer } = await import("@electric-sql/pglite-socket");
    pdb = await PGlite.create();
    server = new PGLiteSocketServer({ db: pdb, port: PORT, host: "127.0.0.1" });
    await server.start();

    process.env.DATABASE_URL = `postgres://sparrow@127.0.0.1:${PORT}/postgres`;
    process.env.GATEWAY_TOKEN_SECRET = SECRET;
    process.env.SESSION_SECRET = "test-session-secret";
    process.env.SPARROW_SKIP_LISTEN = "1";
    process.env.ADMIN_EMAILS = "";

    await import("@sparrow/db/push");
    const api = await import("./index.js");
    app = api.app;
    await api.bootstrap();

    const m: any = await import("@sparrow/db");
    db = m.db; users = m.users; channels = m.channels; workspaces = m.workspaces;

    const seed = async (email: string, role: string) => {
      const [r] = await db.insert(users).values({ email, displayName: email, passwordHash: "x:y", role }).returning();
      return r.id as string;
    };
    ids.admin = await seed("admin@t.co", "admin");
    ids.mod = await seed("mod@t.co", "moderator");
    ids.member = await seed("member@t.co", "member");
    ids.mod2 = await seed("mod2@t.co", "moderator");
  }, 120_000);

  afterAll(async () => {
    try { await app?.close(); } catch { /* noop */ }
    try { await server?.stop(); } catch { /* noop */ }
    try { await pdb?.close(); } catch { /* noop */ }
  });

  it("blocks a member from the staff members list", async () => {
    expect((await inject("GET", "/admin/members", tok(ids.member, "member"))).statusCode).toBe(403);
  });
  it("lets a moderator list members", async () => {
    expect((await inject("GET", "/admin/members", tok(ids.mod, "moderator"))).statusCode).toBe(200);
  });
  it("lets an admin list members", async () => {
    expect((await inject("GET", "/admin/members", tok(ids.admin, "admin"))).statusCode).toBe(200);
  });

  it("stops a moderator from changing roles", async () => {
    expect((await inject("POST", `/admin/members/${ids.member}/role`, tok(ids.mod, "moderator"), { role: "moderator" })).statusCode).toBe(403);
  });
  it("lets an admin promote a member, then demote", async () => {
    expect((await inject("POST", `/admin/members/${ids.member}/role`, tok(ids.admin, "admin"), { role: "moderator" })).statusCode).toBe(200);
    expect((await inject("POST", `/admin/members/${ids.member}/role`, tok(ids.admin, "admin"), { role: "member" })).statusCode).toBe(200);
  });

  it("lets a moderator mute a member", async () => {
    expect((await inject("POST", `/admin/members/${ids.member}/mute`, tok(ids.mod, "moderator"), { minutes: 5 })).statusCode).toBe(200);
    await inject("POST", `/admin/members/${ids.member}/unmute`, tok(ids.mod, "moderator"), {});
  });
  it("stops a moderator from banning another moderator", async () => {
    expect((await inject("POST", `/admin/members/${ids.mod2}/ban`, tok(ids.mod, "moderator"), {})).statusCode).toBe(400);
  });
  it("stops anyone from moderating an admin", async () => {
    expect((await inject("POST", `/admin/members/${ids.admin}/ban`, tok(ids.admin, "admin"), {})).statusCode).toBe(400);
  });

  it("hides staff-only channels from members but shows them to staff", async () => {
    const [ws] = await db.select().from(workspaces).where(eq(workspaces.slug, "main"));
    await db.insert(channels).values({ workspaceId: ws.id, name: "staff-room", visibility: "staff" });
    const asMember = JSON.parse((await inject("GET", "/channels", tok(ids.member, "member"))).body).channels.map((c: any) => c.name);
    const asAdmin = JSON.parse((await inject("GET", "/channels", tok(ids.admin, "admin"))).body).channels.map((c: any) => c.name);
    expect(asMember).not.toContain("staff-room");
    expect(asAdmin).toContain("staff-room");
  });

  it("keeps the word filter admin-only", async () => {
    expect((await inject("GET", "/admin/words", tok(ids.mod, "moderator"))).statusCode).toBe(403);
    expect((await inject("GET", "/admin/words", tok(ids.admin, "admin"))).statusCode).toBe(200);
  });

  it("gives staff the open report count", async () => {
    const r = await inject("GET", "/admin/reports/count", tok(ids.mod, "moderator"));
    expect(r.statusCode).toBe(200);
    expect(JSON.parse(r.body)).toHaveProperty("count");
  });

  it("lets a verified member update their profile and exposes it publicly", async () => {
    const [v] = await db.insert(users).values({ email: "v@t.co", displayName: "V", passwordHash: "x:y", role: "member", emailVerified: true }).returning();
    const upd = await inject("PATCH", "/me/profile", tok(v.id, "member"), { bio: "hi there", pronouns: "they/them", timezone: "Australia/Sydney" });
    expect(upd.statusCode).toBe(200);
    expect(JSON.parse(upd.body).profile.bio).toBe("hi there");
    const pub = await inject("GET", `/users/${v.id}`, tok(ids.member, "member"));
    expect(pub.statusCode).toBe(200);
    const prof = JSON.parse(pub.body).profile;
    expect(prof.pronouns).toBe("they/them");
    expect(prof.displayName).toBe("V");
  });
  it("blocks a profile update from an unverified member", async () => {
    expect((await inject("PATCH", "/me/profile", tok(ids.member, "member"), { bio: "x" })).statusCode).toBe(403);
  });
  it("404s an unknown user profile", async () => {
    expect((await inject("GET", "/users/00000000-0000-0000-0000-000000000000", tok(ids.member, "member"))).statusCode).toBe(404);
  });

  it("keeps rules editing admin-only", async () => {
    expect((await inject("PUT", "/rules", tok(ids.mod, "moderator"), { rules: "Be kind" })).statusCode).toBe(403);
    expect((await inject("PUT", "/rules", tok(ids.admin, "admin"), { rules: "Be kind. No spam." })).statusCode).toBe(200);
    expect(JSON.parse((await inject("GET", "/rules", tok(ids.member, "member"))).body).rules).toContain("Be kind");
  });
  it("requires a member to accept the current rules", async () => {
    const [u] = await db.insert(users).values({ email: "r@t.co", displayName: "R", passwordHash: "x:y", role: "member", emailVerified: true }).returning();
    expect(JSON.parse((await inject("GET", "/me", tok(u.id, "member"))).body).rulesRequired).toBe(true);
    expect((await inject("POST", "/me/accept-rules", tok(u.id, "member"))).statusCode).toBe(200);
    expect(JSON.parse((await inject("GET", "/me", tok(u.id, "member"))).body).rulesRequired).toBe(false);
  });
  it("blocks accept-rules for an unverified member", async () => {
    expect((await inject("POST", "/me/accept-rules", tok(ids.member, "member"))).statusCode).toBe(403);
  });

  it("puts the default general channel in the System category", async () => {
    const body = JSON.parse((await inject("GET", "/channels", tok(ids.admin, "admin"))).body);
    const general = body.channels.find((c: any) => c.name === "general");
    expect(general?.category).toBe("System");
  });
  it("creates an announcement channel from the type field", async () => {
    const v = await db.insert(users).values({ email: "cc@t.co", displayName: "CC", passwordHash: "x:y", role: "admin", emailVerified: true }).returning();
    const res = await inject("POST", "/channels", tok(v[0].id, "admin"), { name: "notices", kind: "announcement" });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).channel.kind).toBe("announcement");
  });
  it("does not let a new channel claim the reserved System category", async () => {
    const v = await db.insert(users).values({ email: "cc2@t.co", displayName: "CC2", passwordHash: "x:y", role: "admin", emailVerified: true }).returning();
    const res = await inject("POST", "/channels", tok(v[0].id, "admin"), { name: "random", category: "system" });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).channel.category).toBe(null);
  });

  it("exposes the built-in roles", async () => {
    const body = JSON.parse((await inject("GET", "/roles", tok(ids.member, "member"))).body);
    const names = body.roles.map((r: any) => r.name).sort();
    expect(names).toEqual(expect.arrayContaining(["admin", "member", "moderator"]));
    expect(body.roles.find((r: any) => r.name === "admin").permissions).toContain("administrator");
    expect(body.roles.every((r: any) => r.isSystem)).toBe(true);
  });

  it("lets an admin create a custom role and a holder use its permission", async () => {
    const create = await inject("POST", "/admin/roles", tok(ids.admin, "admin"), { label: "Helper", rank: 10, permissions: ["mute_members"] });
    expect(create.statusCode).toBe(200);
    expect(JSON.parse(create.body).role.name).toBe("helper");

    const [holder] = await db.insert(users).values({ email: "helper@t.co", displayName: "Helper", passwordHash: "x:y", role: "helper", emailVerified: true }).returning();
    const [victim] = await db.insert(users).values({ email: "vic@t.co", displayName: "Vic", passwordHash: "x:y", role: "member", emailVerified: true }).returning();

    // Holder has mute_members -> can mute a lower-ranked member.
    expect((await inject("POST", `/admin/members/${victim.id}/mute`, tok(holder.id, "helper"), { minutes: 5 })).statusCode).toBe(200);
    // A plain member has no permission -> blocked.
    expect((await inject("POST", `/admin/members/${victim.id}/mute`, tok(ids.member, "member"), { minutes: 5 })).statusCode).toBe(403);
  });

  it("stops a non-admin from granting administrator and system roles cannot be deleted", async () => {
    // Moderator lacks manage_roles entirely.
    expect((await inject("POST", "/admin/roles", tok(ids.mod, "moderator"), { label: "X", permissions: [] })).statusCode).toBe(403);
    // Admin cannot delete a built-in role.
    const roles = JSON.parse((await inject("GET", "/roles", tok(ids.admin, "admin"))).body).roles;
    const sys = roles.find((r: any) => r.name === "moderator");
    expect((await inject("DELETE", `/admin/roles/${sys.id}`, tok(ids.admin, "admin"))).statusCode).toBe(400);
  });

  it("rejects an unauthenticated request", async () => {
    expect((await inject("GET", "/admin/members")).statusCode).toBe(401);
  });
});
