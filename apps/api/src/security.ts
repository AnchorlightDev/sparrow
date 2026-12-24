// Two-factor sign-in: the parts shared by signing in and by the Sign-in security
// page, where someone changes how they get their codes or deletes their account.
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { and, desc, eq, gt, isNull, ne, sql } from "drizzle-orm";
import { db, attachments, channels, memberships, messages, mfaEmailCodes, mfaRecoveryCodes, publish, usernameLocks, users, workspaces } from "@sparrow/db";
import { body, requireAuth, userId } from "./access.js";
import { verifyPassword } from "./auth.js";
import { endBilling } from "./billing.js";
import { deleteFromDisk } from "./community.js";
import { accountDeletedEmail, mfaCodeEmail, securityChangedEmail, sendMail } from "./email.js";
import { limiter } from "./limits.js";
import { emailCode, generateSecret, otpauthURL, recoveryCode, sha256, verifyTotp } from "./totp.js";

const EMAIL_CODE_TTL = 10 * 60 * 1000;
// Without these, someone who has a password could try every 6-digit code, and
// anyone could fill a stranger's inbox.
export const codeTries = limiter(5, 15 * 60 * 1000);
export const emailsSent = limiter(5, 60 * 60 * 1000);
const passwordTries = limiter(5, 15 * 60 * 1000);

type Person = typeof users.$inferSelect;
const text = (req: FastifyRequest, key: string): string => { const v = body(req)[key]; return typeof v === "string" ? v : ""; };

// Emails a new code, which replaces any older one. False when they have had too many.
export async function sendEmailCode(user: { id: string; email: string }, log: (e: unknown) => void): Promise<boolean> {
  if (!emailsSent.allow(`code:${user.id}`)) return false;
  await db.delete(mfaEmailCodes).where(eq(mfaEmailCodes.userId, user.id));
  const code = emailCode();
  await db.insert(mfaEmailCodes).values({ userId: user.id, codeHash: sha256(code), expiresAt: new Date(Date.now() + EMAIL_CODE_TTL) });
  void sendMail({ to: user.email, ...mfaCodeEmail(code) }).catch(log);
  return true;
}
// Marked as used in the same step that finds it, so it works once.
export async function spendEmailCode(who: string, code: string): Promise<boolean> {
  return (await db.update(mfaEmailCodes).set({ usedAt: new Date() })
    .where(and(eq(mfaEmailCodes.userId, who), eq(mfaEmailCodes.codeHash, sha256(code.replace(/\D/g, ""))), isNull(mfaEmailCodes.usedAt), gt(mfaEmailCodes.expiresAt, new Date()))).returning()).length > 0;
}
// Ten new codes. The old ones stop working.
export async function newRecoveryCodes(who: string): Promise<string[]> {
  const codes = Array.from({ length: 10 }, () => recoveryCode());
  await db.transaction(async (tx) => {
    await tx.delete(mfaRecoveryCodes).where(eq(mfaRecoveryCodes.userId, who));
    await tx.insert(mfaRecoveryCodes).values(codes.map((c) => ({ userId: who, codeHash: sha256(c) })));
  });
  return codes;
}

const methodOf = (u: Person): "none" | "email" | "app" => (!u.mfaEnabled ? "none" : u.mfaSecret ? "app" : "email");

export function registerSecurity(app: FastifyInstance): void {
  const signedIn = { preHandler: requireAuth };
  const load = async (req: FastifyRequest) => (await db.select().from(users).where(eq(users.id, userId(req))))[0]!;
  const tell = (user: Person, what: string) => void sendMail({ to: user.email, ...securityChangedEmail(what) }).catch((e) => app.log.error(e));
  // Changing how someone signs in needs their password, so a phone left
  // unlocked is not enough to lock its owner out.
  async function withPassword(req: FastifyRequest, reply: FastifyReply): Promise<Person | null> {
    const user = await load(req);
    if (!passwordTries.allow(user.id)) { reply.code(429).send({ error: "too many wrong passwords. Wait 15 minutes and try again" }); return null; }
    if (!verifyPassword(text(req, "password"), user.passwordHash)) { reply.code(403).send({ error: "that password is not right" }); return null; }
    passwordTries.clear(user.id);
    return user;
  }

  app.get("/me/security", signedIn, async (req) => {
    const user = await load(req);
    const [left] = await db.select({ n: sql<number>`count(*)::int` }).from(mfaRecoveryCodes).where(and(eq(mfaRecoveryCodes.userId, user.id), isNull(mfaRecoveryCodes.usedAt)));
    return { method: methodOf(user), email: user.email, recoveryLeft: left!.n };
  });

  app.post("/me/security/start", signedIn, async (req, reply) => {
    const method = text(req, "method");
    if (method !== "app" && method !== "email") return reply.code(400).send({ error: "choose email or an app" });
    const user = await withPassword(req, reply);
    if (!user) return reply;
    if (method === "email") {
      if (methodOf(user) === "email") return reply.code(400).send({ error: "you already get your codes by email" });
      if (!await sendEmailCode(user, (e) => app.log.error(e))) return reply.code(429).send({ error: "you have asked for too many codes. Try again in an hour" });
      return { ok: true };
    }
    // Kept apart from the key in use, so stopping half way changes nothing.
    const secret = generateSecret();
    await db.update(users).set({ mfaPendingSecret: secret }).where(eq(users.id, user.id));
    return { secret, otpauth: otpauthURL(user.email, secret) };
  });

  app.post("/me/security/finish", signedIn, async (req, reply) => {
    const user = await load(req), byEmail = text(req, "method") === "email";
    if (!byEmail && !user.mfaPendingSecret) return reply.code(400).send({ error: "start again from the beginning" });
    if (!codeTries.allow(user.id)) return reply.code(429).send({ error: "too many wrong codes. Wait 15 minutes and try again" });
    if (!(byEmail ? await spendEmailCode(user.id, text(req, "code")) : verifyTotp(user.mfaPendingSecret!, text(req, "code")))) {
      return reply.code(400).send({ error: byEmail ? "that code did not match. Use the newest email we sent you" : "that code did not match. Check your app and try again" });
    }
    codeTries.clear(user.id);
    await db.update(users).set({ mfaEnabled: true, mfaEnrolledAt: new Date(), mfaPendingSecret: null, mfaSecret: byEmail ? null : user.mfaPendingSecret, ...(byEmail ? { emailVerified: true } : {}) }).where(eq(users.id, user.id));
    tell(user, byEmail ? "You now get your sign-in codes by email." : "You now get your sign-in codes from an authenticator app.");
    // The first time, they also need recovery codes. After that, theirs still work.
    return { recoveryCodes: user.mfaEnabled ? null : await newRecoveryCodes(user.id) };
  });

  app.post("/me/security/recovery", signedIn, async (req, reply) => {
    const user = await withPassword(req, reply);
    if (!user) return reply;
    if (!user.mfaEnabled) return reply.code(400).send({ error: "set up two-factor sign-in first" });
    const recoveryCodes = await newRecoveryCodes(user.id);
    tell(user, "You made new recovery codes. The old ones no longer work.");
    return { recoveryCodes };
  });

  // Deletes someone's account for good, with everything they wrote or uploaded.
  // The database removes what belongs to the account along with it.
  app.post("/me/delete", signedIn, async (req, reply) => {
    const user = await withPassword(req, reply);
    if (!user) return reply;
    // One the Aviary closed cannot be handed over or deleted by its owner, so it does not hold them here. It is left without an owner.
    const owned = await db.select({ name: workspaces.name }).from(workspaces).where(and(eq(workspaces.ownerId, user.id), isNull(workspaces.closedAt)));
    if (owned.length) return reply.code(409).send({ error: `you own ${owned.map((n) => n.name).join(", ")}. Hand over or delete ${owned.length === 1 ? "that nest" : "those nests"} first, in Nest settings` });
    if (user.appRole === "keeper" && !(await db.select({ id: users.id }).from(users).where(and(eq(users.appRole, "keeper"), ne(users.id, user.id), eq(users.banned, false))).limit(1)).length) {
      return reply.code(409).send({ error: "you are the only keeper. Make someone else a keeper first" });
    }
    try { await endBilling(user); } catch (e) {
      req.log.error(e);
      return reply.code(502).send({ error: "we could not stop your Songbird payments, so nothing was deleted. Please try again later" });
    }
    const nests = await db.select({ id: memberships.workspaceId }).from(memberships).where(eq(memberships.userId, user.id));
    // Enough to clear the screens of people who are reading right now.
    const recent = await db.select({ id: messages.id, channelId: messages.channelId }).from(messages).innerJoin(channels, eq(messages.channelId, channels.id)).where(and(eq(messages.authorId, user.id), isNull(messages.deletedAt))).orderBy(desc(messages.createdAt)).limit(200);
    const files = await db.transaction(async (tx) => {
      const theirs = await tx.delete(attachments).where(eq(attachments.uploaderId, user.id)).returning({ id: attachments.id });
      // Nobody can take the name and pass themselves off as this person for a while.
      const lock = { lockedUntil: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000), releasedBy: null };
      if (user.username) await tx.insert(usernameLocks).values({ username: user.username, ...lock }).onConflictDoUpdate({ target: usernameLocks.username, set: lock });
      await tx.delete(users).where(eq(users.id, user.id));
      return theirs.map((f) => f.id);
    });
    await deleteFromDisk(files);
    for (const m of recent) await publish({ type: "message.removed", channelId: m.channelId, messageId: m.id });
    await publish({ type: "sessions", userId: user.id });
    for (const n of nests) for (const type of ["nest", "emojis", "events"] as const) await publish({ type, nestId: n.id });
    await publish({ type: "roster" });
    void sendMail({ to: user.email, ...accountDeletedEmail() }).catch((e) => app.log.error(e));
    return { ok: true };
  });
}
