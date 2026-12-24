import { describe, expect, it } from "vitest";
import type { NestEvent } from "@sparrow/shared";
import { datesByDay, dayKey, monthGrid, weekStart } from "./calendar";

// Times are made from local dates, so these hold in any time zone the tests run in.
const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const at = (y: number, m: number, d: number, h = 10) => new Date(y, m - 1, d, h).toISOString();
const event = (over: Partial<NestEvent>): NestEvent => ({ id: "e", title: "E", description: null, place: null, startsAt: at(2027, 1, 3), endsAt: null, repeats: null, timezone: zone, cancelled: false, createdBy: null, going: [], interested: [], mine: null, ...over });
const on = (list: NestEvent[], month: number) => [...datesByDay(list, monthGrid(2027, month - 1, 1), zone)].filter(([, dates]) => dates.length).map(([day]) => day);

describe("the events calendar", () => {
  it("covers a month in whole weeks", () => {
    const jan = monthGrid(2027, 0, 1).map(dayKey);
    expect([jan[0], jan.at(-1), jan.length]).toEqual(["2026-12-28", "2027-01-31", 35]);
    expect(dayKey(monthGrid(2027, 0, 0)[0]!)).toBe("2026-12-27");
    expect(monthGrid(2027, 1, 1)).toHaveLength(28); // February 2027 starts on a Monday
    for (let m = 0; m < 12; m++) { const days = monthGrid(2027, m, 1).map(dayKey); expect(new Set(days).size).toBe(days.length); }
    expect([weekStart("en-US"), weekStart("en-AU"), weekStart("not a locale")].every((n) => n === 0 || n === 1)).toBe(true);
  });
  it("puts events on their days, and long ones on each day", () => {
    expect(on([event({})], 1)).toEqual(["2027-01-03"]);
    expect(on([event({})], 2)).toEqual([]);
    expect(on([event({ endsAt: at(2027, 1, 5) })], 1)).toEqual(["2027-01-03", "2027-01-04", "2027-01-05"]);
    expect(on([event({ endsAt: at(2027, 1, 4, 0) })], 1)).toEqual(["2027-01-03"]);
    const two = datesByDay([event({ id: "late", startsAt: at(2027, 1, 3, 18) }), event({ id: "early" })], monthGrid(2027, 0, 1), zone).get("2027-01-03")!;
    expect(two.map((d) => d.event.id)).toEqual(["early", "late"]);
  });
  it("shows the dates a repeating event is still to have", () => {
    const weekly = event({ repeats: "weekly", endsAt: at(2027, 1, 3, 11) });
    expect(on([weekly], 1)).toEqual(["2027-01-03", "2027-01-10", "2027-01-17", "2027-01-24", "2027-01-31"]);
    expect(on([weekly], 3)).toEqual(["2027-03-07", "2027-03-14", "2027-03-21", "2027-03-28", "2027-04-04"]);
    const dates = datesByDay([weekly], monthGrid(2027, 0, 1), zone);
    expect(dates.get("2027-01-03")).toMatchObject([{ later: false }]);
    expect(dates.get("2027-01-10")).toMatchObject([{ later: true, startsAt: at(2027, 1, 10), endsAt: at(2027, 1, 10, 11) }]);
    expect(on([event({ repeats: "weekly", cancelled: true })], 1)).toEqual(["2027-01-03"]);
    // Counted from the real one each time, so a short month does not move the ones after it.
    expect(on([event({ startsAt: at(2027, 1, 31), repeats: "monthly_date" })], 5)).toEqual(["2027-05-31"]);
  });
});
