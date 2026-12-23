import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
const RUN = process.env.RUN_DB_TESTS === "1";
const PORT = 59487;
let server: any, pdb: any;
const rows = async (q: string) => (await pdb.query(q)).rows as any[];

// A community from before nests existed must come through with nothing lost, and
// the move must happen exactly once.
(RUN ? describe : describe.skip)("moving an existing community into its home nest", () => {
  beforeAll(async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const { PGLiteSocketServer } = await import("@electric-sql/pglite-socket");
    pdb = await PGlite.create();
    // The parts of the old tables that matter here, as they were.
    await pdb.exec(`
      CREATE TABLE users (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), email text NOT NULL UNIQUE, username text UNIQUE, display_name text NOT NULL, password_hash text NOT NULL,
        role text NOT NULL DEFAULT 'member', banned boolean NOT NULL DEFAULT false, muted_until timestamptz, rules_accepted_at timestamptz, welcomed_at timestamptz, created_at timestamptz NOT NULL DEFAULT now());
      CREATE TABLE workspaces (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL, slug text NOT NULL UNIQUE, created_at timestamptz NOT NULL DEFAULT now());
      CREATE TABLE roles (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL, name text NOT NULL, label text NOT NULL, color text, rank integer NOT NULL DEFAULT 0, permissions text NOT NULL DEFAULT '[]', is_system boolean NOT NULL DEFAULT false, created_at timestamptz NOT NULL DEFAULT now());
      CREATE TABLE blocked_words (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), word text NOT NULL UNIQUE, created_at timestamptz NOT NULL DEFAULT now());
      INSERT INTO workspaces (name, slug) VALUES ('Sparrow', 'main');
      INSERT INTO roles (workspace_id, name, label, rank, permissions) SELECT id, 'moderator', 'Moderator', 50, '["ban_members"]' FROM workspaces;
      INSERT INTO blocked_words (word) VALUES ('badger');
      INSERT INTO users (email, display_name, password_hash, role, banned, muted_until, welcomed_at, created_at) VALUES
        ('first@t.co', 'First', 'x', 'admin', false, NULL, now(), '2024-01-01'), ('second@t.co', 'Second', 'x', 'admin', false, NULL, now(), '2024-02-01'),
        ('mod@t.co', 'Mod', 'x', 'moderator', false, NULL, now(), '2024-03-01'), ('muted@t.co', 'Muted', 'x', 'member', false, '2099-01-01', now(), '2024-04-01'),
        ('banned@t.co', 'Banned', 'x', 'member', true, NULL, now(), '2023-01-01');`);
    server = new PGLiteSocketServer({ db: pdb, port: PORT, host: "127.0.0.1" });
    await server.start();
    process.env.DATABASE_URL = `postgres://sparrow@127.0.0.1:${PORT}/postgres?max=1`;
    await import("@sparrow/db/push");
  }, 60_000);
  afterAll(async () => { await server?.stop().catch(() => {}); await pdb?.close().catch(() => {}); });

  it("keeps roles, mutes, bans and dates", async () => {
    const got = await rows(`SELECT u.display_name AS name, m.role, m.muted_until IS NOT NULL AS muted, m.welcomed_at IS NOT NULL AS welcomed, m.joined_at = u.created_at AS dated, u.banned, u.muted_until AS everywhere, u.app_role FROM memberships m JOIN users u ON u.id = m.user_id ORDER BY u.created_at`);
    const base = { muted: false, welcomed: true, dated: true, banned: false, everywhere: null, app_role: "member" };
    expect(got).toEqual([
      { ...base, name: "Banned", role: "member", banned: true },
      { ...base, name: "First", role: "admin", app_role: "keeper" }, // only the founder runs the whole app
      { ...base, name: "Second", role: "admin" },
      { ...base, name: "Mod", role: "moderator" },
      { ...base, name: "Muted", role: "member", muted: true }
    ]);
    expect((await rows(`SELECT u.display_name FROM workspaces w JOIN users u ON u.id = w.owner_id`))[0].display_name).toBe("First");
    expect((await rows(`SELECT workspace_id IS NOT NULL AS scoped FROM blocked_words`))[0].scoped).toBe(true);
    expect(JSON.parse((await rows(`SELECT permissions FROM roles`))[0].permissions)).toEqual(["ban_members", "manage_invites"]);
  });

  it("does not put back someone who has since left", async () => {
    await pdb.exec(`DELETE FROM memberships WHERE user_id = (SELECT id FROM users WHERE email = 'mod@t.co'); UPDATE users SET app_role = 'member'`);
    vi.resetModules();
    await import("@sparrow/db/push");
    expect((await rows(`SELECT count(*)::int AS n FROM memberships`))[0].n).toBe(4);
    expect((await rows(`SELECT count(*)::int AS n FROM users WHERE app_role = 'keeper'`))[0].n).toBe(0);
  });

  it("lowercases email addresses, but leaves two that would clash for a person to sort out", async () => {
    const emails = async () => (await rows(`SELECT email FROM users WHERE lower(email) LIKE 'old%' ORDER BY email COLLATE "C"`)).map((r) => r.email);
    const index = async () => (await rows(`SELECT 1 FROM pg_indexes WHERE indexname = 'users_email_lower'`)).length;
    expect(await index()).toBe(1);
    await pdb.exec(`DROP INDEX users_email_lower; INSERT INTO users (email, display_name, password_hash) VALUES ('Old1@t.co', 'x', 'x'), ('Old2@t.co', 'x', 'x'), ('old2@t.co', 'x', 'x')`);
    vi.resetModules();
    await import("@sparrow/db/push");
    expect(await emails()).toEqual(["Old2@t.co", "old1@t.co", "old2@t.co"]);
    expect(await index()).toBe(0);
    await pdb.exec(`DELETE FROM users WHERE email = 'old2@t.co'`);
    vi.resetModules();
    await import("@sparrow/db/push");
    expect(await emails()).toEqual(["old1@t.co", "old2@t.co"]);
    expect(await index()).toBe(1);
  });
});
