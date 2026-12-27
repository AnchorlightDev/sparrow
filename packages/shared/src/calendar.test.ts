import { expect, it } from "vitest";
import { calendarText, eventDates } from "./calendar";

const event = { id: "e1", title: "Games", place: null, description: null, startsAt: new Date("2027-03-19T08:00:00Z"), endsAt: new Date("2027-03-19T10:00:00Z"), repeats: null, timezone: null, cancelled: false };
const now = Date.parse("2027-03-10T00:00:00Z");

it("writes the coming dates of a repeating event, at the same time on the clock", () => {
  const dates = eventDates({ ...event, repeats: "weekly", timezone: "Australia/Sydney" }, now);
  expect(dates.length).toBeGreaterThan(20);
  expect(dates[0]!.uid).toBe("e1");
  expect(new Set(dates.map((d) => d.uid)).size).toBe(dates.length);
  // Sydney's clocks go back on 4 April 2027, so 7pm there is an hour later in UTC.
  const at = (n: number) => new Date(dates[n]!.startsAt).toISOString();
  expect([at(1), at(2), at(3)]).toEqual(["2027-03-26T08:00:00.000Z", "2027-04-02T08:00:00.000Z", "2027-04-09T09:00:00.000Z"]);
  expect(new Date(dates[3]!.endsAt!).toISOString()).toBe("2027-04-09T11:00:00.000Z");
});
it("writes one date for the rest, and says when it was cancelled", () => {
  expect(eventDates(event, now)).toHaveLength(1);
  const text = calendarText(eventDates({ ...event, repeats: "weekly", cancelled: true }, now), "My nest; two", now);
  expect(text.match(/BEGIN:VEVENT/g)).toHaveLength(1);
  expect(text).toContain("SUMMARY:Cancelled: Games\r\nSTATUS:CANCELLED\r\n");
  expect(text).toContain("X-WR-CALNAME:My nest\\; two\r\n");
});
