import { expect, it } from "vitest";
import { cleanEventTimes } from "./events";

it("accepts sensible times and explains the rest", () => {
  const now = Date.parse("2027-01-01T00:00:00Z"), t = (s: unknown, e: unknown = null) => cleanEventTimes(s, e, now);
  expect(t("2027-01-02T19:00:00+11:00")).toEqual({ startsAt: new Date("2027-01-02T08:00:00Z"), endsAt: null });
  expect(t("2027-01-02T08:00:00Z", "2027-01-02T10:00:00Z")).toMatchObject({ endsAt: new Date("2027-01-02T10:00:00Z") });
  for (const bad of [undefined, 5, "soon", "2027-01-02T08:00", "2027-13-40T08:00:00Z"]) expect(t(bad), String(bad)).toMatch(/when it starts/); // a time needs its zone
  expect(t("2026-12-31T00:00:00Z")).toMatch(/future/);
  expect(t("2030-01-01T00:00:00Z")).toMatch(/two years/);
  expect(t("2027-01-02T08:00:00Z", "2027-01-02T08:00:00Z")).toMatch(/after it starts/);
  expect(t("2027-01-02T08:00:00Z", "2027-02-02T08:00:00Z")).toMatch(/two weeks/);
});
