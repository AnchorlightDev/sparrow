// Tiny HMAC-signed token used between the API (issuer) and the gateway (verifier).
// Server-only: this module imports node:crypto, so it is NOT re-exported from the
// package index and must never be imported by the web client.
import { createHmac, timingSafeEqual } from "node:crypto";

export interface TokenPayload {
  userId: string;
  displayName: string;
  exp: number; // epoch millis
  sid?: string; // the sign-in this belongs to; a full session is refused without one
  pw?: string; // on "mfa" tokens: fingerprint of the password that was used
  scope?: string; // undefined = full session; "mfa" = pre-2FA challenge token
}

// The API and the gateway must be given the same secret. In production, refuse to
// start without a proper one: a release that has lost it then fails and the
// running version stays up, instead of signing everyone out with a known secret.
export function tokenSecret(env: Record<string, string | undefined> = process.env): string {
  const secret = env.GATEWAY_TOKEN_SECRET ?? "";
  if (env.NODE_ENV === "production" && secret.length < 32) throw new Error("GATEWAY_TOKEN_SECRET is missing or shorter than 32 characters. Set the same value on the API and the gateway.");
  return secret || "dev-secret";
}

function b64url(input: string): string {
  return Buffer.from(input).toString("base64url");
}

export function signToken(payload: TokenPayload, secret: string): string {
  const body = b64url(JSON.stringify(payload));
  const sig = createHmac("sha256", secret).update(body).digest("base64url");
  return `${body}.${sig}`;
}

export function verifyToken(token: string, secret: string): TokenPayload | null {
  const [body, sig] = token.split(".");
  if (!body || !sig) return null;
  const expected = createHmac("sha256", secret).update(body).digest("base64url");
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, "base64url").toString()) as TokenPayload;
    if (typeof payload.exp !== "number" || payload.exp < Date.now()) return null;
    return payload;
  } catch {
    return null;
  }
}

// Signed, expiring file links. Browsers cannot send an auth header for <img>, so
// the link itself carries proof that a member was allowed to see the file.
const DAY = 24 * 60 * 60 * 1000;

function fileSig(id: string, exp: number, secret: string): string {
  return createHmac("sha256", secret).update(`file:${id}:${exp}`).digest("base64url");
}

// Expiry is rounded to a day boundary so a link stays the same (and cacheable).
export function fileUrl(id: string, secret: string, now = Date.now()): string {
  const exp = (Math.floor(now / DAY) + 2) * DAY;
  return `/files/${id}?exp=${exp}&sig=${fileSig(id, exp, secret)}`;
}

export function verifyFileUrl(id: string, exp: string, sig: string, secret: string, now = Date.now()): boolean {
  const n = Number(exp);
  if (!Number.isSafeInteger(n) || n < now) return false;
  const a = Buffer.from(sig ?? "");
  const b = Buffer.from(fileSig(id, n, secret));
  return a.length === b.length && timingSafeEqual(a, b);
}
