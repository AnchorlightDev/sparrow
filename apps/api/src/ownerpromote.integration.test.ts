import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { eq } from "drizzle-orm";
const RUN = process.env.RUN_DB_TESTS === "1";
const PORT = 59481; const SECRET = "ownerpromote-secret";
let server: any, pdb: any, db: any, users: any, bootstrap: any;
(RUN ? describe : describe.skip)("owner promotion on bootstrap", () => {
  beforeAll(async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const { PGLiteSocketServer } = await import("@electric-sql/pglite-socket");
    pdb = await PGlite.create();
    server = new PGLiteSocketServer({ db: pdb, port: PORT, host: "127.0.0.1" });
    await server.start();
    process.env.DATABASE_URL = `postgres://sparrow@127.0.0.1:${PORT}/postgres`;
    process.env.GATEWAY_TOKEN_SECRET = SECRET; process.env.SESSION_SECRET = "x";
    process.env.SPARROW_SKIP_LISTEN = "1"; process.env.ADMIN_EMAILS = "";
    await import("@sparrow/db/push");
    const api = await import("./index.js"); bootstrap = api.bootstrap;
    const m: any = await import("@sparrow/db"); db = m.db; users = m.users;
  }, 120000);
  afterAll(async () => { try{await server?.stop()}catch{} try{await pdb?.close()}catch{} });

  it("promotes the earliest account when no admin exists", async () => {
    const [first] = await db.insert(users).values({ email: "a@t.co", displayName: "A", passwordHash: "x:y", role: "member", createdAt: new Date("2020-01-01") }).returning();
    await db.insert(users).values({ email: "b@t.co", displayName: "B", passwordHash: "x:y", role: "member", createdAt: new Date("2021-01-01") });
    await bootstrap();
    const rows = await db.select({ email: users.email, role: users.role }).from(users);
    const a = rows.find((r: any) => r.email === "a@t.co");
    const b = rows.find((r: any) => r.email === "b@t.co");
    expect(a.role).toBe("admin");
    expect(b.role).toBe("member");
    // Idempotent: a second bootstrap leaves the single admin unchanged.
    await bootstrap();
    const admins = await db.select({ id: users.id }).from(users).where(eq(users.role, "admin"));
    expect(admins.length).toBe(1);
  });
});
