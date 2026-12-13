import { describe, it, expect } from "vitest";
import { signToken, verifyToken, type TokenPayload } from "./token";

const SECRET = "test-secret-key";
const base: TokenPayload = { userId: "u1", displayName: "Ada", exp: Date.now() + 60_000, role: "member" };

describe("token", () => {
  it("round-trips a valid token", () => {
    const p = verifyToken(signToken(base, SECRET), SECRET);
    expect(p?.userId).toBe("u1");
    expect(p?.role).toBe("member");
  });
  it("rejects a different secret", () => {
    expect(verifyToken(signToken(base, SECRET), "other")).toBeNull();
  });
  it("rejects a tampered body (privilege escalation)", () => {
    const sig = signToken(base, SECRET).split(".")[1];
    const forged = Buffer.from(JSON.stringify({ ...base, role: "admin" })).toString("base64url");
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
