import { describe, it, expect, beforeAll, afterAll } from "vitest";
const RUN = process.env.RUN_DB_TESTS === "1";
const PORT = 59473; const SECRET = "firstadmin-secret";
let server: any, pdb: any, app: any;
(RUN ? describe : describe.skip)("first user becomes admin", () => {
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
    const api = await import("./index.js"); app = api.app;
  }, 120000);
  afterAll(async () => { try{await app?.close()}catch{} try{await server?.stop()}catch{} try{await pdb?.close()}catch{} });

  it("makes the first registrant a keeper on a fresh instance", async () => {
    const res = await app.inject({ method: "POST", url: "/auth/register", headers: { "content-type": "application/json" },
      payload: { email: "owner@t.co", username: "owner", displayName: "owner", password: "password123" } });
    expect(res.statusCode).toBe(200);
    // The register response carries the assigned role. We assert on it directly
    // rather than a follow-up DB read: the background email-verification task
    // holds PGLiteSocketServer's single test connection, which would stall a
    // second query in this harness (not an issue against real Postgres).
    expect(JSON.parse(res.body).user.appRole).toBe("keeper");
  });
});
