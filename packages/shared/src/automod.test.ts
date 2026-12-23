import { describe, expect, it } from "vitest";
import { AUTOMOD_OFF, SpamGuard, cleanAutoMod, hasLink, isShouting } from "./automod";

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
  it("treats odd settings as off", () => {
    for (const v of [null, "", "{bad", [], 5, { links: "yes", muteMinutes: 7 }]) expect(cleanAutoMod(v)).toEqual(AUTOMOD_OFF);
    expect(cleanAutoMod('{"links":true,"muteMinutes":60}')).toEqual({ ...AUTOMOD_OFF, links: true, muteMinutes: 60 });
  });
});
