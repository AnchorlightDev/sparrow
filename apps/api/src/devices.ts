// Protects signing in: limits wrong passwords, and emails people when a device
// that has not been used before signs in to their account.
//
// A browser makes up a random key once and sends it when signing in. We keep only
// its hash, and only for accounts it has fully signed in to. Network addresses
// are counted in memory for a few minutes and never stored.
import type { FastifyRequest } from "fastify";
import { and, eq, lt, ne } from "drizzle-orm";
import { db, knownDevices } from "@sparrow/db";
import { newDeviceEmail, sendMail } from "./email.js";
import { limiter } from "./limits.js";
import { sha256 } from "./totp.js";

const WINDOW = 15 * 60 * 1000;
const FORGET_AFTER = 180 * 24 * 60 * 60 * 1000;
const NEW_ACCOUNT = 60 * 60 * 1000;
const guesses = limiter(10, WINDOW);          // for one account
const addressGuesses = limiter(50, WINDOW);   // from one address, over every account

export function deviceKey(req: FastifyRequest): string | null {
  const key = req.headers["x-sparrow-device"];
  return typeof key === "string" && /^[0-9a-f]{64}$/.test(key) ? sha256(key) : null;
}

// Cloudflare sets this header itself, over anything the sender put there. Without
// it everyone may seem to share one address, so then addresses are not counted.
// A home can use any address in its IPv6 block, so the block is what counts.
export function addressOf(req: FastifyRequest): string | null {
  const ip = req.headers["cf-connecting-ip"];
  if (typeof ip !== "string" || !ip) return null;
  if (!ip.includes(":")) return ip;
  const [head = "", tail] = ip.toLowerCase().split("::");
  const left = head ? head.split(":") : [], right = tail ? tail.split(":") : [];
  const zeros = tail === undefined ? 0 : Math.max(0, 8 - left.length - right.length);
  return [...left, ...Array<string>(zeros).fill("0"), ...right].slice(0, 4).map((part) => part.replace(/^0+(?=.)/, "")).join(":");
}

const strangers = (email: string) => `any:${sha256(email)}`;

// Counts a password try. Null means there have been too many. Otherwise call
// what comes back once the password turns out to be right.
// A device the account knows has tries of its own, so someone guessing from
// elsewhere cannot lock the owner out.
export async function passwordTry(req: FastifyRequest, email: string, who: string | undefined): Promise<(() => void) | null> {
  const key = deviceKey(req);
  const known = !!who && !!key && (await db.select({ id: knownDevices.userId }).from(knownDevices).where(and(eq(knownDevices.userId, who), eq(knownDevices.keyHash, key)))).length > 0;
  const account = known ? `device:${who}:${key}` : strangers(email);
  const address = known ? null : addressOf(req);
  if (address && !addressGuesses.allow(address)) return null;
  if (!guesses.allow(account)) return null;
  return () => { guesses.clear(account); if (address) addressGuesses.undo(address); };
}

type Person = { id: string; email: string; timezone: string | null; createdAt: Date };

// Remembers the device someone just signed in on, and emails them if it is new.
export async function noteDevice(req: FastifyRequest, user: Person, device: string): Promise<void> {
  const key = deviceKey(req), now = new Date();
  await db.delete(knownDevices).where(lt(knownDevices.lastUsedAt, new Date(now.getTime() - FORGET_AFTER)));
  const before = await db.select({ keyHash: knownDevices.keyHash }).from(knownDevices).where(eq(knownDevices.userId, user.id));
  if (key) await db.insert(knownDevices).values({ userId: user.id, keyHash: key }).onConflictDoUpdate({ target: [knownDevices.userId, knownDevices.keyHash], set: { lastUsedAt: now } });
  if (key && before.some((d) => d.keyHash === key)) return;
  // Someone who has just signed up knows it was them.
  if (!before.length && now.getTime() - user.createdAt.getTime() < NEW_ACCOUNT) return;
  void sendMail({ to: user.email, ...newDeviceEmail(device, now, user.timezone) }).catch((e) => req.log.error(e));
}

// After a password reset, only the device that did it is still known.
export async function resetDevices(req: FastifyRequest, user: { id: string; email: string }): Promise<void> {
  const key = deviceKey(req);
  await db.delete(knownDevices).where(eq(knownDevices.userId, user.id));
  if (key) await db.insert(knownDevices).values({ userId: user.id, keyHash: key }).onConflictDoNothing();
  guesses.clear(strangers(user.email.toLowerCase()));
}

// Signing a device out from the list also forgets it, so it counts as new again.
export async function forgetDevice(who: string, keyHash: string): Promise<void> {
  await db.delete(knownDevices).where(and(eq(knownDevices.userId, who), eq(knownDevices.keyHash, keyHash)));
}
export async function forgetOtherDevices(who: string, keep: string | null): Promise<void> {
  await db.delete(knownDevices).where(and(eq(knownDevices.userId, who), keep ? ne(knownDevices.keyHash, keep) : undefined));
}
