import { describe, it, expect } from "vitest";
import { signToken, verifyToken, fileUrl, verifyFileUrl, type TokenPayload, tokenSecret } from "./token";

const SECRET = "test-secret-key";
const base: TokenPayload = { userId: "u1", displayName: "Ada", exp: Date.now() + 60_000 };

describe("token", () => {
  it("round-trips a valid token", () => {
    const p = verifyToken(signToken(base, SECRET), SECRET);
    expect(p?.userId).toBe("u1");
  });
  it("rejects a different secret", () => {
    expect(verifyToken(signToken(base, SECRET), "other")).toBeNull();
  });
  it("rejects a tampered body (privilege escalation)", () => {
    const sig = signToken(base, SECRET).split(".")[1];
    const forged = Buffer.from(JSON.stringify({ ...base, userId: "u2" })).toString("base64url");
    expect(verifyToken(`${forged}.${sig}`, SECRET)).toBeNull();
  });
  it("rejects an expired token", () => {
    expect(verifyToken(signToken({ ...base, exp: Date.now() - 1 }, SECRET), SECRET)).toBeNull();
  });
  it("rejects malformed input", () => {
    expect(verifyToken("not-a-token", SECRET)).toBeNull();
    expect(verifyToken("", SECRET)).toBeNull();
  });
  it("preserves the mfa scope", () => {
    expect(verifyToken(signToken({ ...base, scope: "mfa" }, SECRET), SECRET)?.scope).toBe("mfa");
  });
});

describe("file links", () => {
  const now = Date.parse("2026-03-04T10:00:00Z");
  const q = new URLSearchParams(fileUrl("f1", SECRET, now).split("?")[1]);
  const exp = q.get("exp")!, sig = q.get("sig")!;
  it("accepts its own link", () => expect(verifyFileUrl("f1", exp, sig, SECRET, now)).toBe(true));
  it("rejects another file, a changed expiry and a wrong secret", () => {
    expect(verifyFileUrl("f2", exp, sig, SECRET, now)).toBe(false);
    expect(verifyFileUrl("f1", String(Number(exp) + 1), sig, SECRET, now)).toBe(false);
    expect(verifyFileUrl("f1", exp, sig, "other", now)).toBe(false);
  });
  it("expires", () => expect(verifyFileUrl("f1", exp, sig, SECRET, now + 3 * 86_400_000)).toBe(false));
});

describe("tokenSecret", () => {
  it("will not run in production without a proper secret", () => {
    const long = "s".repeat(32);
    for (const bad of [undefined, "", "change-me-too"]) expect(() => tokenSecret({ NODE_ENV: "production", GATEWAY_TOKEN_SECRET: bad })).toThrow(/missing or shorter/);
    expect(tokenSecret({ NODE_ENV: "production", GATEWAY_TOKEN_SECRET: long })).toBe(long);
    expect(tokenSecret({})).toBe("dev-secret");
  });
});
