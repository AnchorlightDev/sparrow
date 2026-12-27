// Copies of an event for someone's own calendar. They are copies of one date, so
// a change made in Sparrow later does not reach them. Following the nest's calendar does that.
import { calendarEnd, calendarStamp as stamp, calendarText, type NestEvent } from "@sparrow/shared";

type Copied = Pick<NestEvent, "id" | "title" | "place" | "description">;

export function googleCalendarUrl(e: Copied, startsAt: string, endsAt: string | null): string {
  const q = new URLSearchParams({ action: "TEMPLATE", text: e.title, dates: `${stamp(startsAt)}/${stamp(calendarEnd(startsAt, endsAt))}` });
  if (e.place) q.set("location", e.place);
  if (e.description) q.set("details", e.description);
  return `https://calendar.google.com/calendar/render?${q}`;
}

// The calendar file that phones and most calendar apps open.
export const calendarFile = (e: Copied, startsAt: string, endsAt: string | null, now = Date.now()): string => calendarText([{ ...e, uid: `${e.id}-${stamp(startsAt)}`, startsAt, endsAt }], undefined, now);

export function saveCalendarFile(e: Copied, startsAt: string, endsAt: string | null): void {
  const url = URL.createObjectURL(new Blob([calendarFile(e, startsAt, endsAt)], { type: "text/calendar;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "event.ics";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000); // some browsers read it a moment later
}

// Links that open a calendar app on the page for following a calendar. The first is for
// Apple and Outlook. Google only offers it on its website.
export const followUrl = (link: string) => link.replace(/^https?:/, "webcal:");
export const googleFollowUrl = (link: string) => `https://calendar.google.com/calendar/render?${new URLSearchParams({ cid: followUrl(link) })}`;
