import { beforeEach, describe, expect, it, vi } from "vitest";

// A stand-in for the browser's history. Going back answers a moment later, as it does for real.
function browser(steps: { state: object | null; page: number }[], knowsWhatIsBehind = true) {
  let index = steps.length - 1;
  const heard = new Set<() => void>();
  const win = {
    history: {
      get state() { return steps[index]!.state; },
      replaceState: (state: object) => { steps[index]!.state = state; },
      back: () => { setTimeout(() => { index = Math.max(0, index - 1); [...heard].forEach((f) => f()); }, 5); }
    },
    location: { replace: vi.fn() },
    addEventListener: (_: string, f: () => void) => heard.add(f),
    removeEventListener: (_: string, f: () => void) => heard.delete(f),
    setTimeout, clearTimeout,
    ...(knowsWhatIsBehind ? { navigation: { get currentEntry() { return { index }; }, entries: () => steps.map((s) => ({ sameDocument: s.page === steps[index]!.page })) } } : {})
  };
  vi.stubGlobal("window", win);
  return { win, at: () => index };
}

describe("going back", () => {
  beforeEach(() => { vi.resetModules(); });
  const old = { state: null, page: 1 }, list = { state: null, page: 2 };
  const chat = () => ({ state: { chat: true }, page: 2 });

  for (const newer of [true, false]) {
    it(`goes back once however often it is tapped, in ${newer ? "newer" : "older"} browsers`, async () => {
      const b = browser([old, list, chat()], newer);
      const { stepBack } = await import("./back");
      await Promise.all([stepBack("chat"), stepBack("chat"), stepBack("chat")]);
      await new Promise((r) => setTimeout(r, 30));
      expect(b.at()).toBe(1);
      await stepBack("chat"); // already on the list
      expect(b.at()).toBe(1);
    });
  }
  it("never goes back to an older page", async () => {
    const b = browser([old, chat()]);
    const { stepBack } = await import("./back");
    await stepBack("chat");
    expect(b.at()).toBe(1);
    expect(b.win.history.state).toEqual({ chat: undefined });
  });
  it("leaves its own steps behind before loading another page", async () => {
    const b = browser([list, chat(), { state: { chat: true, window: true }, page: 2 }]);
    const { replacePage } = await import("./back");
    await replacePage("/login");
    expect(b.at()).toBe(0);
    expect(b.win.location.replace).toHaveBeenCalledWith("/login");
  });
});
