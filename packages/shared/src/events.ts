// Events in a nest. Times travel as ISO 8601 and are shown in each reader's own time zone.
export type EventAnswer = "going" | "interested" | "not_going";
export const EVENT_ANSWERS: EventAnswer[] = ["going", "interested", "not_going"];
export interface NestEvent {
  id: string; title: string; description: string | null; place: string | null; startsAt: string; endsAt: string | null;
  repeats: EventRepeat | null; timezone: string | null; cancelled: boolean; createdBy: string | null; going: string[]; interested: string[]; mine: EventAnswer | null; // going and interested are user ids
}
// "monthly_weekday" is the first to fourth of that weekday, "monthly_last" the last one.
export type EventRepeat = "weekly" | "fortnightly" | "monthly_date" | "monthly_weekday" | "monthly_last";
// How far apart they are at least, in days, which is as long as each one can last.
export const EVENT_REPEATS: Record<EventRepeat, number> = { weekly: 7, fortnightly: 14, monthly_date: 28, monthly_weekday: 28, monthly_last: 28 };
export const isRepeat = (v: unknown): v is EventRepeat => typeof v === "string" && Object.hasOwn(EVENT_REPEATS, v);
export const REMIND_MINUTES = 15;
export const MAX_EVENTS = 100; // coming up in one nest

const HOUR = 3_600_000, DAY = 24 * HOUR;
// With no end time, an event stays listed for three hours.
export const EVENT_LINGER_MS = 3 * HOUR;

// The date and time on a clock in that zone, held as if it were UTC so it is easy to add days to.
const clocks = new Map<string, Intl.DateTimeFormat>(); // slow to make, and a calendar needs hundreds
function clockIn(zone: string, at: number): number {
  let clock = clocks.get(zone);
  if (!clock) clocks.set(zone, clock = new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" }));
  const p = Object.fromEntries(clock.formatToParts(at).map((x) => [x.type, Number(x.value)])) as Record<string, number>;
  return Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!, p.second!);
}
// The moment a clock in that zone shows this. Tried twice, for when the clocks change in between.
function momentOf(zone: string, clock: number): number {
  const first = clock - (clockIn(zone, clock) - clock);
  return first + (clock - clockIn(zone, first));
}
const monthDays = (y: number, m: number) => new Date(Date.UTC(y, m + 1, 0)).getUTCDate();

// When a repeating event is on next, after both itself and now. It keeps the same time on
// the clock when daylight saving starts or ends. A month without that date is skipped, and
// so is a day when the clocks jump over that time, or it would keep the wrong time after.
export function nextStart(startsAt: Date, repeats: EventRepeat, zone: string, now = Date.now()): Date {
  const clock = clockIn(zone, startsAt.getTime()), d = new Date(clock), day = d.getUTCDate(), y = d.getUTCFullYear(), m = d.getUTCMonth(), time = clock - Date.UTC(y, m, day);
  const longest = EVENT_REPEATS[repeats] < 28 ? EVENT_REPEATS[repeats] : 31; // so start close to now, not from the first one
  for (let i = Math.max(1, Math.floor((now - startsAt.getTime()) / (longest * DAY)) - 1); ; i++) {
    let next: number;
    if (repeats === "weekly" || repeats === "fortnightly") next = clock + i * EVENT_REPEATS[repeats] * DAY;
    else {
      const first = new Date(Date.UTC(y, m + i, 1)), days = monthDays(first.getUTCFullYear(), first.getUTCMonth());
      const same = 1 + ((d.getUTCDay() - first.getUTCDay() + 7) % 7); // the first of that weekday
      const date = repeats === "monthly_date" ? day : repeats === "monthly_last" ? same + 7 * Math.floor((days - same) / 7) : same + 7 * (Math.ceil(day / 7) - 1);
      if (date > days) continue;
      next = first.getTime() + (date - 1) * DAY + time;
    }
    const at = momentOf(zone, next);
    if (at > now && at > startsAt.getTime() && clockIn(zone, at) === next) return new Date(at);
  }
}

const NTH = ["first", "second", "third", "fourth"];
const ordinal = (n: number) => `${n}${n % 100 > 10 && n % 100 < 14 ? "th" : ["th", "st", "nd", "rd"][n % 10] ?? "th"}`;
export function repeatText(repeats: EventRepeat, startsAt: string | Date, zone: string): string {
  if (repeats === "weekly") return "Every week";
  if (repeats === "fortnightly") return "Every 2 weeks";
  const d = new Date(clockIn(zone, new Date(startsAt).getTime())), day = d.getUTCDate();
  if (repeats === "monthly_date") return `Every month on the ${ordinal(day)}`;
  const weekday = d.toLocaleDateString("en", { weekday: "long", timeZone: "UTC" });
  return `Every month on the ${repeats === "monthly_last" ? "last" : NTH[Math.ceil(day / 7) - 1] ?? "last"} ${weekday}`;
}
// The ways an event starting then can repeat.
export function repeatChoices(startsAt: string | Date, zone: string): EventRepeat[] {
  const d = new Date(clockIn(zone, new Date(startsAt).getTime())), day = d.getUTCDate();
  return ["weekly", "fortnightly", "monthly_date", ...(day <= 28 ? ["monthly_weekday" as const] : []), ...(day > monthDays(d.getUTCFullYear(), d.getUTCMonth()) - 7 ? ["monthly_last" as const] : [])];
}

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
