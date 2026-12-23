import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { customEmojiName, emojiNameFrom, isEmoji, isEmojiName } from "./emoji";

describe("custom emoji names", () => {
  it("allows short lowercase names with a letter in them", () => {
    expect(["party", "my_cat2", "a1"].every(isEmojiName)).toBe(true);
    expect(["a", "30", "Party", "has space", "x".repeat(33), "né", ""].some(isEmojiName)).toBe(false);
  });
  it("reads a name from between colons", () => {
    expect([":party:", "party", ":30:", ":a b:", "👍"].map(customEmojiName)).toEqual(["party", null, null, null, null]);
  });
  it("suggests a name from a file", () => {
    expect(emojiNameFrom("My Cat (1).final.PNG")).toBe("my_cat_1_final");
  });
});

describe("ordinary emoji", () => {
  it("accepts every one the picker offers", () => {
    const table = /const TABLE = `([^`]+)`/.exec(readFileSync(new URL("../../../apps/web/src/emoji.tsx", import.meta.url), "utf8"))![1]!;
    const chars = table.split("|").map((row) => row.split(" ")[0]!);
    expect(chars.length).toBeGreaterThan(50);
    expect(chars.filter((c) => !isEmoji(c))).toEqual([]);
  });
  it("accepts skin tones, joined emoji, flags and keycaps, and nothing else", () => {
    const family = ["\u{1F468}", "\u{1F469}", "\u{1F467}", "\u{1F466}"].join("\u200D");
    for (const c of ["\u{1F44D}\u{1F3FD}", family, "\u{1F1E6}\u{1F1FA}", "1\uFE0F\u20E3", "\u2764\uFE0F\u200D\u{1F525}"]) expect(isEmoji(c), c).toBe(true);
    for (const c of ["", "x", "1", "hello", "buy now", "\u{1F44D}\u{1F44D}", "\u{1F44D} hi", "\u200D", "\uFE0F"]) expect(isEmoji(c), c).toBe(false);
  });
});
