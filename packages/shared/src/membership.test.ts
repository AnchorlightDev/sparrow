import { describe, expect, it } from "vitest";
import { messageTooLong, wordCount } from "./membership";

const words = (n: number) => Array(n).fill("bird").join(" ");

describe("message length", () => {
  it("counts words by the spaces and lines between them", () => {
    expect(wordCount("")).toBe(0);
    expect(wordCount("  one two\n\nthree ")).toBe(3);
  });
  it("allows 1,000 words, and 3,000 with Songbird", () => {
    expect(messageTooLong(words(1000), false)).toBeNull();
    expect(messageTooLong(words(1001), false)).toMatch(/1,000 words.*Songbird.*3,000/);
    expect(messageTooLong(words(3000), true)).toBeNull();
    expect(messageTooLong(words(3001), true)).toBe("messages can be up to 3,000 words");
  });
  it("also limits characters, so one endless word cannot get through", () => {
    expect(messageTooLong("a".repeat(8000), false)).toBeNull();
    expect(messageTooLong("a".repeat(8001), false)).toMatch(/8,000 characters/);
    expect(messageTooLong("a".repeat(24_001), true)).toMatch(/24,000 characters/);
  });
  it("lets an older long message be edited, but not made longer", () => {
    expect(messageTooLong(words(1999), false, words(2000))).toBeNull();
    expect(messageTooLong(words(2001), false, words(2000))).not.toBeNull();
  });
});
