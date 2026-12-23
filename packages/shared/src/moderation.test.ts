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
  it("matches words that begin or end with a symbol or a letter outside English", () => {
    expect(containsBlockedWord("oh $hit!", ["$hit"])).toBe(true);
    expect(containsBlockedWord("what an a**", ["a**"])).toBe(true);
    expect(containsBlockedWord("c'est \u00c9NORME, vraiment", ["\u00e9norme"])).toBe(true);
    expect(containsBlockedWord("\u044d\u0442\u043e \u043f\u043b\u043e\u0445\u043e.", ["\u043f\u043b\u043e\u0445\u043e"])).toBe(true);
    // The same word typed with a separate accent mark.
    expect(containsBlockedWord("e\u0301norme", ["\u00e9norme"])).toBe(true);
  });
  it("does not match part of a longer word in any alphabet", () => {
    expect(containsBlockedWord("caf\u00e9s", ["caf"])).toBe(false);
    expect(containsBlockedWord("\u043d\u0435\u043f\u043b\u043e\u0445\u043e", ["\u043f\u043b\u043e\u0445\u043e"])).toBe(false);
  });
});
