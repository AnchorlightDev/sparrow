import { describe, expect, it } from "vitest";
import { customEmojiName, emojiNameFrom, isEmojiName } from "./emoji";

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
