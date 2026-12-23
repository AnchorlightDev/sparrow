import { describe, expect, it } from "vitest";
import { limiter } from "./limits.js";

describe("limiter", () => {
  it("stops after the allowed tries, per account, until the time is up", () => {
    let now = 0;
    const tries = limiter(2, 1000, () => now);
    expect([tries.allow("a"), tries.allow("a"), tries.allow("a"), tries.allow("b")]).toEqual([true, true, false, true]);
    now = 999; expect(tries.allow("a")).toBe(false);
    now = 1000; expect(tries.allow("a")).toBe(true);
  });
  it("starts again after a success", () => {
    const tries = limiter(1, 1000);
    tries.allow("a"); tries.clear("a");
    expect(tries.allow("a")).toBe(true);
  });
});
