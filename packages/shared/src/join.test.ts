import { describe, it, expect } from "vitest";
import { joinMessage, splitJoinMessage, JOIN_TEMPLATE_COUNT } from "./join";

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
  it("can be split back into the name and the text around it, for every template", () => {
    for (const name of ["Ada", "Welcome, Bob!", "$& has arrived"]) for (let i = 0; i < JOIN_TEMPLATE_COUNT; i++) {
      const text = joinMessage(name, () => i / JOIN_TEMPLATE_COUNT);
      const parts = splitJoinMessage(text)!;
      expect(parts.name).toBe(name);
      expect(parts.before + parts.name + parts.after).toBe(text);
    }
    expect(splitJoinMessage("Pinned a message")).toBeNull();
    expect(splitJoinMessage(" has arrived.")).toBeNull();
  });
});
