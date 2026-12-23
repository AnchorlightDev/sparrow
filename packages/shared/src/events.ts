// Events in a nest. Times travel as ISO 8601 and are shown in each reader's own time zone.
export type EventAnswer = "going" | "interested" | "not_going";
export const EVENT_ANSWERS: EventAnswer[] = ["going", "interested", "not_going"];
export interface NestEvent {
  id: string; title: string; description: string | null; place: string | null; startsAt: string; endsAt: string | null;
  cancelled: boolean; createdBy: string | null; going: string[]; interested: string[]; mine: EventAnswer | null; // going and interested are user ids
}
export const REMIND_MINUTES = 15;
export const MAX_EVENTS = 100; // coming up in one nest

const HOUR = 3_600_000, DAY = 24 * HOUR;
// With no end time, an event stays listed for three hours.
export const EVENT_LINGER_MS = 3 * HOUR;

// The times for an event, or the reason they cannot be used.
export function cleanEventTimes(start: unknown, end: unknown, now = Date.now()): { startsAt: Date; endsAt: Date | null } | string {
  const read = (v: unknown) => (typeof v === "string" && /^\d{4}-\d\d-\d\dT.*(Z|[+-]\d\d:\d\d)$/.test(v) ? new Date(v) : new Date(NaN));
  const startsAt = read(start), endsAt = end === null || end === undefined || end === "" ? null : read(end);
  if (Number.isNaN(startsAt.getTime())) return "choose when it starts";
  if (startsAt.getTime() <= now) return "the start needs to be in the future";
  if (startsAt.getTime() > now + 730 * DAY) return "events can be up to two years ahead";
  if (endsAt && Number.isNaN(endsAt.getTime())) return "that end time does not work";
  if (endsAt && endsAt <= startsAt) return "it needs to end after it starts";
  if (endsAt && endsAt.getTime() > startsAt.getTime() + 14 * DAY) return "events can last up to two weeks";
  return { startsAt, endsAt };
}
