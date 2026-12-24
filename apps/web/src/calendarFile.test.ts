import { describe, expect, it } from "vitest";
import { calendarFile, googleCalendarUrl } from "./calendarFile";

const event = { id: "abc", title: "Lunch, games; fun", place: "Hall & garden", description: "Bring:\nfood \\ drink" };
const start = "2026-12-24T10:30:00.000Z", end = "2026-12-24T12:00:00.000Z";
const unfold = (file: string) => file.replace(/\r\n /g, "");

describe("calendar copies of an event", () => {
  it("fills in Google Calendar", () => {
    const q = new URL(googleCalendarUrl(event, start, end)).searchParams;
    expect(Object.fromEntries(q)).toEqual({ action: "TEMPLATE", text: event.title, dates: "20261224T103000Z/20261224T120000Z", location: event.place, details: event.description });
  });
  it("gives an event without an end one hour", () => {
    expect(new URL(googleCalendarUrl(event, start, null)).searchParams.get("dates")).toBe("20261224T103000Z/20261224T113000Z");
    expect(calendarFile(event, start, null)).toContain("DTEND:20261224T113000Z\r\n");
  });
  it("writes a file with its text escaped", () => {
    const file = unfold(calendarFile(event, start, end));
    expect(file).toContain("DTSTART:20261224T103000Z\r\n");
    expect(file).toContain("SUMMARY:Lunch\\, games\\; fun\r\n");
    expect(file).toContain("DESCRIPTION:Bring:\\nfood \\\\ drink\r\n");
  });
  it("does not let text add its own lines", () => {
    expect(calendarFile({ ...event, title: "Hi\r\nBEGIN:VALARM\rX" }, start, end)).not.toMatch(/[\r\n](BEGIN:VALARM|X)/);
  });
  it("keeps lines to 75 bytes without breaking letters", () => {
    const title = "Caf\u00e9 \u{1F426} ".repeat(30), file = calendarFile({ ...event, title }, start, end);
    for (const line of file.split("\r\n")) expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
    expect(unfold(file)).toContain(`SUMMARY:${title}`);
  });
  it("gives each date of a repeating event its own id", () => {
    const uid = (at: string) => /UID:.*/.exec(calendarFile(event, at, null))![0];
    expect(uid(start)).not.toBe(uid("2026-12-31T10:30:00.000Z"));
  });
});
