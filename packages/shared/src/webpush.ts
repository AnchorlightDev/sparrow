// Web push: notifications that reach a phone or computer while Sparrow is closed.
// Server-only, like token.ts, because it uses node:crypto.
//
// The browser's maker (Google, Apple, Mozilla or Microsoft) carries the message,
// but it is encrypted for the one device it is going to, so they cannot read it.
// RFC 8291 describes the encryption, RFC 8292 how we prove who is sending.
import { createCipheriv, createECDH, createPrivateKey, hkdfSync, randomBytes, sign } from "node:crypto";

export interface PushKeys { publicKey: string; privateKey: string }
export interface PushTarget { endpoint: string; p256dh: string; auth: string }

const bytes = (s: string) => Buffer.from(s, "base64url");
const hkdf = (key: Buffer, salt: Buffer, info: Buffer | string, length: number) => Buffer.from(hkdfSync("sha256", key, salt, info, length));

export function makePushKeys(): PushKeys {
  const pair = createECDH("prime256v1");
  pair.generateKeys();
  return { publicKey: pair.getPublicKey("base64url"), privateKey: Buffer.from(pair.getPrivateKey("hex").padStart(64, "0"), "hex").toString("base64url") };
}

// The address comes from the browser, so only ever call a real push service.
// Otherwise someone could have our server send requests anywhere they like.
const PUSH_HOSTS = ["fcm.googleapis.com", "push.services.mozilla.com", "push.apple.com", "notify.windows.com"];
export function isPushEndpoint(value: string): boolean {
  let url: URL;
  try { url = new URL(value); } catch { return false; }
  return value.length <= 1000 && url.protocol === "https:" && !url.port && !url.username && !url.password
    && PUSH_HOSTS.some((h) => url.hostname === h || url.hostname.endsWith(`.${h}`));
}

// "fixed" is only for checking this against the example in RFC 8291.
export function encryptPush(text: string, to: Pick<PushTarget, "p256dh" | "auth">, fixed?: { salt: string; privateKey: string }): Buffer {
  const theirs = bytes(to.p256dh), auth = bytes(to.auth);
  if (theirs.length !== 65 || theirs[0] !== 4 || auth.length !== 16) throw new Error("bad push keys");
  const pair = createECDH("prime256v1");
  if (fixed) pair.setPrivateKey(bytes(fixed.privateKey)); else pair.generateKeys();
  const ours = pair.getPublicKey(), salt = fixed ? bytes(fixed.salt) : randomBytes(16);
  const key = hkdf(pair.computeSecret(theirs), auth, Buffer.concat([Buffer.from("WebPush: info\0"), theirs, ours]), 32);
  const cipher = createCipheriv("aes-128-gcm", hkdf(key, salt, "Content-Encoding: aes128gcm\0", 16), hkdf(key, salt, "Content-Encoding: nonce\0", 12));
  const size = Buffer.alloc(4);
  size.writeUInt32BE(4096);
  return Buffer.concat([salt, size, Buffer.from([ours.length]), ours, cipher.update(text, "utf8"), cipher.update(Buffer.from([2])), cipher.final(), cipher.getAuthTag()]);
}

export function pushAuthorization(endpoint: string, keys: PushKeys, contact: string, now = Date.now()): string {
  const pub = bytes(keys.publicKey);
  const part = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const body = `${part({ typ: "JWT", alg: "ES256" })}.${part({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: contact })}`;
  const key = createPrivateKey({ format: "jwk", key: { kty: "EC", crv: "P-256", x: pub.subarray(1, 33).toString("base64url"), y: pub.subarray(33).toString("base64url"), d: keys.privateKey } });
  return `vapid t=${body}.${sign("sha256", Buffer.from(body), { key, dsaEncoding: "ieee-p1363" }).toString("base64url")}, k=${keys.publicKey}`;
}
