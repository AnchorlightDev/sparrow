import { expect, it } from "vitest";
import { cleanEventTimes, nextStart, repeatChoices, repeatText, type EventRepeat } from "./events";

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

it("finds when a repeating event is on next", () => {
  const next = (at: string, how: EventRepeat, zone = "Australia/Sydney", now = "2000-01-01T00:00:00Z") => nextStart(new Date(at), how, zone, Date.parse(now)).toISOString();
  expect(next("2027-01-03T10:00:00+11:00", "weekly")).toBe("2027-01-09T23:00:00.000Z");
  expect(next("2027-01-03T10:00:00+11:00", "fortnightly")).toBe("2027-01-16T23:00:00.000Z");
  // Still 10 in the morning after the clocks go back (4 April 2027) and forward (3 October 2027).
  expect(next("2027-03-28T10:00:00+11:00", "weekly")).toBe(new Date("2027-04-04T10:00:00+10:00").toISOString());
  expect(next("2027-09-26T10:00:00+10:00", "weekly")).toBe(new Date("2027-10-03T10:00:00+11:00").toISOString());
  expect(next("2027-03-07T09:00:00-05:00", "weekly", "America/New_York")).toBe(new Date("2027-03-14T09:00:00-04:00").toISOString());
  // Half past two does not exist on 3 October 2027, so that one is skipped and the time stays right after it.
  expect(next("2027-09-26T02:30:00+10:00", "weekly")).toBe(new Date("2027-10-10T02:30:00+11:00").toISOString());
  // Counting starts near now, and must land where going one at a time does.
  for (const how of ["weekly", "fortnightly", "monthly_date", "monthly_weekday", "monthly_last"] as const) for (const start of ["2024-01-31T10:00:00+11:00", "2024-02-26T23:30:00+11:00"]) {
    let one = nextStart(new Date(start), how, "Australia/Sydney", 0);
    for (let n = 0; n < 60; n++) { const after = nextStart(new Date(start), how, "Australia/Sydney", one.getTime()); expect(after.getTime() - one.getTime()).toBeGreaterThan(6 * 86_400_000); expect(nextStart(new Date(start), how, "Australia/Sydney", after.getTime() - 1)).toEqual(after); one = after; }
  }
  // After a long gap it carries on from now, not from where it stopped.
  expect(next("2027-01-03T10:00:00+11:00", "weekly", undefined, "2027-02-01T00:00:00Z")).toBe("2027-02-06T23:00:00.000Z");
  const utc = (at: string, how: EventRepeat) => next(`${at}T12:00:00Z`, how, "UTC").slice(0, 10);
  expect(utc("2027-12-24", "monthly_date")).toBe("2028-01-24");
  expect(utc("2027-01-31", "monthly_date")).toBe("2027-03-31"); // there is no 31 February
  expect(utc("2028-02-29", "monthly_date")).toBe("2028-03-29");
  expect(utc("2027-01-03", "monthly_weekday")).toBe("2027-02-07"); // first Sundays
  expect(utc("2027-01-28", "monthly_weekday")).toBe("2027-02-25"); // fourth Thursdays
  expect(utc("2027-01-31", "monthly_last")).toBe("2027-02-28"); // last Sundays
  expect(utc("2027-04-25", "monthly_last")).toBe("2027-05-30");
});
it("says how it repeats, and offers only what fits the date", () => {
  const say = (how: EventRepeat, day: string) => repeatText(how, `${day}T12:00:00Z`, "UTC");
  expect(say("weekly", "2027-01-03")).toBe("Every week");
  expect(["01", "02", "03", "11", "13", "22", "30"].map((d) => say("monthly_date", `2027-01-${d}`).split(" ").pop())).toEqual(["1st", "2nd", "3rd", "11th", "13th", "22nd", "30th"]);
  expect(say("monthly_weekday", "2027-01-03")).toBe("Every month on the first Sunday");
  expect(say("monthly_last", "2027-01-31")).toBe("Every month on the last Sunday");
  // The date is the one where the event is, not where the reader is.
  expect(repeatText("monthly_date", "2027-01-02T23:00:00Z", "Australia/Sydney")).toBe("Every month on the 3rd");
  const monthly = (day: string) => repeatChoices(`${day}T12:00:00Z`, "UTC").slice(3);
  expect([monthly("2027-01-03"), monthly("2027-01-28"), monthly("2027-01-31")]).toEqual([["monthly_weekday"], ["monthly_weekday", "monthly_last"], ["monthly_last"]]);
});
