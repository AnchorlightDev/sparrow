import { describe, it, expect } from "vitest";
import { containsBlockedWord } from "./moderation";

describe("word filter", () => {
  it("matches a blocked word as a whole word, case-insensitively", () => {
    expect(containsBlockedWord("that is BADWORD here", ["badword"])).toBe(true);
    expect(containsBlockedWord("Badword!", ["badword"])).toBe(true);
  });
  it("does not match inside a larger word", () => {
    expect(containsBlockedWord("classic scunthorpe", ["cunt"])).toBe(false);
  });
  it("returns false when nothing matches", () => {
    expect(containsBlockedWord("a clean message", ["spam", "scam"])).toBe(false);
  });
  it("handles an empty filter list", () => {
    expect(containsBlockedWord("anything", [])).toBe(false);
  });
  it("treats filter words with regex metacharacters literally", () => {
    expect(containsBlockedWord("buy v!agra now", ["v!agra"])).toBe(true);
    expect(containsBlockedWord("anything at all", ["a.*c"])).toBe(false);
  });
});
