import { describe, expect, it } from "vitest";
import { agoOf, timeOf } from "./text";

describe("times in the list of conversations", () => {
  it("gets shorter detail the further back it was", () => {
    const now = new Date(2026, 11, 24, 9, 0), at = (...d: [number, number, number, number]) => new Date(...d).toISOString();
    expect(agoOf(at(2026, 11, 24, 7), now)).toBe(timeOf(at(2026, 11, 24, 7)));
    expect(agoOf(at(2026, 11, 23, 23), now)).toBe(new Date(2026, 11, 23).toLocaleDateString([], { weekday: "short" }));
    expect(agoOf(at(2026, 10, 2, 7), now)).not.toMatch(/2026/);
    expect(agoOf(at(2025, 10, 2, 7), now)).toMatch(/2025/);
  });
});
