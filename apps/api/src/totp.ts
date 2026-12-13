// Authenticator-app second factor (TOTP, RFC 6238) plus helpers for recovery
// and email codes. Built on node:crypto so it adds no dependency and nothing
// leaves the server.
import { createHmac, randomBytes, createHash } from "node:crypto";

const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function generateSecret(bytes = 20): string {
  const buf = randomBytes(bytes);
  let bits = "";
  for (const b of buf) bits += b.toString(2).padStart(8, "0");
  let out = "";
  for (let i = 0; i + 5 <= bits.length; i += 5) out += B32[parseInt(bits.slice(i, i + 5), 2)];
  return out;
}

function base32Decode(secret: string): Buffer {
  const clean = secret.toUpperCase().replace(/[^A-Z2-7]/g, "");
  let bits = "";
  for (const c of clean) bits += B32.indexOf(c).toString(2).padStart(5, "0");
  const bytes: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(bytes);
}

function hotp(secret: Buffer, counter: number): string {
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const hmac = createHmac("sha1", secret).update(buf).digest();
  const offset = hmac[hmac.length - 1]! & 0xf;
  const bin = ((hmac[offset]! & 0x7f) << 24) | ((hmac[offset + 1]! & 0xff) << 16)
    | ((hmac[offset + 2]! & 0xff) << 8) | (hmac[offset + 3]! & 0xff);
  return (bin % 1_000_000).toString().padStart(6, "0");
}

export function totpCode(secretB32: string, period = 30, counterOffset = 0): string {
  const secret = base32Decode(secretB32);
  const counter = Math.floor(Date.now() / 1000 / period) + counterOffset;
  return hotp(secret, counter);
}

export function verifyTotp(secretB32: string, token: string, window = 1, period = 30): boolean {
  const code = (token ?? "").replace(/\D/g, "");
  if (code.length !== 6) return false;
  const secret = base32Decode(secretB32);
  const counter = Math.floor(Date.now() / 1000 / period);
  for (let w = -window; w <= window; w++) if (hotp(secret, counter + w) === code) return true;
  return false;
}

export function otpauthURL(email: string, secretB32: string, issuer = "Sparrow"): string {
  const label = encodeURIComponent(`${issuer}:${email}`);
  const params = new URLSearchParams({ secret: secretB32, issuer, algorithm: "SHA1", digits: "6", period: "30" });
  return `otpauth://totp/${label}?${params.toString()}`;
}

export function sha256(input: string): string {
  return createHash("sha256").update(input).digest("hex");
}

export function recoveryCode(): string {
  const raw = randomBytes(8);
  let bits = "";
  for (const b of raw) bits += b.toString(2).padStart(8, "0");
  let s = "";
  for (let i = 0; i + 5 <= bits.length; i += 5) s += B32[parseInt(bits.slice(i, i + 5), 2)];
  s = s.slice(0, 10);
  return `${s.slice(0, 5)}-${s.slice(5, 10)}`;
}

export function emailCode(): string {
  return (randomBytes(4).readUInt32BE(0) % 1_000_000).toString().padStart(6, "0");
}
