import { describe, it, expect } from "vitest";
import { generateSecret, verifyTotp, totpCode, recoveryCode, emailCode, otpauthURL } from "./totp";

describe("totp", () => {
  it("generates a base32 secret", () => {
    const s = generateSecret();
    expect(s).toMatch(/^[A-Z2-7]+$/);
    expect(s.length).toBeGreaterThanOrEqual(30);
  });
  it("verifies a current code", () => {
    const s = generateSecret();
    expect(verifyTotp(s, totpCode(s))).toBe(true);
  });
  it("accepts a code one step away within the window", () => {
    const s = generateSecret();
    expect(verifyTotp(s, totpCode(s, 30, -1), 1)).toBe(true);
  });
  it("rejects a code outside the window", () => {
    const s = generateSecret();
    expect(verifyTotp(s, totpCode(s, 30, -5), 1)).toBe(false);
  });
  it("rejects a wrong code", () => {
    const s = generateSecret();
    const real = totpCode(s);
    const wrong = real.slice(0, 5) + (real[5] === "0" ? "1" : "0");
    expect(verifyTotp(s, wrong, 0)).toBe(false);
  });
  it("rejects malformed codes", () => {
    const s = generateSecret();
    expect(verifyTotp(s, "12")).toBe(false);
    expect(verifyTotp(s, "abcdef")).toBe(false);
    expect(verifyTotp(s, "")).toBe(false);
  });
  it("recovery codes look like XXXXX-XXXXX", () => {
    expect(recoveryCode()).toMatch(/^[A-Z2-7]{5}-[A-Z2-7]{5}$/);
  });
  it("email codes are six digits", () => {
    expect(emailCode()).toMatch(/^\d{6}$/);
  });
  it("builds an otpauth URL", () => {
    expect(otpauthURL("a@b.com", generateSecret())).toContain("otpauth://totp/");
  });
});
