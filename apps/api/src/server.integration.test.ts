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
let memberships: any;
const ids: any = {};

function tok(userId: string, role: string): string {
  return signToken({ userId, sid: userId, displayName: role, exp: Date.now() + 3_600_000 }, SECRET);
}
// Add someone to the home nest with a role there.
async function person(values: any): Promise<any[]> {
  const { role, ...rest } = values;
  const [u] = await db.insert(users).values(rest).returning();
  await db.insert(memberships).values({ workspaceId: ids.home, userId: u.id, role });
  return [u];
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

    process.env.DATABASE_URL = `postgres://sparrow@127.0.0.1:${PORT}/postgres?max=1`;
    process.env.GATEWAY_TOKEN_SECRET = SECRET;
    process.env.SESSION_SECRET = "test-session-secret";
    process.env.SPARROW_SKIP_LISTEN = "1";
    process.env.ADMIN_EMAILS = "";

    await import("@sparrow/db/push");
    await pdb.exec(`CREATE FUNCTION test_sign_in() RETURNS trigger AS $$ BEGIN INSERT INTO sessions (id, user_id, device, expires_at) VALUES (NEW.id, NEW.id, 'Test', now() + interval '1 day'); RETURN NEW; END $$ LANGUAGE plpgsql;
      CREATE TRIGGER test_sign_in AFTER INSERT ON users FOR EACH ROW EXECUTE FUNCTION test_sign_in()`); // so tok() can name one
    const api = await import("./index.js");
    app = api.app;
    await api.bootstrap();

    const m: any = await import("@sparrow/db");
    db = m.db; users = m.users; channels = m.channels; workspaces = m.workspaces; memberships = m.memberships;
    ids.home = (await db.select().from(workspaces).where(eq(workspaces.slug, "main")))[0].id;

    const seed = async (email: string, role: string) => {
      const [r] = await person({ email, displayName: email, passwordHash: "x:y", role });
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
    const [v] = await person({ email: "v@t.co", displayName: "V", passwordHash: "x:y", role: "member", emailVerified: true });
    const upd = await inject("PATCH", "/me/profile", tok(v.id, "member"), { bio: "hi there", timezone: "Australia/Sydney" });
    expect(upd.statusCode).toBe(200);
    expect(JSON.parse(upd.body).profile.bio).toBe("hi there");
    const pub = await inject("GET", `/users/${v.id}`, tok(ids.member, "member"));
    expect(pub.statusCode).toBe(200);
    const prof = JSON.parse(pub.body).profile;
    expect(prof.timezone).toBe("Australia/Sydney");
    expect(prof.displayName).toBe("V");
    // Choosing not to show a time zone is remembered, unlike never having chosen.
    expect(JSON.parse((await inject("PATCH", "/me/profile", tok(v.id, "member"), { timezone: "" })).body).profile).toEqual({ bio: "hi there", timezone: "" });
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
    const [u] = await person({ email: "r@t.co", displayName: "R", passwordHash: "x:y", role: "member", emailVerified: true });
    expect(JSON.parse((await inject("GET", "/me", tok(u.id, "member"))).body).rulesRequired).toBe(true);
    expect((await inject("POST", "/me/accept-rules", tok(u.id, "member"))).statusCode).toBe(200);
    expect(JSON.parse((await inject("GET", "/me", tok(u.id, "member"))).body).rulesRequired).toBe(false);
  });
  it("blocks accept-rules for an unverified member", async () => {
    expect((await inject("POST", "/me/accept-rules", tok(ids.member, "member"))).statusCode).toBe(403);
  });

  it("starts the general channel outside any category", async () => {
    const body = JSON.parse((await inject("GET", "/channels", tok(ids.admin, "admin"))).body);
    const general = body.channels.find((c: any) => c.name === "general");
    expect(general).toBeTruthy();
    expect(general.category).toBe(null);
    expect(body.categories).not.toContain("System");
  });
  it("creates an announcement channel from the type field", async () => {
    const v = await person({ email: "cc@t.co", displayName: "CC", passwordHash: "x:y", role: "admin", emailVerified: true });
    const res = await inject("POST", "/channels", tok(v[0].id, "admin"), { name: "notices", kind: "announcement" });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).channel.kind).toBe("announcement");
  });
  it("treats System like any other category name", async () => {
    const v = await person({ email: "cc2@t.co", displayName: "CC2", passwordHash: "x:y", role: "admin", emailVerified: true });
    const res = await inject("POST", "/channels", tok(v[0].id, "admin"), { name: "random", category: "system" });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).channel.category).toBe("system");
    expect((await inject("DELETE", "/categories?name=system", tok(v[0].id, "admin"))).statusCode).toBe(200);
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

    const [holder] = await person({ email: "helper@t.co", displayName: "Helper", passwordHash: "x:y", role: "helper", emailVerified: true });
    const [victim] = await person({ email: "vic@t.co", displayName: "Vic", passwordHash: "x:y", role: "member", emailVerified: true });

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

  it("moves a custom role between others and keeps built-in roles in place", async () => {
    const admin = tok(ids.admin, "admin");
    const make = async (label: string) => JSON.parse((await inject("POST", "/admin/roles", admin, { label, rank: 10, permissions: [] })).body).role;
    const first = await make("Greeter");
    const second = await make("Scribe");
    const order = async () => JSON.parse((await inject("GET", "/roles", admin)).body).roles.map((r: any) => r.name);
    const roles = JSON.parse((await inject("GET", "/roles", admin)).body).roles;
    const mod = roles.find((r: any) => r.name === "moderator");

    // Above moderator: lands between admin and moderator.
    expect((await inject("POST", `/admin/roles/${second.id}/move`, admin, { before: mod.id })).statusCode).toBe(200);
    let names = await order();
    expect(names[0]).toBe("admin");
    expect(names.indexOf("scribe")).toBe(names.indexOf("moderator") - 1);
    // Directly above another custom role.
    expect((await inject("POST", `/admin/roles/${first.id}/move`, admin, { before: second.id })).statusCode).toBe(200);
    names = await order();
    expect(names.indexOf("greeter")).toBe(names.indexOf("scribe") - 1);
    expect(names.at(-1)).toBe("member");
    // To the end: still above member.
    expect((await inject("POST", `/admin/roles/${first.id}/move`, admin, { before: null })).statusCode).toBe(200);
    names = await order();
    expect(names.at(-1)).toBe("member");
    expect(names.at(-2)).toBe("greeter");

    // Built-in roles do not move, and nothing goes above admin.
    expect((await inject("POST", `/admin/roles/${mod.id}/move`, admin, { before: first.id })).statusCode).toBe(400);
    const top = roles.find((r: any) => r.name === "admin");
    expect((await inject("POST", `/admin/roles/${first.id}/move`, admin, { before: top.id })).statusCode).toBe(400);
    expect((await inject("POST", `/admin/roles/${first.id}/move`, tok(ids.member, "member"), { before: null })).statusCode).toBe(403);
  });

  it("stops someone who manages roles from lifting a role to their own level", async () => {
    const admin = tok(ids.admin, "admin");
    const keeper = JSON.parse((await inject("POST", "/admin/roles", admin, { label: "Warden", rank: 40, permissions: ["manage_roles"] })).body).role;
    const low = JSON.parse((await inject("POST", "/admin/roles", admin, { label: "Usher", rank: 5, permissions: [] })).body).role;
    const [holder] = await person({ email: "warden@t.co", displayName: "Warden", passwordHash: "x:y", role: keeper.name, emailVerified: true });
    const res = await inject("POST", `/admin/roles/${low.id}/move`, tok(holder.id, keeper.name), { before: keeper.id });
    expect(res.statusCode).toBe(400);
  });

  it("arranges channels in one go and files them in a category", async () => {
    const admin = tok(ids.admin, "admin");
    const make = async (name: string) => JSON.parse((await inject("POST", "/channels", admin, { name })).body).channel;
    const a = await make("order-a");
    const b = await make("order-b");
    const c = await make("order-c");
    expect((await inject("POST", "/categories", admin, { name: "Shelf" })).statusCode).toBe(200);
    expect((await inject("PUT", "/channels/order", admin, { category: "Shelf", ids: [c.id, a.id, b.id] })).statusCode).toBe(200);
    const list = JSON.parse((await inject("GET", "/channels", admin)).body).channels.filter((ch: any) => ch.category === "Shelf");
    expect(list.sort((x: any, y: any) => x.position - y.position).map((ch: any) => ch.name)).toEqual(["order-c", "order-a", "order-b"]);

    const general = JSON.parse((await inject("GET", "/channels", admin)).body).channels.find((ch: any) => ch.name === "general");
    expect((await inject("PUT", "/channels/order", admin, { category: "Shelf", ids: [general.id, a.id] })).statusCode).toBe(200);
    expect((await inject("PUT", "/channels/order", admin, { category: null, ids: [general.id] })).statusCode).toBe(200);
    expect(JSON.parse((await inject("GET", "/channels", admin)).body).channels.find((ch: any) => ch.name === "general").category).toBe(null);
    expect((await inject("PUT", "/channels/order", admin, { category: null, ids: ["00000000-0000-4000-8000-000000000000"] })).statusCode).toBe(404);
    expect((await inject("PUT", "/channels/order", tok(ids.member, "member"), { category: null, ids: [a.id] })).statusCode).toBe(403);
  });

  it("rejects an unauthenticated request", async () => {
    expect((await inject("GET", "/admin/members")).statusCode).toBe(401);
  });
});
