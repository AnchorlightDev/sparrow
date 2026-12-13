import { describe, it, expect } from "vitest";
import { hashPassword, verifyPassword } from "./auth";

describe("password hashing", () => {
  it("verifies a correct password", () => {
    const h = hashPassword("correct horse battery staple");
    expect(verifyPassword("correct horse battery staple", h)).toBe(true);
  });
  it("rejects a wrong password", () => {
    expect(verifyPassword("wrong", hashPassword("s3cret"))).toBe(false);
  });
  it("salts, so the same password hashes differently", () => {
    expect(hashPassword("abc")).not.toBe(hashPassword("abc"));
  });
  it("rejects a malformed stored hash", () => {
    expect(verifyPassword("abc", "")).toBe(false);
    expect(verifyPassword("abc", "nosalt")).toBe(false);
  });
});
