import { describe, expect, it } from "vitest";
import { AUTOMOD_DEFAULT, SYSTEM_LIST_EMPTY, builtInWords, cleanSystemList, mentionsSite, STARTER_WORDS, SpamGuard, cleanAutoMod, cleanSite, hasLink, isShouting, linkProblem } from "./automod";

describe("automatic moderation", () => {
  it("spots links but not ordinary text", () => {
    for (const t of ["see https://a.b/c", "HTTP://X.CO", "www.example.com", "join discord.gg/abc now"]) expect(hasLink(t), t).toBe(true);
    for (const t of ["thanks.see you", "e.g./i.e.", "and/or", "version 1.5/2", "3.14", "what...? yes"]) expect(hasLink(t), t).toBe(false);
  });
  it("spots shouting but not short or caseless text", () => {
    expect(isShouting("WHY WOULD YOU DO THAT")).toBe(true);
    for (const t of ["LOL OK", "NASA and the BBC made a programme", "これはテストですこれはテストです", ""]) expect(isShouting(t), t).toBe(false);
  });
  it("spots bursts and repeats, then forgets them", () => {
    const g = new SpamGuard();
    for (let i = 0; i < 5; i++) expect(g.isSpam("a", `line ${i}`, 1000 + i)).toBe(false);
    expect(g.isSpam("a", "line 6", 1010)).toBe(true);
    expect(g.isSpam("b", "line 6", 1010)).toBe(false); // someone else
    expect(g.isSpam("a", "line 6", 7000)).toBe(false);
    for (const at of [0, 10_000, 20_000]) expect(g.isSpam("c", "Buy now", at)).toBe(false);
    expect(g.isSpam("c", " BUY  now ", 30_000)).toBe(true);
    expect(g.isSpam("c", "buy now", 90_000)).toBe(false);
    for (const at of [0, 10_000, 20_000, 30_000]) expect(g.isSpam("d", "", at)).toBe(false); // files with no text
  });
  it("asks for a mute on the third refusal in ten minutes", () => {
    const g = new SpamGuard();
    expect([g.strike("a", 0), g.strike("a", 1), g.strike("a", 2), g.strike("a", 3)]).toEqual([false, false, true, false]);
    expect([g.strike("b", 0), g.strike("b", 1), g.strike("b", 700_000)]).toEqual([false, false, false]);
  });
  it("starts with the word and link filters on, and keeps what a nest chose", () => {
    for (const v of [null, "", "{}", "{bad", [], 5, { links: "yes", muteMinutes: 7 }]) expect(cleanAutoMod(v)).toEqual(AUTOMOD_DEFAULT);
    const off = { ...AUTOMOD_DEFAULT, words: false, links: false };
    expect(cleanAutoMod(JSON.stringify(off))).toEqual(off);
    // Saved before there were modules, when links meant every link.
    expect(cleanAutoMod('{"links":true,"caps":false,"spam":false,"muteMinutes":60}')).toEqual({ ...AUTOMOD_DEFAULT, linkMode: "all", muteMinutes: 60 });
    expect(cleanAutoMod('{"links":false,"caps":true,"spam":false,"muteMinutes":0}')).toEqual({ ...AUTOMOD_DEFAULT, caps: true });
    expect(cleanAutoMod({ blockedSites: ["https://www.Bad.com/x", "bad.com", "nope", 5] }).blockedSites).toEqual(["bad.com"]);
    expect(cleanAutoMod({ blockedSites: Array.from({ length: 150 }, (_, i) => `s${i}.com`) }).blockedSites).toHaveLength(100);
  });
  it("reads a site however it is typed", () => {
    for (const s of ["example.com", " HTTPS://www.Example.com/a?b ", "example.com."]) expect(cleanSite(s), s).toBe("example.com");
    for (const s of ["", "example", "two words.com", "ftp://x", null]) expect(cleanSite(s), String(s)).toBeNull();
  });
  it("blocks tracking sites and the nest's own list, and nothing else", () => {
    const rules = { ...AUTOMOD_DEFAULT, blockedSites: ["bad.com"] };
    for (const t of ["https://grabify.link/ABC", "bad.com", "go to www.BAD.com.", "https://a.bad.com/x", "https://me@bad.com/", "b\u200bad.com/x", "\uff42ad.com/x", "https://bad\u3002com/x", "https://bad%2ecom/x", "*https://ok.com*https://bad%2ecom/"]) expect(linkProblem(t, rules), t).toMatch(/not allowed/);
    for (const t of ["https://example.com", "notbad.com", "https://bad.com.au/", "bad.community", "not bad. come on", "https://discord.gg/abc"]) expect(linkProblem(t, rules), t).toBeNull();
    expect(linkProblem("https://grabify.link/ABC", { ...rules, links: false })).toBeNull();
  });
  it("can block every link except to allowed sites", () => {
    const rules = { ...AUTOMOD_DEFAULT, linkMode: "all" as const, allowedSites: ["good.com"] };
    for (const t of ["https://good.com/a", "www.good.com and https://x.good.com", "no links here", "see https://good.com, thanks", "(https://good.com)", "**https://good.com**", "https://good.com/a*b*c", "good.com/x!", "https://good.com/web/https://other.com", "wait...or/and"]) expect(linkProblem(t, rules), t).toBeNull();
    for (const t of ["https://other.com", "https://good.com https://other.com", "https://notgood.com", "https://good.com@other.com/", "*https://good.com/*https://other.com", "*https://other.com*.good.com/", "https://good.com_x.other.com", "https://good.com,other.com", ".other.com/x", "-other.com/x", "https://good.com.other.com/"]) expect(linkProblem(t, rules), t).toMatch(/only links to some sites/);
    expect(linkProblem("https://good.com", { ...rules, allowedSites: [] })).toMatch(/^links are not allowed/);
    for (const t of ["a-".repeat(12_000), "a.".repeat(12_000), "\u33c2".repeat(12_000), "https://good.com/".repeat(1_400), `https://${"!".repeat(20_000)}a`]) {
      const from = performance.now(); linkProblem(t, rules); expect(performance.now() - from, t.slice(0, 6)).toBeLessThan(500);
    }
  });
  it("follows the system list", () => {
    for (const v of [null, undefined, "", "{bad", "null", "[]", "{}"]) expect(cleanSystemList(v)).toEqual(SYSTEM_LIST_EMPTY);
    const system = cleanSystemList('{"sites":["bad.com",5],"allowed":["bollocks","grabify.link","teapot"]}');
    expect(system).toEqual({ sites: ["bad.com"], allowed: ["bollocks", "grabify.link"] });
    expect(builtInWords(AUTOMOD_DEFAULT)).toContain("bollocks");
    expect(builtInWords(AUTOMOD_DEFAULT, system)).not.toContain("bollocks");
    expect(linkProblem("https://grabify.link/a", AUTOMOD_DEFAULT, system)).toBeNull();
    expect([mentionsSite("go to BAD.com/x", system.sites), mentionsSite("notbad.com", system.sites)]).toEqual([true, false]);
  });
  it("has a starter list the word filter can use", () => {
    for (const w of STARTER_WORDS) expect(w).toBe(w.toLowerCase().trim());
    expect(new Set(STARTER_WORDS).size).toBe(STARTER_WORDS.length);
  });
});
