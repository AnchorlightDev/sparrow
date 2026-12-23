import { describe, it, expect } from "vitest";
import { parseSearch, isSearchable } from "./search";

describe("parseSearch", () => {
  it("splits filters from text", () => {
    expect(parseSearch("from:@Ada in:#General has:image picnic photos after:2026-01-02"))
      .toEqual({ text: "picnic photos", from: "ada", in: "general", has: ["image"], after: "2026-01-02" });
  });
  it("keeps unknown or invalid filters as text", () => {
    expect(parseSearch("has:cheese before:2026-13-40 note:this").text).toBe("has:cheese before:2026-13-40 note:this");
  });
  it("needs two characters or a filter", () => {
    expect(isSearchable(parseSearch("a"))).toBe(false);
    expect(isSearchable(parseSearch("from:ada"))).toBe(true);
  });
});
