import Fastify from "fastify";
import type { FastifyReply, FastifyRequest } from "fastify";
import cors from "@fastify/cors";
import { eq, and, gt, asc, desc, sql, isNotNull, isNull, ilike } from "drizzle-orm";
import { db, users, roles, messages, workspaces, channels, usernameLocks, emailTokens, mfaRecoveryCodes, mfaEmailCodes, reports, blockedWords } from "@sparrow/db";
import { signToken, verifyToken, type TokenPayload } from "@sparrow/shared/token";
import type { User } from "@sparrow/shared";
import { hasPerm, isStaff, cleanPermissions, roleKey, PERMISSION_KEYS } from "@sparrow/shared";
import { env } from "./env.js";
import { hashPassword, verifyPassword } from "./auth.js";
import { randomBytes } from "node:crypto";
import { sendMail, verificationEmail, resetEmail, mfaCodeEmail } from "./email.js";
import { generateSecret, verifyTotp, otpauthURL, sha256, recoveryCode, emailCode } from "./totp.js";

const app = Fastify({ logger: true });
await app.register(cors, { origin: true });

const WEEK = 7 * 24 * 60 * 60 * 1000;
const COOLDOWN = 30 * 24 * 60 * 60 * 1000;
const USERNAME_RE = /^[a-z0-9_]{3,20}$/;
const VERIFY_TTL = 24 * 60 * 60 * 1000;
const RESET_TTL = 60 * 60 * 1000;
const MFA_TTL = 10 * 60 * 1000;
const EMAIL_CODE_TTL = 10 * 60 * 1000;

function normalize(u: string): string {
  return (u ?? "").trim().toLowerCase();
}

function issue(user: { id: string; displayName: string; role?: string }): string {
  return signToken({ userId: user.id, displayName: user.displayName, role: user.role ?? "member", exp: Date.now() + WEEK }, env.TOKEN_SECRET);
}

function publicUser(u: { id: string; email: string; username: string | null; displayName: string; emailVerified?: boolean; role?: string }): User {
  return { id: u.id, email: u.email, username: u.username, displayName: u.displayName, emailVerified: !!u.emailVerified, role: u.role ?? "member" };
}

// Is this username free to claim? Format, not held by another user, and (unless an
// admin override) not locked from a recent release.
async function availability(uname: string, selfId?: string, adminOverride = false): Promise<{ available: boolean; reason?: string }> {
  if (!USERNAME_RE.test(uname)) return { available: false, reason: "3-20 characters: lowercase letters, numbers and underscores" };
  const holders = await db.select({ id: users.id }).from(users).where(eq(users.username, uname));
  if (holders.some((h) => h.id !== selfId)) return { available: false, reason: "that username is taken" };
  if (!adminOverride) {
    const locks = await db.select().from(usernameLocks).where(and(eq(usernameLocks.username, uname), gt(usernameLocks.lockedUntil, new Date())));
    if (locks.length) return { available: false, reason: "that username was recently released and is locked for 30 days" };
  }
  return { available: true };
}

async function createEmailToken(userId: string, type: "verify" | "reset", ttl: number): Promise<string> {
  const token = randomBytes(32).toString("hex");
  await db.insert(emailTokens).values({ token, userId, type, expiresAt: new Date(Date.now() + ttl) });
  return token;
}

async function sendVerification(user: { id: string; email: string }): Promise<void> {
  const token = await createEmailToken(user.id, "verify", VERIFY_TTL);
  const { subject, html } = verificationEmail(`${env.API_URL}/auth/verify?token=${token}`);
  await sendMail({ to: user.email, subject, html });
}

async function sendReset(user: { id: string; email: string }): Promise<void> {
  const token = await createEmailToken(user.id, "reset", RESET_TTL);
  const { subject, html } = resetEmail(`${env.APP_URL}/reset?token=${token}`);
  await sendMail({ to: user.email, subject, html });
}


function signMfaToken(user: { id: string; displayName: string }): string {
  return signToken({ userId: user.id, displayName: user.displayName, exp: Date.now() + MFA_TTL, scope: "mfa" }, env.TOKEN_SECRET);
}

async function userFromMfa(token: string) {
  const payload = verifyToken(token ?? "", env.TOKEN_SECRET);
  if (!payload || payload.scope !== "mfa") return null;
  const [u] = await db.select().from(users).where(eq(users.id, payload.userId));
  return u ?? null;
}

async function requireAuth(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  const header = req.headers.authorization;
  const token = header?.startsWith("Bearer ") ? header.slice(7) : null;
  const payload = token ? verifyToken(token, env.TOKEN_SECRET) : null;
  if (!payload || payload.scope === "mfa") {
    await reply.code(401).send({ error: "unauthorized" });
    return;
  }
  (req as FastifyRequest & { user: TokenPayload }).user = payload;
}


type Actor = TokenPayload & { perms?: string[]; rank?: number; roleName?: string };

function safeParse(json: string): string[] {
  try { const v = JSON.parse(json); return Array.isArray(v) ? v.filter((x) => typeof x === "string") : []; } catch { return []; }
}

// Resolve a role name to its permission set and rank from the roles table.
async function permsForRole(roleName: string): Promise<{ perms: string[]; rank: number }> {
  const [r] = await db.select({ permissions: roles.permissions, rank: roles.rank }).from(roles).where(eq(roles.name, roleName)).limit(1);
  if (!r) return { perms: [], rank: roleName === "admin" ? 100 : roleName === "moderator" ? 50 : 0 };
  let perms: string[] = [];
  try { const parsed = JSON.parse(r.permissions); if (Array.isArray(parsed)) perms = parsed.filter((x) => typeof x === "string"); } catch { /* keep [] */ }
  return { perms, rank: r.rank };
}

// Load the caller's live role, perms and rank from the DB and attach to req.
async function loadActor(req: FastifyRequest): Promise<Actor | null> {
  const base = (req as FastifyRequest & { user?: TokenPayload }).user;
  if (!base) return null;
  const [row] = await db.select({ role: users.role }).from(users).where(eq(users.id, base.userId));
  const roleName = row?.role ?? "member";
  const { perms, rank } = await permsForRole(roleName);
  const actor: Actor = { ...base, roleName, role: roleName, perms, rank };
  (req as FastifyRequest & { user: Actor }).user = actor;
  return actor;
}

// Gate an endpoint on a single permission key (administrator always passes).
function requirePermission(key: string) {
  return async (req: FastifyRequest, reply: FastifyReply): Promise<void> => {
    await requireAuth(req, reply);
    if (reply.sent) return;
    const actor = await loadActor(req);
    if (!actor || !hasPerm(actor.perms ?? [], key)) { await reply.code(403).send({ error: "you do not have permission to do that" }); }
  };
}

// Gate on "has any staff power" (shows moderation surfaces).
async function requireAnyStaff(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  await requireAuth(req, reply);
  if (reply.sent) return;
  const actor = await loadActor(req);
  if (!actor || !isStaff(actor.perms ?? [])) { await reply.code(403).send({ error: "staff only" }); }
}

async function requireAdmin(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  await requireAuth(req, reply);
  if (reply.sent) return;
  const actor = await loadActor(req);
  if (!actor || !hasPerm(actor.perms ?? [], "administrator")) { await reply.code(403).send({ error: "administrators only" }); }
}

async function requireStaff(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  await requireAnyStaff(req, reply);
}

async function maybePromote(user: { id: string; email: string; role: string }): Promise<void> {
  if (env.ADMIN_EMAILS.includes(user.email.toLowerCase()) && user.role !== "admin") {
    await db.update(users).set({ role: "admin" }).where(eq(users.id, user.id));
  }
}

async function requireVerified(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  await requireAuth(req, reply);
  if (reply.sent) return;
  const { user } = req as FastifyRequest & { user: TokenPayload };
  const [row] = await db.select({ v: users.emailVerified }).from(users).where(eq(users.id, user.userId));
  if (!row?.v) { await reply.code(403).send({ error: "please verify your email first" }); }
}

app.get("/health", async () => ({ ok: true, service: "api" }));

app.get("/username/available", async (req) => {
  const uname = normalize((req.query as Record<string, string>)?.u ?? "");
  return availability(uname);
});

app.post("/auth/register", async (req, reply) => {
  const { email, username, displayName, password } = (req.body ?? {}) as Record<string, string>;
  if (!email || !username || !password) return reply.code(400).send({ error: "email, username and password are required" });
  if (password.length < 8) return reply.code(400).send({ error: "password must be at least 8 characters" });
  const uname = normalize(username);
  const avail = await availability(uname);
  if (!avail.available) return reply.code(409).send({ error: avail.reason });
  const existing = await db.select().from(users).where(eq(users.email, email));
  if (existing.length) return reply.code(409).send({ error: "that email is already registered" });
  const name = (displayName ?? "").trim() || uname;
  // The very first account on a fresh Sparrow instance becomes the admin, so a
  // self-hosted owner can run their community without setting ADMIN_EMAILS.
  const firstUser = (await db.select({ id: users.id }).from(users).limit(1)).length === 0;
  const [user] = await db.insert(users).values({
    email, username: uname, displayName: name, passwordHash: hashPassword(password), usernameChangedAt: new Date(),
    role: firstUser ? "admin" : "member"
  }).returning();
  void sendVerification(user!).catch((e) => app.log.error(e));
  return { enrollRequired: true, mfaToken: signMfaToken(user!), user: publicUser(user!) };
});

app.post("/auth/login", async (req, reply) => {
  const { email, password } = (req.body ?? {}) as Record<string, string>;
  if (!email || !password) return reply.code(400).send({ error: "email and password are required" });
  const [user] = await db.select().from(users).where(eq(users.email, email));
  if (!user || !verifyPassword(password, user.passwordHash)) return reply.code(401).send({ error: "invalid email or password" });
  if (user.banned) return reply.code(403).send({ error: "this account has been suspended" });
  await maybePromote(user);
  const mfaToken = signMfaToken(user);
  if (user.mfaEnabled) return { mfaRequired: true, mfaToken, methods: ["totp", "email", "recovery"] };
  return { enrollRequired: true, mfaToken };
});

app.get("/auth/verify", async (req, reply) => {
  const token = ((req.query as Record<string, string>)?.token ?? "").trim();
  const [row] = await db.select().from(emailTokens).where(and(eq(emailTokens.token, token), eq(emailTokens.type, "verify")));
  const valid = row && !row.usedAt && row.expiresAt.getTime() > Date.now();
  if (!valid) return reply.redirect(`${env.APP_URL}/login?verify=failed`);
  await db.update(users).set({ emailVerified: true }).where(eq(users.id, row.userId));
  await db.update(emailTokens).set({ usedAt: new Date() }).where(eq(emailTokens.token, token));
  return reply.redirect(`${env.APP_URL}/login?verified=1`);
});

app.post("/auth/resend-verification", async (req) => {
  const email = ((req.body ?? {}) as Record<string, string>).email ?? "";
  const [user] = await db.select().from(users).where(eq(users.email, email));
  if (user && !user.emailVerified) void sendVerification(user).catch((e) => app.log.error(e));
  return { ok: true };
});

app.post("/auth/forgot-password", async (req) => {
  const email = ((req.body ?? {}) as Record<string, string>).email ?? "";
  const [user] = await db.select().from(users).where(eq(users.email, email));
  if (user) void sendReset(user).catch((e) => app.log.error(e));
  return { ok: true };
});

app.post("/auth/reset-password", async (req, reply) => {
  const { token, password } = (req.body ?? {}) as Record<string, string>;
  if (!token || !password) return reply.code(400).send({ error: "token and password are required" });
  if (password.length < 8) return reply.code(400).send({ error: "password must be at least 8 characters" });
  const [row] = await db.select().from(emailTokens).where(and(eq(emailTokens.token, token), eq(emailTokens.type, "reset")));
  const valid = row && !row.usedAt && row.expiresAt.getTime() > Date.now();
  if (!valid) return reply.code(400).send({ error: "this reset link is invalid or has expired" });
  await db.update(users).set({ passwordHash: hashPassword(password), emailVerified: true }).where(eq(users.id, row.userId));
  await db.update(emailTokens).set({ usedAt: new Date() }).where(eq(emailTokens.token, token));
  return { ok: true };
});

app.post("/auth/mfa/setup", async (req, reply) => {
  const { mfaToken } = (req.body ?? {}) as Record<string, string>;
  const user = await userFromMfa(mfaToken);
  if (!user) return reply.code(401).send({ error: "your session expired, please sign in again" });
  if (user.mfaEnabled) return reply.code(400).send({ error: "two-factor is already set up" });
  const secret = generateSecret();
  await db.update(users).set({ mfaSecret: secret }).where(eq(users.id, user.id));
  return { secret, otpauth: otpauthURL(user.email, secret) };
});

app.post("/auth/mfa/enable", async (req, reply) => {
  const { mfaToken, code } = (req.body ?? {}) as Record<string, string>;
  const user = await userFromMfa(mfaToken);
  if (!user) return reply.code(401).send({ error: "your session expired, please sign in again" });
  if (!user.mfaSecret) return reply.code(400).send({ error: "start setup first" });
  if (!verifyTotp(user.mfaSecret, code ?? "")) return reply.code(400).send({ error: "that code did not match, check your app and try again" });
  await db.update(users).set({ mfaEnabled: true, mfaEnrolledAt: new Date() }).where(eq(users.id, user.id));
  await db.delete(mfaRecoveryCodes).where(eq(mfaRecoveryCodes.userId, user.id));
  const codes = Array.from({ length: 10 }, () => recoveryCode());
  await db.insert(mfaRecoveryCodes).values(codes.map((c) => ({ userId: user.id, codeHash: sha256(c) })));
  return { token: issue(user), user: publicUser({ ...user, mfaEnabled: true }), recoveryCodes: codes };
});

app.post("/auth/mfa/email-code", async (req, reply) => {
  const { mfaToken } = (req.body ?? {}) as Record<string, string>;
  const user = await userFromMfa(mfaToken);
  if (!user) return reply.code(401).send({ error: "your session expired, please sign in again" });
  await db.delete(mfaEmailCodes).where(eq(mfaEmailCodes.userId, user.id));
  const code = emailCode();
  await db.insert(mfaEmailCodes).values({ userId: user.id, codeHash: sha256(code), expiresAt: new Date(Date.now() + EMAIL_CODE_TTL) });
  const { subject, html } = mfaCodeEmail(code);
  void sendMail({ to: user.email, subject, html }).catch((e) => app.log.error(e));
  return { ok: true };
});

app.post("/auth/mfa/verify", async (req, reply) => {
  const { mfaToken, method, code } = (req.body ?? {}) as Record<string, string>;
  const user = await userFromMfa(mfaToken);
  if (!user) return reply.code(401).send({ error: "your session expired, please sign in again" });
  if (!user.mfaEnabled || !user.mfaSecret) return reply.code(400).send({ error: "two-factor is not set up" });
  const value = (code ?? "").trim();
  let ok = false;
  if (method === "email") {
    const [row] = await db.select().from(mfaEmailCodes)
      .where(and(eq(mfaEmailCodes.userId, user.id), eq(mfaEmailCodes.codeHash, sha256(value.replace(/\D/g, "")))));
    ok = !!row && !row.usedAt && row.expiresAt.getTime() > Date.now();
    if (ok) await db.update(mfaEmailCodes).set({ usedAt: new Date() }).where(eq(mfaEmailCodes.id, row!.id));
  } else if (method === "recovery") {
    const [row] = await db.select().from(mfaRecoveryCodes)
      .where(and(eq(mfaRecoveryCodes.userId, user.id), eq(mfaRecoveryCodes.codeHash, sha256(value.toUpperCase()))));
    ok = !!row && !row.usedAt;
    if (ok) await db.update(mfaRecoveryCodes).set({ usedAt: new Date() }).where(eq(mfaRecoveryCodes.id, row!.id));
  } else {
    ok = verifyTotp(user.mfaSecret, value);
  }
  if (!ok) return reply.code(400).send({ error: "that code did not match" });
  return { token: issue(user), user: publicUser(user) };
});

app.get("/me", { preHandler: requireAuth }, async (req) => {
  const { user } = req as FastifyRequest & { user: TokenPayload };
  const [row] = await db.select().from(users).where(eq(users.id, user.userId));
  if (!row) return { userId: user.userId, displayName: user.displayName };
  const nextChangeAt = row.usernameChangedAt ? row.usernameChangedAt.getTime() + COOLDOWN : 0;
  const [ws] = await db.select({ rules: workspaces.rules, rulesUpdatedAt: workspaces.rulesUpdatedAt }).from(workspaces).where(eq(workspaces.slug, "main"));
  const hasRules = !!(ws?.rules && ws.rules.trim());
  const accepted = !!(row.rulesAcceptedAt && ws?.rulesUpdatedAt && row.rulesAcceptedAt.getTime() >= ws.rulesUpdatedAt.getTime());
  const { perms, rank } = await permsForRole(row.role);
  const [rdef] = await db.select({ label: roles.label, color: roles.color }).from(roles).where(eq(roles.name, row.role)).limit(1);
  return { user: publicUser(row), usernameChangeableAt: nextChangeAt > Date.now() ? new Date(nextChangeAt).toISOString() : null, profile: { bio: row.bio ?? null, pronouns: row.pronouns ?? null, timezone: row.timezone ?? null }, rules: ws?.rules ?? null, rulesRequired: hasRules && !accepted, permissions: perms, rank, roleLabel: rdef?.label ?? row.role, roleColor: rdef?.color ?? null };
});

app.get("/rules", { preHandler: requireAuth }, async () => {
  const [ws] = await db.select({ rules: workspaces.rules, rulesUpdatedAt: workspaces.rulesUpdatedAt }).from(workspaces).where(eq(workspaces.slug, "main"));
  return { rules: ws?.rules ?? null, updatedAt: ws?.rulesUpdatedAt ? ws.rulesUpdatedAt.toISOString() : null };
});

app.put("/rules", { preHandler: requirePermission("manage_rules") }, async (req) => {
  const rules = (((req.body ?? {}) as Record<string, string>).rules ?? "").trim() || null;
  const [ws] = await db.update(workspaces).set({ rules, rulesUpdatedAt: new Date() }).where(eq(workspaces.slug, "main")).returning();
  return { rules: ws?.rules ?? null, updatedAt: ws?.rulesUpdatedAt ? ws.rulesUpdatedAt.toISOString() : null };
});

app.post("/me/accept-rules", { preHandler: requireVerified }, async (req) => {
  const { user } = req as FastifyRequest & { user: TokenPayload };
  await db.update(users).set({ rulesAcceptedAt: new Date() }).where(eq(users.id, user.userId));
  return { ok: true };
});

app.patch("/me/display-name", { preHandler: requireVerified }, async (req, reply) => {
  const { user } = req as FastifyRequest & { user: TokenPayload };
  const name = ((req.body ?? {}) as Record<string, string>).displayName?.trim();
  if (!name) return reply.code(400).send({ error: "display name required" });
  const [updated] = await db.update(users).set({ displayName: name }).where(eq(users.id, user.userId)).returning();
  return { token: issue(updated!), user: publicUser(updated!) };
});

app.patch("/me/profile", { preHandler: requireVerified }, async (req, reply) => {
  const { user } = req as FastifyRequest & { user: TokenPayload };
  const body = (req.body ?? {}) as Record<string, unknown>;
  const clean = (v: unknown, max: number): string | null => (typeof v === "string" ? (v.trim().slice(0, max) || null) : null);
  const set: { bio?: string | null; pronouns?: string | null; timezone?: string | null } = {};
  if ("bio" in body) set.bio = clean(body.bio, 300);
  if ("pronouns" in body) set.pronouns = clean(body.pronouns, 40);
  if ("timezone" in body) set.timezone = clean(body.timezone, 60);
  if (Object.keys(set).length === 0) return reply.code(400).send({ error: "nothing to update" });
  const [u] = await db.update(users).set(set).where(eq(users.id, user.userId)).returning();
  return { profile: { bio: u!.bio ?? null, pronouns: u!.pronouns ?? null, timezone: u!.timezone ?? null } };
});

app.get("/users/:id", { preHandler: requireAuth }, async (req, reply) => {
  const id = (req.params as Record<string, string>).id;
  const [u] = await db.select({ id: users.id, username: users.username, displayName: users.displayName, role: users.role, bio: users.bio, pronouns: users.pronouns, timezone: users.timezone, createdAt: users.createdAt }).from(users).where(eq(users.id, id));
  if (!u) return reply.code(404).send({ error: "no such member" });
  return { profile: { id: u.id, username: u.username, displayName: u.displayName, role: u.role, bio: u.bio ?? null, pronouns: u.pronouns ?? null, timezone: u.timezone ?? null, joinedAt: u.createdAt.toISOString() } };
});

app.patch("/me/username", { preHandler: requireVerified }, async (req, reply) => {
  const { user } = req as FastifyRequest & { user: TokenPayload };
  const uname = normalize(((req.body ?? {}) as Record<string, string>).username ?? "");
  const [current] = await db.select().from(users).where(eq(users.id, user.userId));
  if (!current) return reply.code(404).send({ error: "user not found" });
  if (uname === current.username) return reply.code(400).send({ error: "that is already your username" });
  const isAdmin = current.role === "admin";

  if (!isAdmin && current.usernameChangedAt) {
    const elapsed = Date.now() - current.usernameChangedAt.getTime();
    if (elapsed < COOLDOWN) {
      const days = Math.ceil((COOLDOWN - elapsed) / (24 * 60 * 60 * 1000));
      return reply.code(429).send({ error: `You can change your username again in ${days} day${days === 1 ? "" : "s"}` });
    }
  }

  const avail = await availability(uname, current.id, isAdmin);
  if (!avail.available) return reply.code(409).send({ error: avail.reason });

  // Lock the released username for 30 days (for everyone, including this user).
  if (current.username) {
    await db.insert(usernameLocks)
      .values({ username: current.username, lockedUntil: new Date(Date.now() + COOLDOWN), releasedBy: current.id })
      .onConflictDoUpdate({ target: usernameLocks.username, set: { lockedUntil: new Date(Date.now() + COOLDOWN), releasedBy: current.id } });
  }
  // If an admin is claiming a currently-locked name, clear its lock.
  await db.delete(usernameLocks).where(eq(usernameLocks.username, uname));

  const [updated] = await db.update(users).set({ username: uname, usernameChangedAt: new Date() }).where(eq(users.id, current.id)).returning();
  return { token: issue(updated!), user: publicUser(updated!) };
});

app.get("/channels", { preHandler: requireAuth }, async (req) => {
  const user = (req as FastifyRequest & { user?: TokenPayload }).user;
  const canSeeStaff = user ? hasPerm((await permsForRole(((await db.select({ role: users.role }).from(users).where(eq(users.id, user.userId)))[0]?.role) ?? "member")).perms, "view_staff_channels") : false;
  // Resilient read: if the newer columns (category/visibility) are missing in a
  // lagging production schema, fall back to the core columns so the channel
  // list never silently goes empty. A blank sidebar is far worse than briefly
  // losing categories until the schema catches up.
  type ChRow = { id: string; name: string; kind: string; slowModeSeconds: number; category: string | null; visibility: string };
  let rows: ChRow[];
  try {
    rows = await db.select({ id: channels.id, name: channels.name, kind: channels.kind, slowModeSeconds: channels.slowModeSeconds, category: channels.category, visibility: channels.visibility }).from(channels);
  } catch (err) {
    req.log.error({ err }, "channels: full select failed, falling back to minimal columns");
    // Minimal, schema-proof read: only the oldest guaranteed columns. Anything
    // newer may be absent on a lagging DB, so default it rather than select it.
    const core = await db.select({ id: channels.id, name: channels.name, kind: channels.kind }).from(channels);
    rows = core.map((r) => ({ ...r, slowModeSeconds: 0, category: null, visibility: "public" }));
  }
  const visible = rows.filter((r) => r.visibility !== "staff" || canSeeStaff);
  return { channels: visible.map((r) => ({ id: r.id, name: r.name, kind: r.kind, slowMode: r.slowModeSeconds, category: r.category ?? null, visibility: r.visibility })) };
});

app.post("/channels", { preHandler: requireVerified }, async (req, reply) => {
  const body = (req.body ?? {}) as Record<string, string>;
  const name = body.name;
  const clean = (name ?? "").trim().toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "");
  if (!clean) return reply.code(400).send({ error: "channel name required" });
  const user = (req as FastifyRequest & { user?: TokenPayload }).user;
  const creatorPerms = user ? (await permsForRole(((await db.select({ role: users.role }).from(users).where(eq(users.id, user.userId)))[0]?.role) ?? "member")).perms : [];
  const vis = body.visibility === "staff" && hasPerm(creatorPerms, "view_staff_channels") ? "staff" : "public";
  const kind = body.kind === "announcement" ? "announcement" : "text";
  let cat = typeof body.category === "string" && body.category.trim() ? body.category.trim().slice(0, 40) : null;
  // "System" is reserved for built-in channels; don't let new channels claim it.
  if (cat && cat.toLowerCase() === "system") cat = null;
  const [ws] = await db.select().from(workspaces).where(eq(workspaces.slug, "main"));
  if (!ws) return reply.code(500).send({ error: "no workspace" });
  const existing = await db.select().from(channels).where(and(eq(channels.workspaceId, ws.id), eq(channels.name, clean)));
  if (existing.length) return reply.code(409).send({ error: "that channel already exists" });
  const [chan] = await db.insert(channels).values({ workspaceId: ws.id, name: clean, category: cat, visibility: vis, kind }).returning();
  return { channel: { id: chan!.id, name: chan!.name, kind: chan!.kind, slowMode: 0, category: chan!.category ?? null, visibility: chan!.visibility } };
});

app.post("/reports", { preHandler: requireVerified }, async (req, reply) => {
  const { user } = req as FastifyRequest & { user: TokenPayload };
  const { messageId, reportedUserId, reason } = (req.body ?? {}) as Record<string, string>;
  if (!reason || !reason.trim()) return reply.code(400).send({ error: "please say what is wrong" });
  let reported: string | null = reportedUserId ?? null;
  if (messageId && !reported) {
    const [m] = await db.select({ authorId: messages.authorId }).from(messages).where(eq(messages.id, messageId));
    reported = m?.authorId ?? null;
  }
  await db.insert(reports).values({ messageId: messageId ?? null, reportedUserId: reported, reporterId: user.userId, reason: reason.trim() });
  return { ok: true };
});

app.get("/admin/reports", { preHandler: requirePermission("view_reports") }, async () => {
  const rows = await db.select().from(reports).where(eq(reports.status, "open")).orderBy(desc(reports.createdAt));
  const out = [];
  for (const r of rows) {
    let reportedName: string | null = null, content: string | null = null, channelId: string | null = null;
    const [rep] = await db.select({ displayName: users.displayName, username: users.username }).from(users).where(eq(users.id, r.reporterId));
    const reporterName = rep ? (rep.username ?? rep.displayName) : null;
    if (r.reportedUserId) {
      const [u] = await db.select({ displayName: users.displayName, username: users.username }).from(users).where(eq(users.id, r.reportedUserId));
      reportedName = u ? (u.username ?? u.displayName) : null;
    }
    if (r.messageId) {
      const [m] = await db.select({ content: messages.content, channelId: messages.channelId, deletedAt: messages.deletedAt }).from(messages).where(eq(messages.id, r.messageId));
      if (m) { content = m.deletedAt ? "(deleted)" : m.content; channelId = m.channelId; }
    }
    out.push({ id: r.id, reason: r.reason, createdAt: r.createdAt.toISOString(), reportedUserId: r.reportedUserId, reportedName, reporterName, messageId: r.messageId, messageContent: content, channelId });
  }
  return { reports: out };
});

app.get("/admin/reports/count", { preHandler: requirePermission("view_reports") }, async () => {
  const rows = (await db.execute(sql`select count(*)::int as c from reports where status = 'open'`)) as unknown as Array<{ c: number }>;
  return { count: Number(rows[0]?.c ?? 0) };
});

app.post("/admin/reports/:id/resolve", { preHandler: requirePermission("view_reports") }, async (req) => {
  const { user } = req as FastifyRequest & { user: TokenPayload };
  const id = (req.params as Record<string, string>).id;
  await db.update(reports).set({ status: "resolved", handledBy: user.userId, handledAt: new Date() }).where(eq(reports.id, id));
  return { ok: true };
});

app.get("/admin/members", { preHandler: requireAnyStaff }, async () => {
  const rows = await db.select({ id: users.id, username: users.username, displayName: users.displayName, role: users.role, banned: users.banned, mutedUntil: users.mutedUntil, createdAt: users.createdAt }).from(users).orderBy(desc(users.createdAt));
  const defs = await db.select({ name: roles.name, label: roles.label, color: roles.color, rank: roles.rank }).from(roles);
  const byName = new Map(defs.map((d) => [d.name, d]));
  return { members: rows.map((r) => {
    const d = byName.get(r.role);
    return { ...r, roleLabel: d?.label ?? r.role, roleColor: d?.color ?? null, rank: d?.rank ?? 0, mutedUntil: r.mutedUntil ? r.mutedUntil.toISOString() : null, createdAt: r.createdAt.toISOString() };
  }) };
});

// ---- Roles & permissions ----
app.get("/roles", { preHandler: requireAuth }, async () => {
  const rows = await db.select().from(roles).orderBy(desc(roles.rank));
  return { roles: rows.map((r) => ({ id: r.id, name: r.name, label: r.label, color: r.color ?? null, rank: r.rank, permissions: safeParse(r.permissions), isSystem: r.isSystem })) };
});

app.post("/admin/roles", { preHandler: requirePermission("manage_roles") }, async (req, reply) => {
  const actor = (req as FastifyRequest & { user: Actor }).user;
  const actorRank = actor.rank ?? 0;
  const actorAdmin = hasPerm(actor.perms ?? [], "administrator");
  const body = (req.body ?? {}) as Record<string, unknown>;
  const label = String(body.label ?? "").trim();
  if (!label) return reply.code(400).send({ error: "role name is required" });
  const name = roleKey(label);
  if (!name) return reply.code(400).send({ error: "role name must contain letters or numbers" });
  const perms = cleanPermissions(body.permissions);
  if (perms.includes("administrator") && !actorAdmin) return reply.code(400).send({ error: "only an administrator can grant the administrator permission" });
  const rank = Math.max(0, Math.min(99, Math.round(Number(body.rank ?? 1) || 1)));
  if (!actorAdmin && rank >= actorRank) return reply.code(400).send({ error: "you cannot create a role at or above your own rank" });
  const color = typeof body.color === "string" && /^#[0-9a-fA-F]{6}$/.test(body.color) ? body.color : null;
  const [ws] = await db.select({ id: workspaces.id }).from(workspaces).where(eq(workspaces.slug, "main"));
  if (!ws) return reply.code(500).send({ error: "no workspace" });
  const existing = await db.select({ id: roles.id }).from(roles).where(and(eq(roles.workspaceId, ws.id), eq(roles.name, name)));
  if (existing.length) return reply.code(409).send({ error: "a role with that name already exists" });
  const [created] = await db.insert(roles).values({ workspaceId: ws.id, name, label, color, rank, permissions: JSON.stringify(perms), isSystem: false }).returning();
  return { role: { id: created!.id, name: created!.name, label: created!.label, color: created!.color ?? null, rank: created!.rank, permissions: perms, isSystem: false } };
});

app.patch("/admin/roles/:id", { preHandler: requirePermission("manage_roles") }, async (req, reply) => {
  const id = (req.params as Record<string, string>).id;
  const actor = (req as FastifyRequest & { user: Actor }).user;
  const actorRank = actor.rank ?? 0;
  const actorAdmin = hasPerm(actor.perms ?? [], "administrator");
  const [role] = await db.select().from(roles).where(eq(roles.id, id));
  if (!role) return reply.code(404).send({ error: "no such role" });
  if (!actorAdmin && role.rank >= actorRank) return reply.code(400).send({ error: "you cannot edit a role at or above your own rank" });
  const body = (req.body ?? {}) as Record<string, unknown>;
  const patch: Record<string, unknown> = {};
  if (typeof body.label === "string" && body.label.trim() && !role.isSystem) patch.label = body.label.trim();
  if (typeof body.color === "string" && /^#[0-9a-fA-F]{6}$/.test(body.color)) patch.color = body.color;
  if (body.color === null) patch.color = null;
  if (body.permissions !== undefined) {
    const perms = cleanPermissions(body.permissions);
    const hadAdmin = safeParse(role.permissions).includes("administrator");
    if (perms.includes("administrator") && !hadAdmin && !actorAdmin) return reply.code(400).send({ error: "only an administrator can grant the administrator permission" });
    patch.permissions = JSON.stringify(perms);
  }
  if (body.rank !== undefined && !role.isSystem) {
    const rank = Math.max(0, Math.min(99, Math.round(Number(body.rank) || 0)));
    if (!actorAdmin && rank >= actorRank) return reply.code(400).send({ error: "you cannot set a rank at or above your own" });
    patch.rank = rank;
  }
  if (!Object.keys(patch).length) return { ok: true };
  await db.update(roles).set(patch).where(eq(roles.id, id));
  const [updated] = await db.select().from(roles).where(eq(roles.id, id));
  return { role: { id: updated!.id, name: updated!.name, label: updated!.label, color: updated!.color ?? null, rank: updated!.rank, permissions: safeParse(updated!.permissions), isSystem: updated!.isSystem } };
});

app.delete("/admin/roles/:id", { preHandler: requirePermission("manage_roles") }, async (req, reply) => {
  const id = (req.params as Record<string, string>).id;
  const actor = (req as FastifyRequest & { user: Actor }).user;
  const actorRank = actor.rank ?? 0;
  const actorAdmin = hasPerm(actor.perms ?? [], "administrator");
  const [role] = await db.select().from(roles).where(eq(roles.id, id));
  if (!role) return reply.code(404).send({ error: "no such role" });
  if (role.isSystem) return reply.code(400).send({ error: "built-in roles cannot be deleted" });
  if (!actorAdmin && role.rank >= actorRank) return reply.code(400).send({ error: "you cannot delete a role at or above your own rank" });
  // Move anyone holding this role back to member.
  await db.update(users).set({ role: "member" }).where(eq(users.role, role.name));
  await db.delete(roles).where(eq(roles.id, id));
  return { ok: true };
});

async function guardTarget(id: string, reply: FastifyReply, actorRank: number): Promise<boolean> {
  const [t] = await db.select({ role: users.role }).from(users).where(eq(users.id, id));
  if (!t) { await reply.code(404).send({ error: "no such member" }); return false; }
  const { perms: tperms, rank: trank } = await permsForRole(t.role);
  if (hasPerm(tperms, "administrator")) { await reply.code(400).send({ error: "you cannot moderate an administrator" }); return false; }
  if (trank >= actorRank) { await reply.code(400).send({ error: "you cannot moderate someone at or above your own rank" }); return false; }
  return true;
}

app.post("/admin/members/:id/mute", { preHandler: requirePermission("mute_members") }, async (req, reply) => {
  const id = (req.params as Record<string, string>).id;
  const actor = (req as FastifyRequest & { user: TokenPayload }).user;
  if (!(await guardTarget(id, reply, (actor as { rank?: number }).rank ?? 0))) return;
  const minutes = Math.max(1, Number(((req.body ?? {}) as Record<string, unknown>).minutes ?? 60));
  const until = new Date(Date.now() + minutes * 60 * 1000);
  await db.update(users).set({ mutedUntil: until }).where(eq(users.id, id));
  return { ok: true, mutedUntil: until.toISOString() };
});

app.post("/admin/members/:id/unmute", { preHandler: requirePermission("mute_members") }, async (req) => {
  const id = (req.params as Record<string, string>).id;
  await db.update(users).set({ mutedUntil: null }).where(eq(users.id, id));
  return { ok: true };
});

app.post("/admin/members/:id/ban", { preHandler: requirePermission("ban_members") }, async (req, reply) => {
  const id = (req.params as Record<string, string>).id;
  const actor = (req as FastifyRequest & { user: TokenPayload }).user;
  if (!(await guardTarget(id, reply, (actor as { rank?: number }).rank ?? 0))) return;
  await db.update(users).set({ banned: true }).where(eq(users.id, id));
  return { ok: true };
});

app.post("/admin/members/:id/unban", { preHandler: requirePermission("ban_members") }, async (req) => {
  const id = (req.params as Record<string, string>).id;
  await db.update(users).set({ banned: false }).where(eq(users.id, id));
  return { ok: true };
});

app.post("/admin/members/:id/role", { preHandler: requirePermission("manage_roles") }, async (req, reply) => {
  const id = (req.params as Record<string, string>).id;
  const actor = (req as FastifyRequest & { user: Actor }).user;
  const actorRank = actor.rank ?? 0;
  const actorAdmin = hasPerm(actor.perms ?? [], "administrator");
  const roleName = (((req.body ?? {}) as Record<string, string>).role ?? "").trim().toLowerCase();
  const [target] = await db.select({ role: users.role }).from(users).where(eq(users.id, id));
  if (!target) return reply.code(404).send({ error: "no such member" });
  const cur = await permsForRole(target.role);
  // Can't change someone who outranks or matches you (unless you are an admin above them).
  if (!actorAdmin && cur.rank >= actorRank) return reply.code(400).send({ error: "you cannot change the role of someone at or above your own rank" });
  if (hasPerm(cur.perms, "administrator") && !actorAdmin) return reply.code(400).send({ error: "you cannot change an administrator's role" });
  const [newRole] = await db.select({ name: roles.name, rank: roles.rank, permissions: roles.permissions }).from(roles).where(eq(roles.name, roleName)).limit(1);
  if (!newRole) return reply.code(400).send({ error: "no such role" });
  let newPerms: string[] = [];
  try { newPerms = JSON.parse(newRole.permissions); } catch { /* [] */ }
  // Can't hand out a role at or above your own rank, or an administrator role, unless you are an admin.
  if (!actorAdmin && newRole.rank >= actorRank) return reply.code(400).send({ error: "you cannot assign a role at or above your own rank" });
  if (hasPerm(newPerms, "administrator") && !actorAdmin) return reply.code(400).send({ error: "only an administrator can assign the administrator permission" });
  await db.update(users).set({ role: newRole.name }).where(eq(users.id, id));
  return { ok: true, role: newRole.name };
});

app.patch("/channels/:id", { preHandler: requirePermission("manage_channels") }, async (req, reply) => {
  const id = (req.params as Record<string, string>).id;
  const body = (req.body ?? {}) as Record<string, unknown>;
  const set: { name?: string; slowModeSeconds?: number; kind?: string; category?: string | null; visibility?: string } = {};
  if (typeof body.name === "string" && body.name.trim()) {
    const clean = body.name.trim().toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "");
    if (!clean) return reply.code(400).send({ error: "channel name required" });
    set.name = clean;
  }
  if (body.slowModeSeconds !== undefined) set.slowModeSeconds = Math.max(0, Math.floor(Number(body.slowModeSeconds) || 0));
  if (body.kind === "text" || body.kind === "announcement") set.kind = body.kind;
  if ("category" in body) set.category = (typeof body.category === "string" && body.category.trim()) ? body.category.trim().slice(0, 40) : null;
  if (body.visibility === "public" || body.visibility === "staff") set.visibility = body.visibility;
  if (Object.keys(set).length === 0) return reply.code(400).send({ error: "nothing to update" });
  const [updated] = await db.update(channels).set(set).where(eq(channels.id, id)).returning();
  if (!updated) return reply.code(404).send({ error: "no such channel" });
  return { channel: { id: updated.id, name: updated.name, kind: updated.kind, slowMode: updated.slowModeSeconds, category: updated.category ?? null, visibility: updated.visibility } };
});

app.get("/members", { preHandler: requireVerified }, async () => {
  const rows = await db.select({ id: users.id, displayName: users.displayName, username: users.username }).from(users).orderBy(users.displayName);
  return { members: rows };
});

app.get("/search", { preHandler: requireVerified }, async (req) => {
  const q = ((req.query as Record<string, string>)?.q ?? "").trim();
  if (q.length < 2) return { results: [] };
  const like = `%${q.replace(/[\\%_]/g, "\\$&")}%`;
  const rows = await db.select({ id: messages.id, channelId: messages.channelId, channelName: channels.name, authorName: users.displayName, content: messages.content, createdAt: messages.createdAt })
    .from(messages)
    .innerJoin(users, eq(messages.authorId, users.id))
    .innerJoin(channels, eq(messages.channelId, channels.id))
    .where(and(ilike(messages.content, like), isNull(messages.deletedAt)))
    .orderBy(desc(messages.createdAt))
    .limit(50);
  return { results: rows.map((r) => ({ id: r.id, channelId: r.channelId, channelName: r.channelName, authorName: r.authorName, content: r.content, createdAt: r.createdAt.toISOString() })) };
});

app.get("/channels/:id/pins", { preHandler: requireAuth }, async (req) => {
  const id = (req.params as Record<string, string>).id;
  const rows = await db.select({ id: messages.id, content: messages.content, createdAt: messages.createdAt, pinnedAt: messages.pinnedAt, authorName: users.displayName })
    .from(messages).innerJoin(users, eq(messages.authorId, users.id))
    .where(and(eq(messages.channelId, id), isNotNull(messages.pinnedAt)))
    .orderBy(desc(messages.pinnedAt));
  return { pins: rows.map((r) => ({ id: r.id, content: r.content, authorName: r.authorName, createdAt: r.createdAt.toISOString() })) };
});

app.get("/admin/words", { preHandler: requirePermission("manage_words") }, async () => {
  const rows = await db.select().from(blockedWords).orderBy(blockedWords.word);
  return { words: rows.map((r) => ({ id: r.id, word: r.word })) };
});

app.post("/admin/words", { preHandler: requirePermission("manage_words") }, async (req, reply) => {
  const word = (((req.body ?? {}) as Record<string, string>).word ?? "").trim().toLowerCase();
  if (!word) return reply.code(400).send({ error: "word required" });
  await db.insert(blockedWords).values({ word }).onConflictDoNothing();
  return { ok: true };
});

app.delete("/admin/words/:id", { preHandler: requirePermission("manage_words") }, async (req) => {
  const id = (req.params as Record<string, string>).id;
  await db.delete(blockedWords).where(eq(blockedWords.id, id));
  return { ok: true };
});

app.delete("/channels/:id", { preHandler: requirePermission("manage_channels") }, async (req, reply) => {
  const id = (req.params as Record<string, string>).id;
  const [ch] = await db.select().from(channels).where(eq(channels.id, id));
  if (!ch) return reply.code(404).send({ error: "no such channel" });
  if (ch.name === "general") return reply.code(400).send({ error: "the general channel cannot be deleted" });
  await db.delete(channels).where(eq(channels.id, id));
  return { ok: true };
});

app.get("/admin/stats", { preHandler: requirePermission("view_analytics") }, async () => {
  const members = (await db.execute(sql`select count(*)::int as c from users`)) as unknown as Array<{ c: number }>;
  const msgs = (await db.execute(sql`select count(*)::int as c from messages where deleted_at is null`)) as unknown as Array<{ c: number }>;
  const chans = (await db.execute(sql`select count(*)::int as c from channels`)) as unknown as Array<{ c: number }>;
  const bannedRows = (await db.execute(sql`select count(*)::int as c from users where banned = true`)) as unknown as Array<{ c: number }>;
  const perChannel = (await db.execute(sql`select c.name as name, count(m.id)::int as count from channels c left join messages m on m.channel_id = c.id and m.deleted_at is null group by c.id, c.name order by count desc`)) as unknown as Array<{ name: string; count: number }>;
  const perDay = (await db.execute(sql`select to_char(date_trunc('day', created_at), 'YYYY-MM-DD') as day, count(*)::int as count from messages where deleted_at is null and created_at >= current_date - interval '13 day' group by 1 order by 1`)) as unknown as Array<{ day: string; count: number }>;
  const joins = (await db.execute(sql`select to_char(date_trunc('day', created_at), 'YYYY-MM-DD') as day, count(*)::int as count from users where created_at >= current_date - interval '13 day' group by 1 order by 1`)) as unknown as Array<{ day: string; count: number }>;
  return {
    members: Number(members[0]?.c ?? 0),
    messages: Number(msgs[0]?.c ?? 0),
    channels: Number(chans[0]?.c ?? 0),
    banned: Number(bannedRows[0]?.c ?? 0),
    perChannel: perChannel.map((r) => ({ name: r.name, count: Number(r.count) })),
    messagesPerDay: perDay.map((r) => ({ day: r.day, count: Number(r.count) })),
    joinsPerDay: joins.map((r) => ({ day: r.day, count: Number(r.count) }))
  };
});

async function bootstrap() {
  await db.insert(workspaces).values({ name: "Sparrow", slug: "main" }).onConflictDoNothing();
  const [ws] = await db.select().from(workspaces).where(eq(workspaces.slug, "main"));
  if (!ws) throw new Error("failed to create default workspace");
  const existing = await db.select().from(channels).where(and(eq(channels.workspaceId, ws.id), eq(channels.name, "general")));
  if (!existing.length) {
    await db.insert(channels).values({ workspaceId: ws.id, name: "general", category: "System" });
  } else if (!existing[0]!.category) {
    // Backfill: group the default channel under the built-in System category.
    try { await db.update(channels).set({ category: "System" }).where(eq(channels.id, existing[0]!.id)); } catch { /* column may lag; harmless */ }
  }
  // Seed the built-in roles (idempotent). These define what admin/moderator/
  // member mean in terms of permissions; custom roles are added on top.
  const systemRoles = [
    { name: "admin", label: "Admin", color: "#B5CF72", rank: 100, permissions: JSON.stringify(["administrator"]) },
    { name: "moderator", label: "Moderator", color: "#6EA8FF", rank: 50, permissions: JSON.stringify(["manage_channels", "manage_messages", "mute_members", "ban_members", "view_reports", "view_staff_channels"]) },
    { name: "member", label: "Member", color: null, rank: 0, permissions: JSON.stringify([]) }
  ];
  for (const r of systemRoles) {
    await db.insert(roles).values({ workspaceId: ws.id, name: r.name, label: r.label, color: r.color, rank: r.rank, permissions: r.permissions, isSystem: true }).onConflictDoNothing();
  }

  // Ensure the instance always has an owner. If no admin exists yet (e.g. the
  // owner registered before first-user-admin existed), promote the earliest
  // account. Idempotent: does nothing once any admin is present.
  const admin = await db.select({ id: users.id }).from(users).where(eq(users.role, "admin")).limit(1);
  if (!admin.length) {
    const [oldest] = await db.select({ id: users.id }).from(users).orderBy(asc(users.createdAt)).limit(1);
    if (oldest) await db.update(users).set({ role: "admin" }).where(eq(users.id, oldest.id));
  }
}

export { app, bootstrap };

if (process.env.SPARROW_SKIP_LISTEN !== "1") {
  try {
    await bootstrap();
    await app.listen({ port: env.API_PORT, host: "0.0.0.0" });
  } catch (err) {
    app.log.error(err);
    process.exit(1);
  }
}
