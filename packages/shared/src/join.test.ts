import { describe, it, expect } from "vitest";
import { joinMessage, JOIN_TEMPLATE_COUNT } from "./join";

describe("joinMessage", () => {
  it("includes the member name", () => {
    expect(joinMessage("shadowolf", () => 0)).toContain("shadowolf");
  });
  it("is deterministic for a given rng", () => {
    expect(joinMessage("Ada", () => 0)).toBe(joinMessage("Ada", () => 0));
  });
  it("can reach every template", () => {
    const seen = new Set<string>();
    for (let i = 0; i < JOIN_TEMPLATE_COUNT; i++) seen.add(joinMessage("X", () => i / JOIN_TEMPLATE_COUNT));
    expect(seen.size).toBe(JOIN_TEMPLATE_COUNT);
  });
  it("clamps rng at the upper boundary without crashing", () => {
    expect(joinMessage("Y", () => 1)).toContain("Y");
    expect(typeof joinMessage("Y", () => 0.999999)).toBe("string");
  });
});
