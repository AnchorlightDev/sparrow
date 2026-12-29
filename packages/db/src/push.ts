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
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS mfa_skips integer NOT NULL DEFAULT 0`,
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS mfa_pending_secret text`,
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
    word text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_id uuid`,
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS banner_id uuid`,
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS premium_until timestamptz`,
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS stripe_customer_id text`,
  `CREATE UNIQUE INDEX IF NOT EXISTS users_stripe_customer ON users (stripe_customer_id)`,
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS paid_until timestamptz`,
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS paid_status text`,
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'online'`,
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS custom_status text`,
  `ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS read_tracking_since timestamptz NOT NULL DEFAULT now()`,
  `ALTER TABLE channels ADD COLUMN IF NOT EXISTS topic text`,
  `ALTER TABLE channels ADD COLUMN IF NOT EXISTS position integer NOT NULL DEFAULT 0`,
  `ALTER TABLE channels ADD COLUMN IF NOT EXISTS parent_id uuid REFERENCES channels(id) ON DELETE CASCADE`,
  `ALTER TABLE channels ADD COLUMN IF NOT EXISTS parent_message_id uuid`,
  `CREATE UNIQUE INDEX IF NOT EXISTS channels_parent_message_unique ON channels (parent_message_id)`,
  `ALTER TABLE messages ADD COLUMN IF NOT EXISTS reply_to_id uuid`,
  `ALTER TABLE messages ADD COLUMN IF NOT EXISTS pings_all boolean NOT NULL DEFAULT false`,
  `CREATE INDEX IF NOT EXISTS messages_channel_created ON messages (channel_id, created_at DESC, id DESC)`,
  `CREATE TABLE IF NOT EXISTS attachments (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    uploader_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    message_id uuid REFERENCES messages(id) ON DELETE SET NULL,
    kind text NOT NULL DEFAULT 'file',
    filename text NOT NULL,
    mime text NOT NULL,
    size integer NOT NULL,
    width integer,
    height integer,
    position integer NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  `ALTER TABLE attachments ADD COLUMN IF NOT EXISTS hidden boolean NOT NULL DEFAULT false`,
  `CREATE INDEX IF NOT EXISTS attachments_message ON attachments (message_id)`,
  `CREATE TABLE IF NOT EXISTS read_states (
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    channel_id uuid NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    last_read_at timestamptz,
    mention_count integer NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, channel_id)
  )`,
  `CREATE TABLE IF NOT EXISTS audit_log (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    actor_id uuid REFERENCES users(id) ON DELETE SET NULL,
    action text NOT NULL,
    target text,
    detail text,
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE INDEX IF NOT EXISTS audit_log_created ON audit_log (created_at DESC)`,

  // ---- nests ----
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS app_role text NOT NULL DEFAULT 'member'`,
  `ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS description text`,
  `ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS owner_id uuid REFERENCES users(id) ON DELETE SET NULL`,
  `ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS closed_at timestamptz`,
  `ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS closed_reason text`,
  `ALTER TABLE memberships ADD COLUMN IF NOT EXISTS banned boolean NOT NULL DEFAULT false`,
  `ALTER TABLE memberships ADD COLUMN IF NOT EXISTS muted_until timestamptz`,
  `ALTER TABLE memberships ADD COLUMN IF NOT EXISTS rules_accepted_at timestamptz`,
  `ALTER TABLE memberships ADD COLUMN IF NOT EXISTS welcomed_at timestamptz`,
  `ALTER TABLE memberships ADD COLUMN IF NOT EXISTS joined_at timestamptz NOT NULL DEFAULT now()`,
  `CREATE INDEX IF NOT EXISTS memberships_user ON memberships (user_id)`,
  `CREATE INDEX IF NOT EXISTS channels_workspace ON channels (workspace_id)`,
  `CREATE TABLE IF NOT EXISTS invites (
    code text PRIMARY KEY,
    workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    created_by uuid REFERENCES users(id) ON DELETE SET NULL,
    expires_at timestamptz,
    max_uses integer,
    uses integer NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE IF NOT EXISTS app_settings (key text PRIMARY KEY, value text NOT NULL)`,
  `ALTER TABLE reports ADD COLUMN IF NOT EXISTS workspace_id uuid REFERENCES workspaces(id) ON DELETE SET NULL`,
  `ALTER TABLE reports ADD COLUMN IF NOT EXISTS snapshot text`,
  `ALTER TABLE audit_log ADD COLUMN IF NOT EXISTS workspace_id uuid REFERENCES workspaces(id) ON DELETE SET NULL`,
  `ALTER TABLE audit_log ADD COLUMN IF NOT EXISTS aviary boolean NOT NULL DEFAULT false`,
  `ALTER TABLE blocked_words ADD COLUMN IF NOT EXISTS workspace_id uuid REFERENCES workspaces(id) ON DELETE CASCADE`,
  `ALTER TABLE blocked_words DROP CONSTRAINT IF EXISTS blocked_words_word_key`,
  `CREATE UNIQUE INDEX IF NOT EXISTS blocked_words_scope_unique ON blocked_words (coalesce(workspace_id, '00000000-0000-0000-0000-000000000000'::uuid), word)`,
  `CREATE TABLE IF NOT EXISTS sessions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    device text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    last_seen_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS sessions_user ON sessions (user_id)`,
  `ALTER TABLE sessions ADD COLUMN IF NOT EXISTS device_key text`,
  `CREATE TABLE IF NOT EXISTS known_devices (
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    key_hash text NOT NULL,
    last_used_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, key_hash)
  )`,
  `ALTER TABLE messages ADD COLUMN IF NOT EXISTS sticker_id uuid`,
  `ALTER TABLE messages ADD COLUMN IF NOT EXISTS sticker_name text`,
  `CREATE TABLE IF NOT EXISTS polls (
    message_id uuid PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
    options text[] NOT NULL,
    multiple boolean NOT NULL DEFAULT false,
    closes_at timestamptz NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS poll_votes (
    message_id uuid NOT NULL REFERENCES polls(message_id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    option integer NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (message_id, user_id, option)
  )`,
  `CREATE TABLE IF NOT EXISTS events (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    title text NOT NULL,
    description text,
    place text,
    starts_at timestamptz NOT NULL,
    ends_at timestamptz,
    created_by uuid REFERENCES users(id) ON DELETE SET NULL,
    cancelled_at timestamptz,
    reminded_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  `ALTER TABLE events ADD COLUMN IF NOT EXISTS repeats text`,
  `ALTER TABLE events ADD COLUMN IF NOT EXISTS timezone text`,
  `CREATE TABLE IF NOT EXISTS apps (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    name text NOT NULL,
    picture_id uuid REFERENCES attachments(id) ON DELETE SET NULL,
    channel_id uuid REFERENCES channels(id) ON DELETE SET NULL,
    secret_hash text NOT NULL,
    mentions boolean NOT NULL DEFAULT false,
    created_by uuid REFERENCES users(id) ON DELETE SET NULL,
    last_used_at timestamptz,
    switched_off_at timestamptz,
    removed_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE INDEX IF NOT EXISTS apps_nest ON apps (workspace_id)`,
  `ALTER TABLE messages ADD COLUMN IF NOT EXISTS app_id uuid REFERENCES apps(id) ON DELETE CASCADE`,
  `ALTER TABLE messages ADD COLUMN IF NOT EXISTS card_title text`,
  `ALTER TABLE messages ADD COLUMN IF NOT EXISTS card_link text`,
  `ALTER TABLE messages ADD COLUMN IF NOT EXISTS card_colour text`,
  `ALTER TABLE messages ALTER COLUMN author_id DROP NOT NULL`,
  `DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'messages_one_author' AND conrelid = 'messages'::regclass) THEN
      ALTER TABLE messages ADD CONSTRAINT messages_one_author CHECK (num_nonnulls(author_id, app_id) = 1);
    END IF;
  END $$`,
  `CREATE INDEX IF NOT EXISTS messages_app ON messages (app_id) WHERE app_id IS NOT NULL`,
  `CREATE TABLE IF NOT EXISTS calendar_links (
    workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    secret_hash text NOT NULL UNIQUE,
    last_used_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (workspace_id, user_id)
  )`,
  `CREATE INDEX IF NOT EXISTS events_nest ON events (workspace_id, starts_at)`,
  `CREATE TABLE IF NOT EXISTS event_replies (
    event_id uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    answer text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (event_id, user_id)
  )`,
  `CREATE TABLE IF NOT EXISTS nest_emojis (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    kind text NOT NULL,
    name text NOT NULL,
    file_id uuid NOT NULL REFERENCES attachments(id) ON DELETE CASCADE,
    created_by uuid REFERENCES users(id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (workspace_id, kind, name)
  )`,
  `ALTER TABLE channels ADD COLUMN IF NOT EXISTS view_roles text[]`,
  `ALTER TABLE channels ADD COLUMN IF NOT EXISTS post_roles text[]`,
  `ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS icon_id uuid REFERENCES attachments(id) ON DELETE SET NULL`,
  `ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS banner_id uuid REFERENCES attachments(id) ON DELETE SET NULL`,
  `ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS invite_message text`,
  `ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS automod text NOT NULL DEFAULT '{}'`,
  `ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS categories text NOT NULL DEFAULT '[]'`,
  `CREATE TABLE IF NOT EXISTS warnings (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    workspace_id uuid REFERENCES workspaces(id) ON DELETE SET NULL,
    aviary boolean NOT NULL DEFAULT false,
    issued_by uuid REFERENCES users(id) ON DELETE SET NULL,
    reason text NOT NULL,
    acknowledged_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE INDEX IF NOT EXISTS warnings_user ON warnings (user_id, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS push_subscriptions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    session_id uuid NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    endpoint text NOT NULL UNIQUE,
    p256dh text NOT NULL,
    auth text NOT NULL,
    ignored uuid[] NOT NULL DEFAULT '{}',
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE INDEX IF NOT EXISTS push_subscriptions_session ON push_subscriptions (session_id)`,
  `CREATE TABLE IF NOT EXISTS left_mutes (
    workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    muted_until timestamptz NOT NULL,
    PRIMARY KEY (workspace_id, user_id)
  )`,
  `ALTER TABLE memberships ADD COLUMN IF NOT EXISTS notify text`,
  `CREATE TABLE IF NOT EXISTS channel_notify (
    channel_id uuid NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    level text NOT NULL,
    PRIMARY KEY (channel_id, user_id)
  )`,
  `CREATE TABLE IF NOT EXISTS blocks (
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    blocked_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, blocked_id)
  )`,
  `ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS approve_members boolean NOT NULL DEFAULT false`,
  `CREATE TABLE IF NOT EXISTS join_requests (
    workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    note text,
    declined_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (workspace_id, user_id)
  )`,
  // Reports used to go when the person who made them deleted their account.
  `ALTER TABLE reports ALTER COLUMN reporter_id DROP NOT NULL`,
  `DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'reports_reporter_id_fkey' AND conrelid = 'reports'::regclass AND confdeltype <> 'n') THEN
      ALTER TABLE reports DROP CONSTRAINT reports_reporter_id_fkey;
      ALTER TABLE reports ADD CONSTRAINT reports_reporter_id_fkey FOREIGN KEY (reporter_id) REFERENCES users(id) ON DELETE SET NULL;
    END IF;
  END $$`,
  // Email addresses are kept in lowercase. Two accounts that differ only by
  // capitals are both left alone, and then the index is skipped until one is gone.
  `UPDATE users SET email = lower(email) WHERE email <> lower(email) AND NOT EXISTS (SELECT 1 FROM users o WHERE o.id <> users.id AND lower(o.email) = lower(users.email))`,
  `DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM users GROUP BY lower(email) HAVING count(*) > 1) THEN CREATE UNIQUE INDEX IF NOT EXISTS users_email_lower ON users (lower(email)); END IF;
  END $$`,
  // Runs once, all or nothing: everyone who was on Sparrow before nests existed
  // moves into the home nest with the role, mute and history they already had.
  // It must never run again, or people who later leave would be put back.
  // Suspended accounts stay suspended app-wide. The earliest admin becomes the
  // home nest's owner and the first keeper; other admins keep that nest only.
  // Nothing reads users.role after this.
  `DO $$
  DECLARE home uuid;
  BEGIN
    IF EXISTS (SELECT 1 FROM app_settings WHERE key = 'nests_ready') THEN RETURN; END IF;
    SELECT id INTO home FROM workspaces WHERE slug = 'main';
    IF home IS NOT NULL THEN
      INSERT INTO memberships (workspace_id, user_id, role, muted_until, rules_accepted_at, welcomed_at, joined_at)
        SELECT home, id, role, muted_until, rules_accepted_at, welcomed_at, created_at FROM users
        ON CONFLICT (workspace_id, user_id) DO UPDATE SET role = excluded.role, muted_until = excluded.muted_until,
          rules_accepted_at = excluded.rules_accepted_at, welcomed_at = excluded.welcomed_at, joined_at = excluded.joined_at;
      UPDATE users SET muted_until = NULL;
      UPDATE workspaces SET owner_id = (SELECT id FROM users WHERE role = 'admin' AND NOT banned ORDER BY created_at LIMIT 1) WHERE id = home;
      UPDATE users SET app_role = 'keeper' WHERE id = (SELECT owner_id FROM workspaces WHERE id = home);
      UPDATE reports SET workspace_id = home;
      UPDATE audit_log SET workspace_id = home;
      UPDATE blocked_words SET workspace_id = home;
      UPDATE roles SET permissions = (permissions::jsonb || '["manage_invites"]'::jsonb)::text
        WHERE workspace_id = home AND name = 'moderator' AND NOT permissions::jsonb ? 'manage_invites';
    END IF;
    INSERT INTO app_settings (key, value) VALUES ('nests_ready', '1');
  END $$`,
  // Runs once: every nest used to keep its general channel in a fixed "System"
  // category. It must not run again, as people may now use that name themselves.
  `DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM app_settings WHERE key = 'no_system_category') THEN RETURN; END IF;
    UPDATE channels SET category = NULL WHERE category = 'System';
    INSERT INTO app_settings (key, value) VALUES ('no_system_category', '1');
  END $$`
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
