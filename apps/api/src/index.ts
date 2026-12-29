import Fastify from "fastify";
import type { FastifyReply, FastifyRequest } from "fastify";
import cors from "@fastify/cors";
import { eq, and, gt, asc, desc, isNull, lt, sql } from "drizzle-orm";
import {
  db, apps, users, roles, messages, workspaces, channels, memberships, usernameLocks, emailTokens, mfaRecoveryCodes, reports, blockedWords,
  accessTo, loadAccess, parsePerms, publish
} from "@sparrow/db";
import { signToken, verifyToken, fileUrl } from "@sparrow/shared/token";
import type { User } from "@sparrow/shared";
import { hasPerm, canViewChannel, cleanAutoMod, cleanPermissions, isAviaryStaff, moveRole, roleKey, sortRoles, stickerLabel, MAX_BLOCKED_WORD, MAX_DISPLAY_NAME, MAX_ROLE_NAME, MAX_RULES, RESERVED_USERNAMES } from "@sparrow/shared";
import { loggerOptions, quietNotFound } from "./log.js";
import { UUID, accessOf, appRoleOf, audit, body, cleanText, dropMember, guardTarget, homeNest, loadNest, nameOf, requireAnyStaff, requireAuth, requireMember, requirePermission, requireVerified, userId, isPremium, premiumEnds } from "./access.js";
import { registerAviary } from "./aviary.js";
import { registerBilling } from "./billing.js";
import { registerCategories } from "./categories.js";
import { registerCommunity } from "./community.js";
import { registerEmojis } from "./emojis.js";
import { registerEvents } from "./events.js";
import { ensureHomeNest, registerNests } from "./nests.js";
import { registerRequests } from "./requests.js";
import { endAllSessions, registerSessions, renewSession, startSession } from "./sessions.js";
import { limiter } from "./limits.js";
import { passwordTry, resetDevices } from "./devices.js";
import { registerWarnings } from "./warnings.js";
import { registerPush } from "./push.js";
import { registerBlocks } from "./blocks.js";
import { registerApps } from "./apps.js";
import { registerCalendar } from "./calendar.js";
import { registerExport } from "./export.js";
import { codeTries, emailsSent, newRecoveryCodes, registerSecurity, sendEmailCode, spendEmailCode } from "./security.js";
import { env } from "./env.js";
import { hashPassword, verifyPassword } from "./auth.js";
import { randomBytes } from "node:crypto";
import { sendMail, verificationEmail, resetEmail } from "./email.js";
import { generateSecret, verifyTotp, otpauthURL, sha256 } from "./totp.js";

const app = Fastify({ logger: loggerOptions });
quietNotFound(app);
await app.register(cors, { origin: true });

const COOLDOWN = 30 * 24 * 60 * 60 * 1000;
const USERNAME_RE = /^[a-z0-9_]{3,20}$/;
const VERIFY_TTL = 24 * 60 * 60 * 1000;
const RESET_TTL = 60 * 60 * 1000;
const MFA_TTL = 30 * 60 * 1000;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const reportsMade = limiter(10, 60 * 60 * 1000);
const MFA_SKIPS = 3; // how many times setting up two-factor can be put off

// A field as text. Anything that is not text counts as left out.
const text = (req: FastifyRequest, key: string): string => { const v = body(req)[key]; return typeof v === "string" ? v : ""; };
const emailIn = (req: FastifyRequest) => text(req, "email").trim().toLowerCase();
const isTaken = (err: unknown) => (err as { code?: string }).code === "23505"; // a unique value someone else has just claimed

function normalize(u: string): string {
  return (u ?? "").trim().toLowerCase();
}

function publicUser(u: { id: string; email: string; username: string | null; displayName: string; emailVerified?: boolean; appRole?: string }): User {
  return { id: u.id, email: u.email, username: u.username, displayName: u.displayName, emailVerified: !!u.emailVerified, appRole: u.appRole ?? "member" };
}

// Is this username free to claim? Format, not held by another user, and (unless an
// admin override) not locked from a recent release.
async function availability(uname: string, selfId?: string, adminOverride = false): Promise<{ available: boolean; reason?: string }> {
  if (RESERVED_USERNAMES.includes(uname)) return { available: false, reason: "that username is reserved" };
  if (!USERNAME_RE.test(uname)) return { available: false, reason: "3-20 characters: lowercase letters, numbers and underscores" };
  const holders = await db.select({ id: users.id }).from(users).where(eq(users.username, uname));
  if (holders.some((h) => h.id !== selfId)) return { available: false, reason: "that username is taken" };
  if (!adminOverride) {
    const locks = await db.select().from(usernameLocks).where(and(eq(usernameLocks.username, uname), gt(usernameLocks.lockedUntil, new Date())));
    if (locks.length) return { available: false, reason: "that username was recently released and is locked for 30 days" };
  }
  return { available: true };
}

// Capitals do not matter. Accounts from before that was so may differ only by
// them, and then the one that has proven its address is the one meant.
async function accountByEmail(email: string) {
  const rows = email ? await db.select().from(users).where(sql`lower(${users.email}) = ${email}`).orderBy(desc(users.emailVerified), asc(users.createdAt)) : [];
  return rows[0];
}

async function createEmailToken(userId: string, type: "verify" | "reset", ttl: number): Promise<string> {
  const token = randomBytes(32).toString("hex");
  await db.insert(emailTokens).values({ token, userId, type, expiresAt: new Date(Date.now() + ttl) });
  return token;
}

async function sendVerification(user: { id: string; email: string; username: string | null }): Promise<void> {
  if (!emailsSent.allow(`verify:${user.id}`)) return;
  const token = await createEmailToken(user.id, "verify", VERIFY_TTL);
  const { subject, html } = verificationEmail(`${env.APP_URL}/verify?token=${token}`, user.username ?? "");
  await sendMail({ to: user.email, subject, html });
}

async function sendReset(user: { id: string; email: string }): Promise<void> {
  if (!emailsSent.allow(`reset:${user.id}`)) return;
  const token = await createEmailToken(user.id, "reset", RESET_TTL);
  const { subject, html } = resetEmail(`${env.APP_URL}/reset?token=${token}`);
  await sendMail({ to: user.email, subject, html });
}


// Ties a half-finished sign-in to the password it used, so a reset cancels it.
const passwordMark = (user: { passwordHash: string }) => sha256(`${env.TOKEN_SECRET}:${user.passwordHash}`);

// People who run the app can reach every nest, so they cannot put it off.
const skipsLeft = (u: { appRole: string; mfaSkips: number }) => (isAviaryStaff(u.appRole) ? 0 : Math.max(0, MFA_SKIPS - u.mfaSkips));

function signMfaToken(user: { id: string; displayName: string; passwordHash: string }): string {
  return signToken({ userId: user.id, displayName: user.displayName, exp: Date.now() + MFA_TTL, scope: "mfa", pw: passwordMark(user) }, env.TOKEN_SECRET);
}

async function userFromMfa(req: FastifyRequest) {
  const payload = verifyToken(text(req, "mfaToken"), env.TOKEN_SECRET);
  if (!payload || payload.scope !== "mfa") return null;
  const [u] = await db.select().from(users).where(eq(users.id, payload.userId));
  return u && payload.pw === passwordMark(u) ? u : null;
}

const memberRow = (workspaceId: string, id: string) => and(eq(memberships.workspaceId, workspaceId), eq(memberships.userId, id));

// People listed in ADMIN_EMAILS run this Sparrow: keepers in the Aviary and
// admins of the home nest. Only once the address is proven to be theirs, and they
// have just signed in with a second step.
async function maybePromote(user: typeof users.$inferSelect): Promise<typeof users.$inferSelect> {
  if (!user.emailVerified || !env.ADMIN_EMAILS.includes(user.email.toLowerCase()) || user.appRole === "keeper") return user;
  await db.update(users).set({ appRole: "keeper" }).where(eq(users.id, user.id));
  const home = await homeNest();
  if (home) await db.insert(memberships).values({ workspaceId: home.id, userId: user.id, role: "admin" }).onConflictDoUpdate({ target: [memberships.workspaceId, memberships.userId], set: { role: "admin" } });
  return { ...user, appRole: "keeper" };
}

app.get("/health", async () => ({ ok: true, service: "api" }));

app.get("/username/available", async (req) => {
  const uname = normalize(String((req.query as Record<string, unknown>)?.u ?? ""));
  return availability(uname);
});

app.post("/auth/register", async (req, reply) => {
  const email = emailIn(req), username = text(req, "username"), password = text(req, "password");
  if (!email || !username || !password) return reply.code(400).send({ error: "email, username and password are required" });
  if (email.length > 254 || !EMAIL_RE.test(email)) return reply.code(400).send({ error: "that does not look like an email address" });
  if (password.length < 8) return reply.code(400).send({ error: "password must be at least 8 characters" });
  const uname = normalize(username);
  const avail = await availability(uname);
  if (!avail.available) return reply.code(409).send({ error: avail.reason });
  if (await accountByEmail(email)) return reply.code(409).send({ error: "that email is already registered" });
  const name = cleanText(body(req).displayName, MAX_DISPLAY_NAME) ?? uname;
  // The very first account on a fresh Sparrow owns the home nest and becomes the
  // first keeper, so nobody has to set ADMIN_EMAILS.
  const firstUser = (await db.select({ id: users.id }).from(users).limit(1)).length === 0;
  const [user] = await db.insert(users).values({
    email, username: uname, displayName: name, passwordHash: hashPassword(password), usernameChangedAt: new Date(),
    appRole: firstUser ? "keeper" : "member"
  }).returning().catch((err: unknown) => { if (isTaken(err)) return []; throw err; });
  if (!user) return reply.code(409).send({ error: "that email or username is already registered" });
  const home = await homeNest() ?? await ensureHomeNest();
  await db.insert(memberships).values({ workspaceId: home.id, userId: user.id, role: firstUser ? "admin" : "member" });
  if (firstUser) await db.update(workspaces).set({ ownerId: user.id }).where(eq(workspaces.id, home.id));
  void sendVerification(user).catch((e) => app.log.error(e));
  return { enrollRequired: true, laterLeft: skipsLeft(user), mfaToken: signMfaToken(user), user: publicUser(user) };
});

app.post("/auth/login", async (req, reply) => {
  const email = emailIn(req), password = text(req, "password");
  if (!email || !password) return reply.code(400).send({ error: "email and password are required" });
  const user = await accountByEmail(email);
  // Counted the same whether or not there is such an account, so it gives nothing away.
  const right = await passwordTry(req, email, user?.id);
  if (!right) return reply.code(429).send({ error: "too many wrong passwords. Wait 15 minutes and try again, or reset your password" });
  if (!user || !verifyPassword(password, user.passwordHash)) return reply.code(401).send({ error: "invalid email or password" });
  right();
  if (user.banned) return reply.code(403).send({ error: "this account has been suspended" });
  const mfaToken = signMfaToken(user);
  if (user.mfaEnabled) return { mfaRequired: true, mfaToken, methods: [...(user.mfaSecret ? ["totp"] : []), "email", "recovery"] };
  return { enrollRequired: true, laterLeft: skipsLeft(user), mfaToken };
});

// Spends an emailed link and says whose it was. One step, so it cannot be used twice.
async function spendEmailToken(token: string, type: "verify" | "reset"): Promise<string | null> {
  const [row] = await db.update(emailTokens).set({ usedAt: new Date() })
    .where(and(eq(emailTokens.token, token), eq(emailTokens.type, type), isNull(emailTokens.usedAt), gt(emailTokens.expiresAt, new Date()))).returning();
  return row?.userId ?? null;
}

// Mail scanners open links by themselves, and that must not confirm anything. A
// person presses the button on the page this leads to. Emails now link straight
// there; this is for ones already sent.
app.get("/auth/verify", async (req, reply) => reply.redirect(`${env.APP_URL}/verify?token=${encodeURIComponent(String((req.query as Record<string, unknown>)?.token ?? ""))}`));

app.post("/auth/verify", async (req, reply) => {
  const who = await spendEmailToken(text(req, "token").trim(), "verify");
  if (!who) return reply.code(400).send({ error: "this link is invalid or has expired. Log in and we can send you a new one" });
  await db.update(users).set({ emailVerified: true }).where(eq(users.id, who));
  return { ok: true };
});

app.post("/auth/resend-verification", async (req) => {
  const user = await accountByEmail(emailIn(req));
  if (user && !user.emailVerified) void sendVerification(user).catch((e) => app.log.error(e));
  return { ok: true };
});

app.post("/auth/forgot-password", async (req) => {
  const user = await accountByEmail(emailIn(req));
  if (user) void sendReset(user).catch((e) => app.log.error(e));
  return { ok: true };
});

app.post("/auth/reset-password", async (req, reply) => {
  const token = text(req, "token"), password = text(req, "password");
  if (!token || !password) return reply.code(400).send({ error: "token and password are required" });
  if (password.length < 8) return reply.code(400).send({ error: "password must be at least 8 characters" });
  const who = await spendEmailToken(token, "reset");
  if (!who) return reply.code(400).send({ error: "this reset link is invalid or has expired" });
  const [user] = await db.update(users).set({ passwordHash: hashPassword(password), emailVerified: true }).where(eq(users.id, who)).returning();
  // Spend every reset link they have, and sign out everyone who was using the account.
  await db.update(emailTokens).set({ usedAt: new Date() }).where(and(eq(emailTokens.userId, who), eq(emailTokens.type, "reset")));
  await endAllSessions(who);
  if (user) await resetDevices(req, user);
  return { ok: true };
});

app.post("/auth/mfa/setup", async (req, reply) => {
  const user = await userFromMfa(req);
  if (!user) return reply.code(401).send({ error: "your session expired. Please sign in again" });
  if (user.mfaEnabled) return reply.code(400).send({ error: "two-factor is already set up" });
  const secret = generateSecret();
  await db.update(users).set({ mfaSecret: secret }).where(eq(users.id, user.id));
  return { secret, otpauth: otpauthURL(user.email, secret) };
});

app.post("/auth/mfa/enable", async (req, reply) => {
  const user = await userFromMfa(req);
  if (!user) return reply.code(401).send({ error: "your session expired. Please sign in again" });
  // Otherwise this would be a second way in, and would hand out new recovery codes.
  if (user.mfaEnabled) return reply.code(400).send({ error: "two-factor is already set up" });
  const byEmail = text(req, "method") === "email";
  if (!byEmail && !user.mfaSecret) return reply.code(400).send({ error: "start setup first" });
  if (!codeTries.allow(user.id)) return reply.code(429).send({ error: "too many wrong codes. Wait 15 minutes and try again" });
  if (!(byEmail ? await spendEmailCode(user.id, text(req, "code")) : verifyTotp(user.mfaSecret!, text(req, "code")))) {
    return reply.code(400).send({ error: byEmail ? "that code did not match. Use the newest email we sent you" : "that code did not match. Check your app and try again" });
  }
  codeTries.clear(user.id);
  // An emailed code also shows the address is theirs. A key made for an app they
  // did not finish adding is dropped, so it can never be used to sign in.
  const [ready] = await db.update(users).set({ mfaEnabled: true, mfaEnrolledAt: new Date(), ...(byEmail ? { mfaSecret: null, emailVerified: true } : {}) }).where(eq(users.id, user.id)).returning();
  if (!ready) return reply.code(401).send({ error: "your session expired. Please sign in again" });
  const codes = await newRecoveryCodes(user.id);
  return { token: await startSession(req, user), user: publicUser(await maybePromote(ready)), recoveryCodes: codes };
});

// Sign in now and set up two-factor another time, up to MFA_SKIPS times.
app.post("/auth/mfa/later", async (req, reply) => {
  const user = await userFromMfa(req);
  if (!user) return reply.code(401).send({ error: "your session expired. Please sign in again" });
  if (user.mfaEnabled) return reply.code(400).send({ error: "two-factor is already set up" });
  // Counted in the same step that checks it, so two quick presses cannot slip past.
  const [ok] = isAviaryStaff(user.appRole) ? [] : await db.update(users).set({ mfaSkips: sql`${users.mfaSkips} + 1` })
    .where(and(eq(users.id, user.id), eq(users.mfaEnabled, false), lt(users.mfaSkips, MFA_SKIPS))).returning({ id: users.id });
  if (!ok) return reply.code(403).send({ error: "it is time to set this up. You need it to log in from now on" });
  return { token: await startSession(req, user), user: publicUser(user) };
});

app.post("/auth/mfa/email-code", async (req, reply) => {
  const user = await userFromMfa(req);
  if (!user) return reply.code(401).send({ error: "your session expired. Please sign in again" });
  if (!await sendEmailCode(user, (e) => app.log.error(e))) return reply.code(429).send({ error: "you have asked for too many codes. Use the newest one, or try again in an hour" });
  return { ok: true };
});

app.post("/auth/mfa/verify", async (req, reply) => {
  const method = text(req, "method");
  const user = await userFromMfa(req);
  if (!user) return reply.code(401).send({ error: "your session expired. Please sign in again" });
  if (!user.mfaEnabled) return reply.code(400).send({ error: "two-factor is not set up" });
  if (!codeTries.allow(user.id)) return reply.code(429).send({ error: "too many wrong codes. Wait 15 minutes and try again" });
  const value = text(req, "code").trim();
  let ok = false;
  if (method === "email") {
    ok = await spendEmailCode(user.id, value);
  } else if (method === "recovery") {
    ok = (await db.update(mfaRecoveryCodes).set({ usedAt: new Date() })
      .where(and(eq(mfaRecoveryCodes.userId, user.id), eq(mfaRecoveryCodes.codeHash, sha256(value.toUpperCase())), isNull(mfaRecoveryCodes.usedAt))).returning()).length > 0;
  } else {
    ok = !!user.mfaSecret && verifyTotp(user.mfaSecret, value);
  }
  if (!ok) return reply.code(400).send({ error: "that code did not match" });
  codeTries.clear(user.id);
  return { token: await startSession(req, user), user: publicUser(await maybePromote(user)) };
});

app.get("/me", { preHandler: requireAuth }, async (req, reply) => {
  const [row] = await db.select().from(users).where(eq(users.id, userId(req)));
  if (!row) return reply.code(401).send({ error: "unauthorized" });
  const nextChangeAt = row.usernameChangedAt ? row.usernameChangedAt.getTime() + COOLDOWN : 0;
  // The rest is about the nest being looked at, and empty if they cannot open it.
  const found = await loadNest(req);
  const access = found?.active ? found : null;
  const [ws] = access ? await db.select().from(workspaces).where(eq(workspaces.id, access.workspaceId)) : [];
  const accepted = !!(access?.rulesAcceptedAt && ws?.rulesUpdatedAt && access.rulesAcceptedAt.getTime() >= ws.rulesUpdatedAt.getTime());
  const [rdef] = access ? await db.select({ label: roles.label, color: roles.color }).from(roles).where(and(eq(roles.workspaceId, access.workspaceId), eq(roles.name, access.role))) : [];
  return {
    user: publicUser(row), usernameChangeableAt: nextChangeAt > Date.now() ? new Date(nextChangeAt).toISOString() : null, profile: { bio: row.bio ?? null, timezone: row.timezone ?? null, bannerUrl: row.bannerId ? fileUrl(row.bannerId, env.TOKEN_SECRET) : null, premiumUntil: premiumEnds(row)?.toISOString() ?? null, subscription: row.paidStatus && row.paidUntil ? { status: row.paidStatus, until: row.paidUntil.toISOString() } : null },
    rules: ws?.rules ?? null, rulesRequired: !!ws?.rules?.trim() && !accepted,
    permissions: access?.perms ?? [], rank: access?.rank ?? 0, roleLabel: rdef?.label ?? access?.role ?? "", roleColor: rdef?.color ?? null
  };
});

const rulesOut = (ws: typeof workspaces.$inferSelect | undefined) => ({ rules: ws?.rules ?? null, updatedAt: ws?.rulesUpdatedAt?.toISOString() ?? null });
app.get("/rules", { preHandler: requireMember }, async (req) => {
  const [ws] = await db.select().from(workspaces).where(eq(workspaces.id, accessOf(req).workspaceId));
  return rulesOut(ws);
});

app.put("/rules", { preHandler: requirePermission("manage_rules") }, async (req, reply) => {
  if (typeof body(req).rules !== "string") return reply.code(400).send({ error: "the rules must be text" });
  const rules = cleanText(body(req).rules, MAX_RULES);
  const now = new Date();
  const [ws] = await db.update(workspaces).set({ rules, rulesUpdatedAt: now }).where(eq(workspaces.id, accessOf(req).workspaceId)).returning();
  // Whoever writes the rules does not have to be asked to agree to them.
  await db.update(memberships).set({ rulesAcceptedAt: now }).where(memberRow(accessOf(req).workspaceId, userId(req)));
  await audit(req, "rules.update");
  await publish({ type: "settings" });
  return rulesOut(ws);
});

app.post("/me/accept-rules", { preHandler: [requireVerified, requireMember] }, async (req) => {
  await db.update(memberships).set({ rulesAcceptedAt: new Date() }).where(and(eq(memberships.workspaceId, accessOf(req).workspaceId), eq(memberships.userId, userId(req))));
  return { ok: true };
});

app.patch("/me/display-name", { preHandler: requireVerified }, async (req, reply) => {
  const user = { userId: userId(req) };
  const name = cleanText(body(req).displayName, MAX_DISPLAY_NAME);
  if (!name) return reply.code(400).send({ error: "display name required" });
  const [updated] = await db.update(users).set({ displayName: name }).where(eq(users.id, user.userId)).returning();
  await publish({ type: "user", userId: user.userId });
  return { token: await renewSession(req, updated!), user: publicUser(updated!) };
});

app.patch("/me/profile", { preHandler: requireVerified }, async (req, reply) => {
  const user = { userId: userId(req) };
  const body = (req.body ?? {}) as Record<string, unknown>;
  const clean = (v: unknown, max: number): string | null => (typeof v === "string" ? (v.trim().slice(0, max) || null) : null);
  const set: { bio?: string | null; timezone?: string | null } = {};
  if ("bio" in body) set.bio = clean(body.bio, 300);
  // An empty time zone removes it. It is not saved as null, as older copies of the
  // app fill that in from the device.
  if ("timezone" in body) set.timezone = body.timezone === "" ? "" : clean(body.timezone, 60);
  if (Object.keys(set).length === 0) return reply.code(400).send({ error: "nothing to update" });
  const [u] = await db.update(users).set(set).where(eq(users.id, user.userId)).returning();
  return { profile: { bio: u!.bio ?? null, timezone: u!.timezone ?? null } };
});

app.get("/users/:id", { preHandler: requireAuth }, async (req, reply) => {
  const id = (req.params as { id: string }).id;
  const [u] = UUID.test(id) ? await db.select().from(users).where(eq(users.id, id)) : [];
  // Profiles are only for people who share a nest, and for Aviary staff.
  const [mine, theirs] = await Promise.all([loadAccess({ userIds: [userId(req)] }), loadAccess({ userIds: [id].filter((x) => UUID.test(x)) })]);
  const shared = theirs.filter((t) => t.active && mine.some((m) => m.active && m.workspaceId === t.workspaceId));
  if (!u || (id !== userId(req) && !shared.length && !isAviaryStaff(appRoleOf(req)))) return reply.code(404).send({ error: "no such member" });
  const here = (await loadNest(req))?.workspaceId;
  return { profile: { id: u.id, username: u.username, displayName: u.displayName, role: (shared.find((t) => t.workspaceId === here) ?? shared[0])?.role ?? "member", songbird: isPremium(u), bio: u.bio ?? null, timezone: u.timezone ?? null, avatarUrl: u.avatarId ? fileUrl(u.avatarId, env.TOKEN_SECRET) : null, bannerUrl: u.bannerId && isPremium(u) ? fileUrl(u.bannerId, env.TOKEN_SECRET) : null, joinedAt: u.createdAt.toISOString() } };
});

app.patch("/me/username", { preHandler: requireVerified }, async (req, reply) => {
  const user = { userId: userId(req) };
  const uname = normalize(text(req, "username"));
  const [current] = await db.select().from(users).where(eq(users.id, user.userId));
  if (!current) return reply.code(404).send({ error: "user not found" });
  if (uname === current.username) return reply.code(400).send({ error: "that is already your username" });
  const isAdmin = current.appRole === "keeper";

  if (!isAdmin && current.usernameChangedAt) {
    const elapsed = Date.now() - current.usernameChangedAt.getTime();
    if (elapsed < COOLDOWN) {
      const days = Math.ceil((COOLDOWN - elapsed) / (24 * 60 * 60 * 1000));
      return reply.code(429).send({ error: `You can change your username again in ${days} day${days === 1 ? "" : "s"}` });
    }
  }

  const avail = await availability(uname, current.id, isAdmin);
  if (!avail.available) return reply.code(409).send({ error: avail.reason });

  const [updated] = await db.update(users).set({ username: uname, usernameChangedAt: new Date() }).where(eq(users.id, current.id)).returning()
    .catch((err: unknown) => { if (isTaken(err)) return []; throw err; });
  if (!updated) return reply.code(409).send({ error: "that username is taken" });

  // Lock the released username for 30 days (for everyone, including this user).
  if (current.username) {
    await db.insert(usernameLocks)
      .values({ username: current.username, lockedUntil: new Date(Date.now() + COOLDOWN), releasedBy: current.id })
      .onConflictDoUpdate({ target: usernameLocks.username, set: { lockedUntil: new Date(Date.now() + COOLDOWN), releasedBy: current.id } });
  }
  // If an admin is claiming a currently-locked name, clear its lock.
  await db.delete(usernameLocks).where(eq(usernameLocks.username, uname));

  await publish({ type: "user", userId: user.userId });
  return { token: await renewSession(req, updated), user: publicUser(updated) };
});

app.post("/reports", { preHandler: requireVerified }, async (req, reply) => {
  const messageId = text(req, "messageId"), reportedUserId = text(req, "reportedUserId"), reason = text(req, "reason").trim();
  if (!reason) return reply.code(400).send({ error: "please say what is wrong" });
  if ((messageId && !UUID.test(messageId)) || (reportedUserId && !UUID.test(reportedUserId))) return reply.code(400).send({ error: "that report is not valid" });
  let reported: string | null = reportedUserId || null, snapshot: string | null = null, workspaceId: string | null = null;
  if (messageId) {
    // Only messages the reporter can see, so a report cannot probe staff channels or other nests.
    const [m] = await db.select({ authorId: messages.authorId, content: messages.content, cardTitle: messages.cardTitle, stickerName: messages.stickerName, visibility: channels.visibility, viewRoles: channels.viewRoles, workspaceId: channels.workspaceId }).from(messages).innerJoin(channels, eq(messages.channelId, channels.id)).where(eq(messages.id, messageId));
    const access = m && await accessTo(userId(req), m.workspaceId);
    if (!m || !access?.active || !canViewChannel(access, m)) return reply.code(404).send({ error: "that message is no longer there" });
    reported = m.authorId; snapshot = [m.cardTitle, m.content].filter(Boolean).join("\n") || stickerLabel(m.stickerName); workspaceId = m.workspaceId;
  } else {
    const access = await loadNest(req);
    if (!access?.active || (reported && !(await accessTo(reported, access.workspaceId)))) return reply.code(404).send({ error: "that person is not in this nest" });
    workspaceId = access.workspaceId;
  }
  // Each one notifies staff, so nobody can use them to keep a phone buzzing.
  if (!reportsMade.allow(userId(req))) return reply.code(429).send({ error: "you have sent a lot of reports. Staff have them, and you can send more in an hour" });
  const [made] = await db.insert(reports).values({ workspaceId, messageId: messageId || null, reportedUserId: reported, reporterId: userId(req), reason: reason.slice(0, 2000), snapshot }).returning({ id: reports.id });
  await publish({ type: "report", reportId: made!.id });
  return { ok: true };
});

// Staff never see, or close, a report about themselves. Someone else in the nest
// can, and so can keepers and wardens in the Aviary.
const openReports = (req: FastifyRequest) => and(eq(reports.status, "open"), eq(reports.workspaceId, accessOf(req).workspaceId), sql`${reports.reportedUserId} is distinct from ${userId(req)}::uuid`);

app.get("/admin/reports", { preHandler: requirePermission("view_reports") }, async (req) => {
  const rows = await db.select().from(reports).where(openReports(req)).orderBy(desc(reports.createdAt));
  const out = [];
  for (const r of rows) {
    // What it said when it was reported, even if it has been edited or deleted since.
    let reportedName: string | null = null, content = r.snapshot, deleted = !!r.snapshot && !r.messageId, channelId: string | null = null;
    const [rep] = r.reporterId ? await db.select({ displayName: users.displayName, username: users.username }).from(users).where(eq(users.id, r.reporterId)) : [];
    const reporterName = rep ? (rep.username ?? rep.displayName) : null;
    if (r.reportedUserId) {
      const [u] = await db.select({ displayName: users.displayName, username: users.username }).from(users).where(eq(users.id, r.reportedUserId));
      reportedName = u ? (u.username ?? u.displayName) : null;
    }
    if (r.messageId) {
      const [m] = await db.select({ content: messages.content, cardTitle: messages.cardTitle, stickerName: messages.stickerName, channelId: messages.channelId, deletedAt: messages.deletedAt, app: apps.name }).from(messages).leftJoin(apps, eq(messages.appId, apps.id)).where(eq(messages.id, r.messageId));
      if (m) { content ??= m.content || m.cardTitle || stickerLabel(m.stickerName); if (m.app) reportedName = `${m.app} (an app)`; deleted = !!m.deletedAt; channelId = m.channelId; }
    }
    out.push({ id: r.id, reason: r.reason, createdAt: r.createdAt.toISOString(), reportedUserId: r.reportedUserId, reportedName, reporterName, messageId: r.messageId, messageContent: content, messageDeleted: deleted, channelId });
  }
  return { reports: out };
});

app.get("/admin/reports/count", { preHandler: requirePermission("view_reports") }, async (req) => {
  const [row] = await db.select({ n: sql<number>`count(*)::int` }).from(reports).where(openReports(req));
  return { count: row!.n };
});

app.post("/admin/reports/:id/resolve", { preHandler: requirePermission("view_reports") }, async (req, reply) => {
  const id = (req.params as { id: string }).id;
  const done = UUID.test(id) ? await db.update(reports).set({ status: "resolved", handledBy: userId(req), handledAt: new Date() }).where(and(eq(reports.id, id), openReports(req))).returning() : [];
  if (!done.length) return reply.code(404).send({ error: "that report is not open" });
  await audit(req, "report.resolve");
  return { ok: true };
});

app.get("/admin/members", { preHandler: requireAnyStaff }, async (req) => {
  const { workspaceId } = accessOf(req);
  const [ws] = await db.select({ ownerId: workspaces.ownerId }).from(workspaces).where(eq(workspaces.id, workspaceId));
  const rows = await db.select({ id: users.id, username: users.username, displayName: users.displayName, role: memberships.role, banned: memberships.banned, mutedUntil: memberships.mutedUntil, createdAt: memberships.joinedAt, roleLabel: roles.label, roleColor: roles.color, rank: roles.rank,
    warnings: sql<number>`(select count(*) from warnings w where w.user_id = ${users.id} and w.workspace_id = ${memberships.workspaceId})::int` })
    .from(memberships).innerJoin(users, eq(memberships.userId, users.id)).leftJoin(roles, and(eq(roles.workspaceId, memberships.workspaceId), eq(roles.name, memberships.role)))
    .where(eq(memberships.workspaceId, workspaceId)).orderBy(desc(memberships.joinedAt));
  return { members: rows.map((r) => ({ ...r, owner: r.id === ws?.ownerId, roleLabel: r.roleLabel ?? r.role, rank: r.rank ?? 0, mutedUntil: r.mutedUntil?.toISOString() ?? null, createdAt: r.createdAt.toISOString() })) };
});

// ---- Roles & permissions ----
// Nobody can hand out a permission they do not have themselves, or managing
// roles would be a way to gain all the others.
const beyond = (mine: string[], perms: string[]) => perms.some((p) => !hasPerm(mine, p));
const BEYOND = { error: "you cannot give out a permission you do not have" };

app.get("/roles", { preHandler: requireMember }, async (req) => {
  const rows = sortRoles(await db.select().from(roles).where(eq(roles.workspaceId, accessOf(req).workspaceId)));
  return { roles: rows.map((r) => ({ id: r.id, name: r.name, label: r.label, color: r.color ?? null, rank: r.rank, permissions: parsePerms(r.permissions), isSystem: r.isSystem })) };
});

app.post("/admin/roles", { preHandler: requirePermission("manage_roles") }, async (req, reply) => {
  const { workspaceId, rank: actorRank, perms: actorPerms } = accessOf(req);
  const actorAdmin = hasPerm(actorPerms, "administrator");
  const body = (req.body ?? {}) as Record<string, unknown>;
  const label = cleanText(body.label, MAX_ROLE_NAME);
  if (!label) return reply.code(400).send({ error: "role name is required" });
  const name = roleKey(label);
  if (!name) return reply.code(400).send({ error: "role name must contain letters or numbers" });
  const perms = cleanPermissions(body.permissions);
  if (perms.includes("administrator") && !actorAdmin) return reply.code(400).send({ error: "only an administrator can grant the administrator permission" });
  if (beyond(actorPerms, perms)) return reply.code(400).send(BEYOND);
  const wanted = Math.round(Number(body.rank ?? 1));
  const rank = Number.isFinite(wanted) ? Math.max(0, Math.min(99, wanted)) : 1;
  if (!actorAdmin && rank >= actorRank) return reply.code(400).send({ error: "you cannot create a role at or above your own rank" });
  const color = typeof body.color === "string" && /^#[0-9a-fA-F]{6}$/.test(body.color) ? body.color : null;
  const existing = await db.select({ id: roles.id }).from(roles).where(and(eq(roles.workspaceId, workspaceId), eq(roles.name, name)));
  if (existing.length) return reply.code(409).send({ error: "a role with that name already exists" });
  const [created] = await db.insert(roles).values({ workspaceId, name, label, color, rank, permissions: JSON.stringify(perms), isSystem: false }).returning();
  await audit(req, "role.create", label);
  await publish({ type: "roles", nestId: workspaceId });
  return { role: { id: created!.id, name: created!.name, label: created!.label, color: created!.color ?? null, rank: created!.rank, permissions: perms, isSystem: false } };
});

app.patch("/admin/roles/:id", { preHandler: requirePermission("manage_roles") }, async (req, reply) => {
  const id = (req.params as { id: string }).id;
  const { workspaceId, rank: actorRank, perms: actorPerms } = accessOf(req);
  const actorAdmin = hasPerm(actorPerms, "administrator");
  const [role] = UUID.test(id) ? await db.select().from(roles).where(and(eq(roles.id, id), eq(roles.workspaceId, workspaceId))) : [];
  if (!role) return reply.code(404).send({ error: "no such role" });
  if (!actorAdmin && role.rank >= actorRank) return reply.code(400).send({ error: "you cannot edit a role at or above your own rank" });
  const body = (req.body ?? {}) as Record<string, unknown>;
  const patch: Record<string, unknown> = {};
  const label = cleanText(body.label, MAX_ROLE_NAME);
  if (label && !role.isSystem) patch.label = label;
  if (typeof body.color === "string" && /^#[0-9a-fA-F]{6}$/.test(body.color)) patch.color = body.color;
  if (body.color === null) patch.color = null;
  if (body.permissions !== undefined) {
    const perms = cleanPermissions(body.permissions);
    const had = parsePerms(role.permissions);
    if (perms.includes("administrator") && !had.includes("administrator") && !actorAdmin) return reply.code(400).send({ error: "only an administrator can grant the administrator permission" });
    if (beyond(actorPerms, perms.filter((p) => !had.includes(p)))) return reply.code(400).send(BEYOND);
    patch.permissions = JSON.stringify(perms);
  }
  if (body.rank !== undefined && !role.isSystem) {
    const rank = Math.max(0, Math.min(99, Math.round(Number(body.rank) || 0)));
    if (!actorAdmin && rank >= actorRank) return reply.code(400).send({ error: "you cannot set a rank at or above your own" });
    patch.rank = rank;
  }
  if (!Object.keys(patch).length) return { ok: true };
  await db.update(roles).set(patch).where(eq(roles.id, id));
  await audit(req, "role.update", role.label, Object.keys(patch).join(", "));
  await publish({ type: "roles", nestId: workspaceId });
  const [updated] = await db.select().from(roles).where(eq(roles.id, id));
  return { role: { id: updated!.id, name: updated!.name, label: updated!.label, color: updated!.color ?? null, rank: updated!.rank, permissions: parsePerms(updated!.permissions), isSystem: updated!.isSystem } };
});

// Put a role just above another one in the list, or as low as it can go when "before" is null.
// The order is the ranks, so this is also who has authority over whom.
app.post("/admin/roles/:id/move", { preHandler: requirePermission("manage_roles") }, async (req, reply) => {
  const id = (req.params as { id: string }).id;
  const { workspaceId, rank: actorRank, perms: actorPerms } = accessOf(req);
  const actorAdmin = hasPerm(actorPerms, "administrator");
  const before = ((req.body ?? {}) as Record<string, unknown>).before ?? null;
  if (before !== null && typeof before !== "string") return reply.code(400).send({ error: "no such role" });
  const out = await db.transaction(async (tx) => {
    const all = await tx.select().from(roles).where(eq(roles.workspaceId, workspaceId)).for("update");
    const lowest = sortRoles(all).at(-1);
    // Member is always last, so "the end" means just above it.
    const move = moveRole(all, id, before ?? (lowest?.isSystem && lowest.id !== id ? lowest.id : null));
    if ("error" in move) return move;
    for (const [roleId, rank] of move.ranks) {
      const was = all.find((r) => r.id === roleId)!.rank;
      if (!actorAdmin && (was >= actorRank || rank >= actorRank)) return { error: "you cannot move a role to or above your own" };
    }
    for (const [roleId, rank] of move.ranks) await tx.update(roles).set({ rank }).where(eq(roles.id, roleId));
    return { moved: all.find((r) => r.id === id)!.label, changed: move.ranks.size };
  });
  if ("error" in out) return reply.code(out.error === "no such role" ? 404 : 400).send(out);
  if (out.changed) {
    await audit(req, "role.update", out.moved, "order");
    await publish({ type: "roles", nestId: workspaceId });
  }
  return { ok: true };
});

app.delete("/admin/roles/:id", { preHandler: requirePermission("manage_roles") }, async (req, reply) => {
  const id = (req.params as { id: string }).id;
  const { workspaceId, rank: actorRank, perms: actorPerms } = accessOf(req);
  const actorAdmin = hasPerm(actorPerms, "administrator");
  const [role] = UUID.test(id) ? await db.select().from(roles).where(and(eq(roles.id, id), eq(roles.workspaceId, workspaceId))) : [];
  if (!role) return reply.code(404).send({ error: "no such role" });
  if (role.isSystem) return reply.code(400).send({ error: "built-in roles cannot be deleted" });
  if (!actorAdmin && role.rank >= actorRank) return reply.code(400).send({ error: "you cannot delete a role at or above your own rank" });
  // Move anyone holding this role back to member.
  await db.update(memberships).set({ role: "member" }).where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.role, role.name)));
  await db.delete(roles).where(eq(roles.id, id));
  // Forget it in channel lists too, or a new role with the same name would inherit its access.
  await db.update(channels).set({ viewRoles: sql`array_remove(${channels.viewRoles}, ${role.name})`, postRoles: sql`array_remove(${channels.postRoles}, ${role.name})` }).where(eq(channels.workspaceId, workspaceId));
  await audit(req, "role.delete", role.label);
  await publish({ type: "roles", nestId: workspaceId });
  return { ok: true };
});

// Everything below acts on a membership in the caller's own nest.

app.post("/admin/members/:id/mute", { preHandler: requirePermission("mute_members") }, async (req, reply) => {
  const id = await guardTarget(req, reply);
  if (!id) return reply;
  const minutes = Math.min(525_600, Math.max(1, Number(((req.body ?? {}) as Record<string, unknown>).minutes ?? 60) || 60));
  const until = new Date(Date.now() + minutes * 60 * 1000);
  await db.update(memberships).set({ mutedUntil: until }).where(memberRow(accessOf(req).workspaceId, id));
  await audit(req, "member.mute", await nameOf(id), `${minutes} minutes`);
  return { ok: true, mutedUntil: until.toISOString() };
});

app.post("/admin/members/:id/unmute", { preHandler: requirePermission("mute_members") }, async (req, reply) => {
  const id = await guardTarget(req, reply);
  if (!id) return reply;
  await db.update(memberships).set({ mutedUntil: null }).where(memberRow(accessOf(req).workspaceId, id));
  await audit(req, "member.unmute", await nameOf(id));
  return { ok: true };
});

app.post("/admin/members/:id/ban", { preHandler: requirePermission("ban_members") }, async (req, reply) => {
  const id = await guardTarget(req, reply);
  if (!id) return reply;
  await db.update(memberships).set({ banned: true }).where(memberRow(accessOf(req).workspaceId, id));
  await audit(req, "member.ban", await nameOf(id));
  await publish({ type: "user", userId: id });
  return { ok: true };
});

app.post("/admin/members/:id/unban", { preHandler: requirePermission("ban_members") }, async (req, reply) => {
  const id = await guardTarget(req, reply);
  if (!id) return reply;
  await db.update(memberships).set({ banned: false }).where(memberRow(accessOf(req).workspaceId, id));
  await audit(req, "member.unban", await nameOf(id));
  await publish({ type: "user", userId: id });
  return { ok: true };
});

// Remove someone without banning them: they can come back with a new invite.
app.post("/admin/members/:id/remove", { preHandler: requirePermission("ban_members") }, async (req, reply) => {
  const id = await guardTarget(req, reply);
  if (!id) return reply;
  await dropMember(accessOf(req).workspaceId, id);
  await audit(req, "member.remove", await nameOf(id));
  await publish({ type: "user", userId: id, leftNestId: accessOf(req).workspaceId });
  return { ok: true };
});

app.post("/admin/members/:id/role", { preHandler: requirePermission("manage_roles") }, async (req, reply) => {
  const id = (req.params as { id: string }).id;
  const { workspaceId, rank: actorRank, perms: actorPerms, owner } = accessOf(req);
  const actorAdmin = hasPerm(actorPerms, "administrator");
  const roleName = String(((req.body ?? {}) as Record<string, unknown>).role ?? "").trim().toLowerCase();
  const cur = UUID.test(id) ? await accessTo(id, workspaceId) : null;
  if (!cur) return reply.code(404).send({ error: "no such member" });
  if (cur.owner && !owner) return reply.code(400).send({ error: "you cannot change the owner's role" });
  // Can't change someone who outranks or matches you (unless you are an admin above them).
  if (!actorAdmin && cur.rank >= actorRank) return reply.code(400).send({ error: "you cannot change the role of someone at or above your own rank" });
  if (hasPerm(cur.perms, "administrator") && !actorAdmin) return reply.code(400).send({ error: "you cannot change an administrator's role" });
  const [newRole] = await db.select({ name: roles.name, rank: roles.rank, permissions: roles.permissions }).from(roles).where(and(eq(roles.workspaceId, workspaceId), eq(roles.name, roleName)));
  if (!newRole) return reply.code(400).send({ error: "no such role" });
  // Can't hand out a role at or above your own rank, or an administrator role, unless you are an admin.
  if (!actorAdmin && newRole.rank >= actorRank) return reply.code(400).send({ error: "you cannot assign a role at or above your own rank" });
  if (hasPerm(parsePerms(newRole.permissions), "administrator") && !actorAdmin) return reply.code(400).send({ error: "only an administrator can assign the administrator permission" });
  if (newRole.name !== "member" && beyond(actorPerms, parsePerms(newRole.permissions))) return reply.code(400).send({ error: "that role has permissions you do not have" });
  await db.update(memberships).set({ role: newRole.name }).where(memberRow(workspaceId, id));
  await audit(req, "member.role", await nameOf(id), newRole.name);
  await publish({ type: "user", userId: id });
  return { ok: true, role: newRole.name };
});

app.get("/admin/words", { preHandler: requirePermission("manage_words") }, async (req) => {
  const rows = await db.select().from(blockedWords).where(eq(blockedWords.workspaceId, accessOf(req).workspaceId)).orderBy(blockedWords.word);
  return { words: rows.map((r) => ({ id: r.id, word: r.word })) };
});

app.post("/admin/words", { preHandler: requirePermission("manage_words") }, async (req, reply) => {
  const word = cleanText(body(req).word, MAX_BLOCKED_WORD)?.toLowerCase();
  if (!word) return reply.code(400).send({ error: "word required" });
  await db.insert(blockedWords).values({ word, workspaceId: accessOf(req).workspaceId }).onConflictDoNothing();
  await audit(req, "filter.add", word);
  await publish({ type: "settings" });
  return { ok: true };
});

app.delete("/admin/words/:id", { preHandler: requirePermission("manage_words") }, async (req) => {
  const id = (req.params as { id: string }).id;
  const [gone] = UUID.test(id) ? await db.delete(blockedWords).where(and(eq(blockedWords.id, id), eq(blockedWords.workspaceId, accessOf(req).workspaceId))).returning() : [];
  if (gone) await audit(req, "filter.remove", gone.word);
  await publish({ type: "settings" });
  return { ok: true };
});

app.get("/admin/automod", { preHandler: requirePermission("manage_words") }, async (req) => {
  const [ws] = await db.select({ automod: workspaces.automod }).from(workspaces).where(eq(workspaces.id, accessOf(req).workspaceId));
  return { automod: cleanAutoMod(ws?.automod) };
});

app.put("/admin/automod", { preHandler: requirePermission("manage_words") }, async (req) => {
  const automod = cleanAutoMod(req.body);
  await db.update(workspaces).set({ automod: JSON.stringify(automod) }).where(eq(workspaces.id, accessOf(req).workspaceId));
  const names = { words: "word filter", links: "link filter", caps: "shouting", spam: "spam" };
  const on = (Object.keys(names) as (keyof typeof names)[]).filter((k) => automod[k]).map((k) => names[k]);
  await audit(req, "automod.update", null, on.length ? `${on.join(", ")}${automod.muteMinutes ? `, mute ${automod.muteMinutes} minutes` : ""}` : "all off");
  await publish({ type: "settings" });
  return { automod };
});

app.get("/admin/stats", { preHandler: requirePermission("view_analytics") }, async (req) => {
  const nest = accessOf(req).workspaceId;
  const inNest = sql`channel_id in (select id from channels where workspace_id = ${nest})`;
  const members = (await db.execute(sql`select count(*)::int as c from memberships where workspace_id = ${nest} and not banned`)) as unknown as Array<{ c: number }>;
  const msgs = (await db.execute(sql`select count(*)::int as c from messages where deleted_at is null and ${inNest}`)) as unknown as Array<{ c: number }>;
  const chans = (await db.execute(sql`select count(*)::int as c from channels where workspace_id = ${nest} and kind <> 'thread'`)) as unknown as Array<{ c: number }>;
  const bannedRows = (await db.execute(sql`select count(*)::int as c from memberships where workspace_id = ${nest} and banned`)) as unknown as Array<{ c: number }>;
  const perChannel = (await db.execute(sql`select c.name as name, count(m.id)::int as count from channels c left join messages m on m.channel_id = c.id and m.deleted_at is null where c.workspace_id = ${nest} group by c.id, c.name order by count desc`)) as unknown as Array<{ name: string; count: number }>;
  const perDay = (await db.execute(sql`select to_char(date_trunc('day', created_at), 'YYYY-MM-DD') as day, count(*)::int as count from messages where deleted_at is null and ${inNest} and created_at >= current_date - interval '13 day' group by 1 order by 1`)) as unknown as Array<{ day: string; count: number }>;
  const joins = (await db.execute(sql`select to_char(date_trunc('day', joined_at), 'YYYY-MM-DD') as day, count(*)::int as count from memberships where workspace_id = ${nest} and joined_at >= current_date - interval '13 day' group by 1 order by 1`)) as unknown as Array<{ day: string; count: number }>;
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

registerNests(app);
registerRequests(app);
registerCommunity(app);
registerCategories(app);
registerEmojis(app);
registerEvents(app);
registerApps(app);
registerCalendar(app);
registerAviary(app);
registerWarnings(app);
registerPush(app);
registerSessions(app);
registerSecurity(app);
registerExport(app);
registerBlocks(app);
registerBilling(app);

async function bootstrap() {
  const home = await ensureHomeNest();
  // Someone always has to be in charge. If the home nest has no owner, its
  // earliest admin (or failing that its earliest member) takes it on, and if
  // there is no keeper, so does the Aviary. Does nothing once both exist.
  let ownerId = home.ownerId;
  if (!ownerId) {
    const [first] = await db.select({ id: users.id }).from(users).innerJoin(memberships, and(eq(memberships.userId, users.id), eq(memberships.workspaceId, home.id)))
      .where(and(eq(users.banned, false), eq(memberships.banned, false))).orderBy(desc(sql`${memberships.role} = 'admin'`), asc(users.createdAt)).limit(1);
    ownerId = first?.id ?? null;
    if (ownerId) {
      await db.update(workspaces).set({ ownerId }).where(eq(workspaces.id, home.id));
      await db.update(memberships).set({ role: "admin" }).where(memberRow(home.id, ownerId));
    }
  }
  const [keeper] = await db.select({ id: users.id }).from(users).where(and(eq(users.appRole, "keeper"), eq(users.banned, false))).limit(1);
  if (!keeper && ownerId) await db.update(users).set({ appRole: "keeper" }).where(eq(users.id, ownerId));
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
