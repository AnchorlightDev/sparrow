import { describe, it, expect } from "vitest";
import { AUTOMOD_DEFAULT, builtInWords } from "./automod";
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

describe("disguised words", () => {
  const all = builtInWords(AUTOMOD_DEFAULT);
  const caught = (t: string) => containsBlockedWord(t, [], all);
  it("sees through swapped, stretched, split and look-alike letters", () => {
    for (const t of ["sh1t", "$h!t", "SH*T happens", "shiiiiiiiit", "fuuck", "fvck", "f.u.c.k off", "you s h i t", "f-u-c-k", "f*u*c*k", "_shit_", "_kys_", "**shit**", "$$hit", "so,$hit", "sh\u200bit", "sh\u00edt", "\u0455h\u0456t", "\uff53\uff48\uff49\uff54", "k1ll  yourself", "b1tch!", "assh0le"]) expect(caught(t), t).toBe(true);
  });
  it("leaves ordinary messages alone", () => {
    for (const t of [
      "Good morning everyone, church starts at ten", "The Scunthorpe match was great", "Does anyone want to kill the ender dragon tonight", "Jesus died on the cross for our sins",
      "asdkjh qwe zxmn", "I will push it later", "Meet at 5h17", "Niger and Nigeria", "what the hell", "he descended into hell", "before the cock crows twice", "she rode on an ass", "a class pass", "assassin", "Dick and Jane",
      "spic and span", "Spic-and-span!", "spic 'n' span", "a bastard shall not enter", "shitake or shiitake mushrooms", "J a m e s", "A. B. C. D. E.", "go ok", "1111 !!!! ****", "x = a*b*c*d", "https://example.com/a1b2c3"
    ]) expect(caught(t), t).toBe(false);
  });
  it("is careful with a nest's own words", () => {
    expect(containsBlockedWord("b4dgers", ["badgers"])).toBe(true);
    expect(containsBlockedWord("looooser", ["loser"])).toBe(true);
    expect(containsBlockedWord("loose ends", ["lose"])).toBe(false);
    expect(containsBlockedWord("good", ["god"])).toBe(false);
    expect(containsBlockedWord("A5 paper", ["as"])).toBe(false);
  });
  it("uses only the lists that are switched on", () => {
    expect(containsBlockedWord("shit", [], builtInWords({ ...AUTOMOD_DEFAULT, swearing: false }))).toBe(false);
    expect(builtInWords({ ...AUTOMOD_DEFAULT, words: false })).toEqual([]);
  });
  it("stays quick on long and awkward messages", () => {
    const long = ["!".repeat(18_000), "1".repeat(18_000), "s h i ".repeat(3_000), "fu ".repeat(6_000), "assh ".repeat(3_600), "$s".repeat(12_000), "5s".repeat(12_000), "a@".repeat(12_000), "!i".repeat(12_000), "$ s ".repeat(6_000), "f_".repeat(12_000)];
    caught("warm up");
    for (const t of long) { const from = performance.now(); caught(t); expect(performance.now() - from, t.slice(0, 6)).toBeLessThan(500); }
  });
});
