import Fastify from "fastify";
import type { FastifyReply, FastifyRequest } from "fastify";
import cors from "@fastify/cors";
import { eq, and, gt } from "drizzle-orm";
import { db, users, workspaces, channels, usernameLocks, emailTokens, mfaRecoveryCodes, mfaEmailCodes } from "@sparrow/db";
import { signToken, verifyToken, type TokenPayload } from "@sparrow/shared/token";
import type { User } from "@sparrow/shared";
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

function issue(user: { id: string; displayName: string }): string {
  return signToken({ userId: user.id, displayName: user.displayName, exp: Date.now() + WEEK }, env.TOKEN_SECRET);
}

function publicUser(u: { id: string; email: string; username: string | null; displayName: string; emailVerified?: boolean }): User {
  return { id: u.id, email: u.email, username: u.username, displayName: u.displayName, emailVerified: !!u.emailVerified };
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
  const [user] = await db.insert(users).values({
    email, username: uname, displayName: name, passwordHash: hashPassword(password), usernameChangedAt: new Date()
  }).returning();
  void sendVerification(user!).catch((e) => app.log.error(e));
  return { enrollRequired: true, mfaToken: signMfaToken(user!), user: publicUser(user!) };
});

app.post("/auth/login", async (req, reply) => {
  const { email, password } = (req.body ?? {}) as Record<string, string>;
  if (!email || !password) return reply.code(400).send({ error: "email and password are required" });
  const [user] = await db.select().from(users).where(eq(users.email, email));
  if (!user || !verifyPassword(password, user.passwordHash)) return reply.code(401).send({ error: "invalid email or password" });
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
  return { user: publicUser(row), usernameChangeableAt: nextChangeAt > Date.now() ? new Date(nextChangeAt).toISOString() : null };
});

app.patch("/me/display-name", { preHandler: requireAuth }, async (req, reply) => {
  const { user } = req as FastifyRequest & { user: TokenPayload };
  const name = ((req.body ?? {}) as Record<string, string>).displayName?.trim();
  if (!name) return reply.code(400).send({ error: "display name required" });
  const [updated] = await db.update(users).set({ displayName: name }).where(eq(users.id, user.userId)).returning();
  return { token: issue(updated!), user: publicUser(updated!) };
});

app.patch("/me/username", { preHandler: requireAuth }, async (req, reply) => {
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

app.get("/channels", { preHandler: requireAuth }, async () => {
  const rows = await db.select({ id: channels.id, name: channels.name, kind: channels.kind }).from(channels);
  return { channels: rows };
});

app.post("/channels", { preHandler: requireAuth }, async (req, reply) => {
  const { name } = (req.body ?? {}) as Record<string, string>;
  const clean = (name ?? "").trim().toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "");
  if (!clean) return reply.code(400).send({ error: "channel name required" });
  const [ws] = await db.select().from(workspaces).where(eq(workspaces.slug, "main"));
  if (!ws) return reply.code(500).send({ error: "no workspace" });
  const existing = await db.select().from(channels).where(and(eq(channels.workspaceId, ws.id), eq(channels.name, clean)));
  if (existing.length) return reply.code(409).send({ error: "that channel already exists" });
  const [chan] = await db.insert(channels).values({ workspaceId: ws.id, name: clean }).returning();
  return { channel: { id: chan!.id, name: chan!.name, kind: chan!.kind } };
});

async function bootstrap() {
  await db.insert(workspaces).values({ name: "Sparrow", slug: "main" }).onConflictDoNothing();
  const [ws] = await db.select().from(workspaces).where(eq(workspaces.slug, "main"));
  if (!ws) throw new Error("failed to create default workspace");
  const existing = await db.select().from(channels).where(and(eq(channels.workspaceId, ws.id), eq(channels.name, "general")));
  if (!existing.length) await db.insert(channels).values({ workspaceId: ws.id, name: "general" });
}

try {
  await bootstrap();
  await app.listen({ port: env.API_PORT, host: "0.0.0.0" });
} catch (err) {
  app.log.error(err);
  process.exit(1);
}
