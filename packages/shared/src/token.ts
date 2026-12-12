// Tiny HMAC-signed token used between the API (issuer) and the gateway (verifier).
// Server-only: this module imports node:crypto, so it is NOT re-exported from the
// package index and must never be imported by the web client.
import { createHmac, timingSafeEqual } from "node:crypto";

export interface TokenPayload {
  userId: string;
  displayName: string;
  exp: number; // epoch millis
  role?: string; // "member" | "admin"
  scope?: string; // undefined = full session; "mfa" = pre-2FA challenge token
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
