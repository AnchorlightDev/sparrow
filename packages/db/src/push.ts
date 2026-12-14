// Create or update the Sparrow schema directly through postgres-js. This avoids
// drizzle-kit (which does not run on very new Node versions) and is safe to run
// repeatedly. For production you would switch to versioned migrations.
import postgres from "postgres";

const url = process.env.DATABASE_URL ?? "postgres://sparrow:sparrow@localhost:5432/sparrow";
const sql = postgres(url, { max: 1 });

const statements = [
  `CREATE TABLE IF NOT EXISTS users (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    email text NOT NULL UNIQUE,
    username text UNIQUE,
    display_name text NOT NULL,
    password_hash text NOT NULL,
    role text NOT NULL DEFAULT 'member',
    username_changed_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE IF NOT EXISTS username_locks (
    username text PRIMARY KEY,
    locked_until timestamptz NOT NULL,
    released_by uuid REFERENCES users(id) ON DELETE SET NULL
  )`,
  `CREATE TABLE IF NOT EXISTS workspaces (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name text NOT NULL,
    slug text NOT NULL UNIQUE,
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE IF NOT EXISTS memberships (
    workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role text NOT NULL DEFAULT 'member',
    PRIMARY KEY (workspace_id, user_id)
  )`,
  `CREATE TABLE IF NOT EXISTS channels (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    name text NOT NULL,
    kind text NOT NULL DEFAULT 'text',
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE IF NOT EXISTS messages (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    channel_id uuid NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    author_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    content text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS username text`,
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS role text NOT NULL DEFAULT 'member'`,
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS username_changed_at timestamptz`,
  `CREATE UNIQUE INDEX IF NOT EXISTS users_username_unique ON users (username)`,
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified boolean NOT NULL DEFAULT false`,
  `CREATE TABLE IF NOT EXISTS email_tokens (
    token text PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    type text NOT NULL,
    expires_at timestamptz NOT NULL,
    used_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS mfa_enabled boolean NOT NULL DEFAULT false`,
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS mfa_secret text`,
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS mfa_enrolled_at timestamptz`,
  `CREATE TABLE IF NOT EXISTS mfa_recovery_codes (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    code_hash text NOT NULL,
    used_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE IF NOT EXISTS mfa_email_codes (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    code_hash text NOT NULL,
    expires_at timestamptz NOT NULL,
    used_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS banned boolean NOT NULL DEFAULT false`,
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS muted_until timestamptz`,
  `ALTER TABLE messages ADD COLUMN IF NOT EXISTS deleted_at timestamptz`,
  `ALTER TABLE messages ADD COLUMN IF NOT EXISTS edited_at timestamptz`,
  `CREATE TABLE IF NOT EXISTS reports (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    message_id uuid REFERENCES messages(id) ON DELETE SET NULL,
    reported_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
    reporter_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    reason text NOT NULL,
    status text NOT NULL DEFAULT 'open',
    handled_by uuid REFERENCES users(id) ON DELETE SET NULL,
    handled_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE IF NOT EXISTS message_reactions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    message_id uuid NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    emoji text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS message_reactions_unique ON message_reactions (message_id, user_id, emoji)`,
  `ALTER TABLE channels ADD COLUMN IF NOT EXISTS slow_mode_seconds integer NOT NULL DEFAULT 0`,
  `ALTER TABLE channels ADD COLUMN IF NOT EXISTS category text`,
  `ALTER TABLE channels ADD COLUMN IF NOT EXISTS visibility text NOT NULL DEFAULT 'public'`,
  `ALTER TABLE messages ADD COLUMN IF NOT EXISTS pinned_at timestamptz`,
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS welcomed_at timestamptz`,
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS bio text`,
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS pronouns text`,
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS timezone text`,
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS rules_accepted_at timestamptz`,
  `ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS rules text`,
  `ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS rules_updated_at timestamptz`,
  `ALTER TABLE messages ADD COLUMN IF NOT EXISTS system boolean NOT NULL DEFAULT false`,
  `CREATE TABLE IF NOT EXISTS roles (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id uuid NOT NULL,
    name text NOT NULL,
    label text NOT NULL,
    color text,
    rank integer NOT NULL DEFAULT 0,
    permissions text NOT NULL DEFAULT '[]',
    is_system boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS roles_ws_name_unique ON roles (workspace_id, name)`,
  `CREATE TABLE IF NOT EXISTS blocked_words (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    word text NOT NULL UNIQUE,
    created_at timestamptz NOT NULL DEFAULT now()
  )`
];

// Apply each statement independently so one failure (a column that already
// exists in an incompatible shape, a transient error) can never stop the
// statements that follow it. A partial schema was the cause of channels and
// other new columns silently going missing in production. We never fail the
// process here: the API must still start so it can serve, and the next deploy
// re-runs every statement. All statements are idempotent (IF NOT EXISTS).
let failed = 0;
try {
  for (const statement of statements) {
    try {
      await sql.unsafe(statement);
    } catch (err) {
      failed++;
      const first = statement.trim().split("\n")[0];
      console.error(`[sparrow] schema statement failed: ${first} ::`, err);
    }
  }
  if (failed === 0) console.log("[sparrow] schema is up to date");
  else console.error(`[sparrow] schema push finished with ${failed} failed statement(s); API will start anyway`);
} finally {
  await sql.end();
}
