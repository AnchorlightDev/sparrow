import { pgTable, uuid, text, timestamp, boolean, integer, primaryKey, unique, type AnyPgColumn } from "drizzle-orm/pg-core";

export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  email: text("email").notNull().unique(),            // kept in lowercase, and unique whatever the capitals
  username: text("username").unique(),               // canonical lowercase handle
  displayName: text("display_name").notNull(),       // free-form, changeable any time
  passwordHash: text("password_hash").notNull(),
  // Power over the whole app, separate from any role inside a nest.
  appRole: text("app_role").notNull().default("member"), // "member" | "warden" | "keeper"
  emailVerified: boolean("email_verified").notNull().default(false),
  mfaEnabled: boolean("mfa_enabled").notNull().default(false),
  mfaSecret: text("mfa_secret"),
  mfaEnrolledAt: timestamp("mfa_enrolled_at", { withTimezone: true }),
  mfaPendingSecret: text("mfa_pending_secret"), // for an app being added, until its first code is right
  mfaSkips: integer("mfa_skips").notNull().default(0), // times they chose to set it up later
  // App-wide: a suspended account cannot sign in, a muted one cannot post anywhere.
  // Bans and mutes inside one nest live on memberships.
  banned: boolean("banned").notNull().default(false),
  mutedUntil: timestamp("muted_until", { withTimezone: true }),
  usernameChangedAt: timestamp("username_changed_at", { withTimezone: true }),
  bio: text("bio"),
  timezone: text("timezone"),
  avatarId: uuid("avatar_id"),                       // attachments.id, kind "avatar"
  bannerId: uuid("banner_id"),                       // attachments.id, kind "banner"
  premiumUntil: timestamp("premium_until", { withTimezone: true }), // given by a keeper, up to here
  stripeCustomerId: text("stripe_customer_id"),
  paidUntil: timestamp("paid_until", { withTimezone: true }), // copied from Stripe
  paidStatus: text("paid_status"),                   // "renewing" | "ending" | "failed", null = not subscribed
  status: text("status").notNull().default("online"), // "online" | "idle" | "dnd" | "invisible"
  customStatus: text("custom_status"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
});

// A released username is locked for everyone (including the previous owner) until
// lockedUntil, to stop churn and impersonation.
export const usernameLocks = pgTable("username_locks", {
  username: text("username").primaryKey(),
  lockedUntil: timestamp("locked_until", { withTimezone: true }).notNull(),
  releasedBy: uuid("released_by").references(() => users.id, { onDelete: "set null" })
});

// A workspace is what members see as a "nest". The one with slug "main" is the
// home nest: every new account joins it, and it cannot be deleted.
export const workspaces = pgTable("workspaces", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  description: text("description"),
  iconId: uuid("icon_id").references((): AnyPgColumn => attachments.id, { onDelete: "set null" }), // kind "nest"
  // Part of Songbird: only the owner sets these two, and they show while the owner has it.
  bannerId: uuid("banner_id").references((): AnyPgColumn => attachments.id, { onDelete: "set null" }), // kind "nest-banner"
  inviteMessage: text("invite_message"),
  ownerId: uuid("owner_id").references(() => users.id, { onDelete: "set null" }),
  // Set when Aviary staff close a nest. Its members keep their place but cannot open it.
  closedAt: timestamp("closed_at", { withTimezone: true }),
  closedReason: text("closed_reason"),
  rules: text("rules"),
  rulesUpdatedAt: timestamp("rules_updated_at", { withTimezone: true }),
  automod: text("automod").notNull().default("{}"), // JSON, see AutoMod in @sparrow/shared
  approveMembers: boolean("approve_members").notNull().default(false), // staff let each person in
  categories: text("categories").notNull().default("[]"), // JSON list of names, in the order they show
  // Messages older than this never count as unread, so upgrading an existing
  // community does not mark its whole history unread.
  readTrackingSince: timestamp("read_tracking_since", { withTimezone: true }).notNull().defaultNow(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
});

export const roles = pgTable("roles", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull(),
  name: text("name").notNull(),                       // stable key, lowercase (memberships.role references this)
  label: text("label").notNull(),                     // display label
  color: text("color"),                               // hex, optional
  rank: integer("rank").notNull().default(0),         // hierarchy; higher = more powerful
  permissions: text("permissions").notNull().default("[]"), // JSON array of permission keys
  isSystem: boolean("is_system").notNull().default(false),  // admin/moderator/member cannot be deleted
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
});

export const memberships = pgTable("memberships", {
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  role: text("role").notNull().default("member"),
  // A ban keeps the row, so the person cannot come back in with a new invite.
  banned: boolean("banned").notNull().default(false),
  mutedUntil: timestamp("muted_until", { withTimezone: true }),
  rulesAcceptedAt: timestamp("rules_accepted_at", { withTimezone: true }),
  welcomedAt: timestamp("welcomed_at", { withTimezone: true }),
  notify: text("notify"), // "all" | "mentions" | "none", null = not chosen yet
  joinedAt: timestamp("joined_at", { withTimezone: true }).notNull().defaultNow()
}, (t) => ({ pk: primaryKey({ columns: [t.workspaceId, t.userId] }) }));

// Mutes of people who left a nest while muted, put back if they return.
export const leftMutes = pgTable("left_mutes", {
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  mutedUntil: timestamp("muted_until", { withTimezone: true }).notNull()
}, (t) => ({ pk: primaryKey({ columns: [t.workspaceId, t.userId] }) }));

// People waiting to be let into a nest that approves its members. One that was
// turned down is kept for a while, so asking again straight away does nothing.
export const joinRequests = pgTable("join_requests", {
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  note: text("note"), // what they said about themselves, for staff
  declinedAt: timestamp("declined_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
}, (t) => ({ pk: primaryKey({ columns: [t.workspaceId, t.userId] }) }));

export const invites = pgTable("invites", {
  code: text("code").primaryKey(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  maxUses: integer("max_uses"),
  uses: integer("uses").notNull().default(0),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
});

// App-wide settings, changed by keepers in the Aviary.
export const appSettings = pgTable("app_settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull()
});

export const channels = pgTable("channels", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  kind: text("kind").notNull().default("text"),
  slowModeSeconds: integer("slow_mode_seconds").notNull().default(0),
  category: text("category"),
  visibility: text("visibility").notNull().default("public"), // "public" | "staff" | "roles"
  viewRoles: text("view_roles").array(), // role names, when visibility is "roles"
  postRoles: text("post_roles").array(), // role names, null = the usual rule for its kind
  topic: text("topic"),
  position: integer("position").notNull().default(0),
  // Threads are channels with kind "thread" that hang off a parent channel.
  parentId: uuid("parent_id").references((): AnyPgColumn => channels.id, { onDelete: "cascade" }),
  parentMessageId: uuid("parent_message_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
});

// Something that posts without being a person. It has no account, so it can never
// sign in or hold a role. A removed one keeps its row, for the messages it wrote.
export const apps = pgTable("apps", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  pictureId: uuid("picture_id").references((): AnyPgColumn => attachments.id, { onDelete: "set null" }),
  channelId: uuid("channel_id").references((): AnyPgColumn => channels.id, { onDelete: "set null" }), // the one it posts in
  secretHash: text("secret_hash").notNull(), // the secret itself is only shown once
  mentions: boolean("mentions").notNull().default(false), // may notify people
  createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  switchedOffAt: timestamp("switched_off_at", { withTimezone: true }), // by the Aviary
  removedAt: timestamp("removed_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
});

// Someone's private link to follow a nest's events in their own calendar.
export const calendarLinks = pgTable("calendar_links", {
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  secretHash: text("secret_hash").notNull().unique(),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
}, (t) => ({ pk: primaryKey({ columns: [t.workspaceId, t.userId] }) }));

export const messages = pgTable("messages", {
  id: uuid("id").primaryKey().defaultRandom(),
  channelId: uuid("channel_id").notNull().references(() => channels.id, { onDelete: "cascade" }),
  // Written by a person or by an app: exactly one of these is set.
  authorId: uuid("author_id").references(() => users.id, { onDelete: "cascade" }),
  appId: uuid("app_id").references(() => apps.id, { onDelete: "cascade" }),
  cardTitle: text("card_title"),
  cardLink: text("card_link"),
  cardColour: text("card_colour"),
  content: text("content").notNull(),
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
  editedAt: timestamp("edited_at", { withTimezone: true }),
  pinnedAt: timestamp("pinned_at", { withTimezone: true }),
  system: boolean("system").notNull().default(false),
  replyToId: uuid("reply_to_id"),
  pingsAll: boolean("pings_all").notNull().default(false),
  // The name stays with the message, so it still makes sense once the sticker is removed.
  stickerId: uuid("sticker_id"),
  stickerName: text("sticker_name"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
});

// One row per sign-in. Deleting it signs that device out.
export const sessions = pgTable("sessions", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  device: text("device").notNull(), // "Chrome on Windows"
  deviceKey: text("device_key"),    // which of knownDevices it is, if the browser said
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull()
});

// Browsers that have fully signed in to an account before. The browser holds a
// random key and we keep its hash, so a sign-in from anywhere else stands out.
export const knownDevices = pgTable("known_devices", {
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  keyHash: text("key_hash").notNull(),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }).notNull().defaultNow()
}, (t) => ({ pk: primaryKey({ columns: [t.userId, t.keyHash] }) }));

// Devices that want notifications while Sparrow is closed. Tied to a sign-in, so
// ending that sign-in ends them too.
export const pushSubscriptions = pgTable("push_subscriptions", {
  id: uuid("id").primaryKey().defaultRandom(),
  sessionId: uuid("session_id").notNull().references(() => sessions.id, { onDelete: "cascade" }),
  endpoint: text("endpoint").notNull().unique(),
  p256dh: text("p256dh").notNull(),
  auth: text("auth").notNull(),
  ignored: uuid("ignored").array().notNull(), // people this device should stay quiet about
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
});

// People someone has blocked, on every device they use.
export const blocks = pgTable("blocks", {
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  blockedId: uuid("blocked_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
}, (t) => ({ pk: primaryKey({ columns: [t.userId, t.blockedId] }) }));

// Short-lived tokens for email verification and password reset.
export const emailTokens = pgTable("email_tokens", {
  token: text("token").primaryKey(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  type: text("type").notNull(),                         // "verify" | "reset"
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  usedAt: timestamp("used_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
});

export const mfaRecoveryCodes = pgTable("mfa_recovery_codes", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  codeHash: text("code_hash").notNull(),
  usedAt: timestamp("used_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
});

export const mfaEmailCodes = pgTable("mfa_email_codes", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  codeHash: text("code_hash").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  usedAt: timestamp("used_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
});

export const reports = pgTable("reports", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").references(() => workspaces.id, { onDelete: "set null" }),
  messageId: uuid("message_id").references(() => messages.id, { onDelete: "set null" }),
  reportedUserId: uuid("reported_user_id").references(() => users.id, { onDelete: "set null" }),
  reporterId: uuid("reporter_id").references(() => users.id, { onDelete: "set null" }), // a report outlives the account that made it
  reason: text("reason").notNull(),
  // What the message said when it was reported, so editing or deleting it hides nothing.
  snapshot: text("snapshot"),
  status: text("status").notNull().default("open"),   // "open" | "resolved"
  handledBy: uuid("handled_by").references(() => users.id, { onDelete: "set null" }),
  handledAt: timestamp("handled_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
});

// Given by nest staff for one nest, or by Aviary staff for the whole app.
export const warnings = pgTable("warnings", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  workspaceId: uuid("workspace_id").references(() => workspaces.id, { onDelete: "set null" }),
  aviary: boolean("aviary").notNull().default(false), // tells an app-wide warning from one whose nest was deleted
  issuedBy: uuid("issued_by").references(() => users.id, { onDelete: "set null" }),
  reason: text("reason").notNull(),
  acknowledgedAt: timestamp("acknowledged_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
});

export const messageReactions = pgTable("message_reactions", {
  id: uuid("id").primaryKey().defaultRandom(),
  messageId: uuid("message_id").notNull().references(() => messages.id, { onDelete: "cascade" }),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  emoji: text("emoji").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
});

export const blockedWords = pgTable("blocked_words", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").references(() => workspaces.id, { onDelete: "cascade" }), // null = every nest
  word: text("word").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
});

// Uploaded files. A row with no messageId is an upload that was never sent; the
// API clears those out after a day.
export const attachments = pgTable("attachments", {
  id: uuid("id").primaryKey().defaultRandom(),
  uploaderId: uuid("uploader_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  messageId: uuid("message_id").references(() => messages.id, { onDelete: "set null" }),
  kind: text("kind").notNull().default("file"),       // "file" | "avatar" | "banner" | "nest" | "nest-banner" | "emoji" | "sticker"
  filename: text("filename").notNull(),
  mime: text("mime").notNull(),
  size: integer("size").notNull(),
  width: integer("width"),
  height: integer("height"),
  position: integer("position").notNull().default(0), // order within its message
  hidden: boolean("hidden").notNull().default(false), // covered until someone chooses to see it
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
});

// A poll belongs to the message that asks its question.
export const polls = pgTable("polls", {
  messageId: uuid("message_id").primaryKey().references(() => messages.id, { onDelete: "cascade" }),
  options: text("options").array().notNull(),
  multiple: boolean("multiple").notNull().default(false),
  closesAt: timestamp("closes_at", { withTimezone: true }).notNull()
});
export const pollVotes = pgTable("poll_votes", {
  messageId: uuid("message_id").notNull().references(() => polls.messageId, { onDelete: "cascade" }),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  option: integer("option").notNull(), // its place in the poll's list
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
}, (t) => ({ pk: primaryKey({ columns: [t.messageId, t.userId, t.option] }) }));

export const events = pgTable("events", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  title: text("title").notNull(),
  description: text("description"),
  place: text("place"),
  startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
  endsAt: timestamp("ends_at", { withTimezone: true }),
  repeats: text("repeats"), // an EventRepeat. Only on the latest one: it is handed on to the next
  timezone: text("timezone"), // whose clock a repeating event keeps to
  createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
  remindedAt: timestamp("reminded_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
});
export const eventReplies = pgTable("event_replies", {
  eventId: uuid("event_id").notNull().references(() => events.id, { onDelete: "cascade" }),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  answer: text("answer").notNull(), // "going" | "interested" | "not_going"
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
}, (t) => ({ pk: primaryKey({ columns: [t.eventId, t.userId] }) }));

// Emojis and stickers members have uploaded to a nest.
export const nestEmojis = pgTable("nest_emojis", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  kind: text("kind").notNull(), // "emoji" | "sticker"
  name: text("name").notNull(),
  fileId: uuid("file_id").notNull().references(() => attachments.id, { onDelete: "cascade" }),
  createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
}, (t) => ({ uniq: unique().on(t.workspaceId, t.kind, t.name) }));

export const readStates = pgTable("read_states", {
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  channelId: uuid("channel_id").notNull().references(() => channels.id, { onDelete: "cascade" }),
  lastReadAt: timestamp("last_read_at", { withTimezone: true }),
  mentionCount: integer("mention_count").notNull().default(0)
}, (t) => ({ pk: primaryKey({ columns: [t.userId, t.channelId] }) }));

// What someone chose to hear about in one channel, when it differs from the nest.
export const channelNotify = pgTable("channel_notify", {
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  channelId: uuid("channel_id").notNull().references(() => channels.id, { onDelete: "cascade" }),
  level: text("level").notNull()
}, (t) => ({ pk: primaryKey({ columns: [t.channelId, t.userId] }) }));

export const auditLog = pgTable("audit_log", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").references(() => workspaces.id, { onDelete: "set null" }),
  aviary: boolean("aviary").notNull().default(false), // done with app-wide power, not a nest role
  actorId: uuid("actor_id").references(() => users.id, { onDelete: "set null" }),
  action: text("action").notNull(),
  target: text("target"),
  detail: text("detail"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
});
