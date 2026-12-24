// Copies of an event for someone's own calendar. They are copies of one date, so
// a change made in Sparrow later does not reach them.
import type { NestEvent } from "@sparrow/shared";

const HOUR = 3_600_000;
type Copied = Pick<NestEvent, "id" | "title" | "place" | "description">;

// 2026-12-24T10:30:00.000Z becomes 20261224T103000Z, the form both kinds need.
const stamp = (at: string | number) => new Date(at).toISOString().replace(/\.\d+|[-:]/g, "");
// Calendars want an end, so an event without one is given an hour.
const endOf = (startsAt: string, endsAt: string | null) => endsAt ?? new Date(Date.parse(startsAt) + HOUR).toISOString();

export function googleCalendarUrl(e: Copied, startsAt: string, endsAt: string | null): string {
  const q = new URLSearchParams({ action: "TEMPLATE", text: e.title, dates: `${stamp(startsAt)}/${stamp(endOf(startsAt, endsAt))}` });
  if (e.place) q.set("location", e.place);
  if (e.description) q.set("details", e.description);
  return `https://calendar.google.com/calendar/render?${q}`;
}

const escaped = (text: string) => text.replace(/[\\;,]/g, "\\$&").replace(/\r\n|\r|\n/g, "\\n");
// A line can be 75 bytes long at most. The rest goes on lines that start with a space.
function folded(line: string): string {
  const size = new TextEncoder(), lines: string[] = [];
  let part = "", used = 0;
  for (const letter of line) {
    const bytes = size.encode(letter).length;
    if (used + bytes > 75) { lines.push(part); part = " "; used = 1; }
    part += letter; used += bytes;
  }
  return [...lines, part].join("\r\n");
}

// The calendar file (iCalendar, RFC 5545) that phones and most calendar apps open.
export function calendarFile(e: Copied, startsAt: string, endsAt: string | null, now = Date.now()): string {
  return [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Anchorlight//Sparrow//EN", "BEGIN:VEVENT",
    `UID:${e.id}-${stamp(startsAt)}@sparrowapp.au`, `DTSTAMP:${stamp(now)}`, `DTSTART:${stamp(startsAt)}`, `DTEND:${stamp(endOf(startsAt, endsAt))}`,
    `SUMMARY:${escaped(e.title)}`, ...(e.place ? [`LOCATION:${escaped(e.place)}`] : []), ...(e.description ? [`DESCRIPTION:${escaped(e.description)}`] : []),
    "END:VEVENT", "END:VCALENDAR", ""
  ].map(folded).join("\r\n");
}

export function saveCalendarFile(e: Copied, startsAt: string, endsAt: string | null): void {
  const url = URL.createObjectURL(new Blob([calendarFile(e, startsAt, endsAt)], { type: "text/calendar;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "event.ics";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000); // some browsers read it a moment later
}
