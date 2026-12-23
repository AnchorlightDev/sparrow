import { describe, it, expect, beforeAll, afterAll } from "vitest";
const RUN = process.env.RUN_DB_TESTS === "1";
const PORT = 59481; const SECRET = "ownerpromote-secret";
let server: any, pdb: any, db: any, users: any, bootstrap: any, m: any;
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
    m = await import("@sparrow/db"); db = m.db; users = m.users;
  }, 120000);
  afterAll(async () => { try{await server?.stop()}catch{} try{await pdb?.close()}catch{} });

  it("puts the earliest member in charge when nobody is", async () => {
    await bootstrap();
    const [home] = await db.select().from(m.workspaces);
    const add = async (name: string, year: number) => {
      const [u] = await db.insert(users).values({ email: `${name}@t.co`, displayName: name, passwordHash: "x:y", createdAt: new Date(`${year}-01-01`) }).returning();
      await db.insert(m.memberships).values({ workspaceId: home.id, userId: u.id });
      return u.id as string;
    };
    const a = await add("a", 2020), b = await add("b", 2021);
    await bootstrap();
    const roles = async () => Object.fromEntries((await db.select().from(users)).map((u: any) => [u.id, u.appRole]));
    expect(await roles()).toEqual({ [a]: "keeper", [b]: "member" });
    expect((await db.select().from(m.workspaces))[0].ownerId).toBe(a);
    // A second bootstrap changes nothing.
    await bootstrap();
    expect(await roles()).toEqual({ [a]: "keeper", [b]: "member" });
  });
});
