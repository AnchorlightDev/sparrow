import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { errorText, sentence } from "./text";

describe("messages to people", () => {
  it("starts with a capital and ends once", () => {
    expect(sentence("that code did not match")).toBe("That code did not match.");
    expect(sentence("slow mode is on. Wait 5 more seconds")).toBe("Slow mode is on. Wait 5 more seconds.");
    for (const done of ["Saved.", "Welcome!", "Really?", ""]) expect(sentence(done)).toBe(done);
    expect(errorText(new Error("no such role"), "Could not save")).toBe("No such role.");
    expect(errorText(null, "Could not save")).toBe("Could not save.");
  });
  it("never shows a raw error, or a fixed message without its full stop", () => {
    const dir = new URL("./", import.meta.url);
    for (const f of readdirSync(dir).filter((n) => /\.tsx$/.test(n))) {
      const code = readFileSync(new URL(f, dir), "utf8");
      expect(code.match(/instanceof Error \? \w+\.message/g), f).toBeNull();
      const fixed = [...code.matchAll(/\b(?:setToast|setNotice|setError|setErr|setMsg|setVerifyMsg|setSettingsMsg|setSettingsErr|setAddError|onProblem|onDone|changed)\((?:"([^"]+)"|`([^`]+)`)\)/g)].map((m) => m[1] ?? m[2]!);
      expect(fixed.filter((t) => !/[.!?]$/.test(t)), f).toEqual([]);
    }
  });
});
