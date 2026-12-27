// Events written the way calendar apps read them (iCalendar, RFC 5545).
import { nextStart, type EventRepeat } from "./events";

const HOUR = 3_600_000, WEEK = 7 * 24 * HOUR;
export interface CalendarDate { uid: string; title: string; place: string | null; description: string | null; startsAt: string | Date; endsAt: string | Date | null; cancelled?: boolean; }

// 2026-12-24T10:30:00.000Z becomes 20261224T103000Z.
export const calendarStamp = (at: string | number | Date) => new Date(at).toISOString().replace(/\.\d+|[-:]/g, "");
// Calendars want an end, so an event without one is given an hour.
export const calendarEnd = (startsAt: string | Date, endsAt: string | Date | null) => new Date(endsAt ?? new Date(startsAt).getTime() + HOUR);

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

// "name" makes it a calendar to follow, which its app asks for again now and then.
export function calendarText(dates: CalendarDate[], name?: string, now = Date.now()): string {
  return [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Anchorlight//Sparrow//EN",
    ...(name ? ["METHOD:PUBLISH", `NAME:${escaped(name)}`, `X-WR-CALNAME:${escaped(name)}`, "REFRESH-INTERVAL;VALUE=DURATION:PT1H", "X-PUBLISHED-TTL:PT1H"] : []),
    ...dates.flatMap((d) => [
      "BEGIN:VEVENT", `UID:${d.uid}@sparrowapp.au`, `DTSTAMP:${calendarStamp(now)}`, `DTSTART:${calendarStamp(d.startsAt)}`, `DTEND:${calendarStamp(calendarEnd(d.startsAt, d.endsAt))}`,
      // Not every calendar shows the status, so the name says it as well.
      `SUMMARY:${escaped(d.cancelled ? `Cancelled: ${d.title}` : d.title)}`, ...(d.place ? [`LOCATION:${escaped(d.place)}`] : []), ...(d.description ? [`DESCRIPTION:${escaped(d.description)}`] : []),
      ...(d.cancelled ? ["STATUS:CANCELLED"] : []), "END:VEVENT"
    ]),
    "END:VCALENDAR", ""
  ].map(folded).join("\r\n");
}

// How far ahead a repeating event is written out in a calendar people follow.
export const CALENDAR_WEEKS = 26;
// Every date of an event for the coming months. Its own date keeps one name for good, so moving it moves it in calendars too.
export function eventDates(e: { id: string; title: string; place: string | null; description: string | null; startsAt: Date; endsAt: Date | null; repeats: EventRepeat | null; timezone: string | null; cancelled: boolean }, now = Date.now()): CalendarDate[] {
  const { title, place, description, cancelled } = e, dates: CalendarDate[] = [{ uid: e.id, title, place, description, cancelled, startsAt: e.startsAt, endsAt: e.endsAt }];
  if (!e.repeats || cancelled) return dates;
  for (let at = e.startsAt; ;) {
    at = nextStart(at, e.repeats, e.timezone ?? "UTC", at.getTime());
    if (at.getTime() > now + CALENDAR_WEEKS * WEEK) return dates;
    dates.push({ uid: `${e.id}-${calendarStamp(at)}`, title, place, description, startsAt: at, endsAt: e.endsAt && new Date(at.getTime() + e.endsAt.getTime() - e.startsAt.getTime()) });
  }
}
