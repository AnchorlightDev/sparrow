// Which events fall on which days, for the month view. Days are the reader's own.
import { nextStart, type NestEvent } from "@sparrow/shared";

// One date of an event. "later" ones are still to come: people cannot answer them yet.
export interface EventDate { event: NestEvent; startsAt: string; endsAt: string | null; later: boolean; }

export const dayKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

// 0 is Sunday, as in getDay(). Browsers that cannot say start on Monday.
export function weekStart(locale: string): number {
  try {
    const l = new Intl.Locale(locale) as Intl.Locale & { getWeekInfo?: () => { firstDay: number }; weekInfo?: { firstDay: number } };
    return ((l.getWeekInfo?.() ?? l.weekInfo)?.firstDay ?? 1) % 7;
  } catch { return 1; }
}

// Whole weeks covering a month. Built from dates, not by adding hours, so days when the clocks change are not doubled or lost.
export function monthGrid(year: number, month: number, first: number): Date[] {
  const lead = (new Date(year, month, 1).getDay() - first + 7) % 7, days = new Date(year, month + 1, 0).getDate();
  return Array.from({ length: Math.ceil((lead + days) / 7) * 7 }, (_, i) => new Date(year, month, 1 - lead + i));
}

// Every date from the first day shown to the last, by day. A long event is on each day it covers.
export function datesByDay(list: NestEvent[], days: Date[], zone: string): Map<string, EventDate[]> {
  const out = new Map<string, EventDate[]>(days.map((d) => [dayKey(d), []]));
  const last = days[days.length - 1]!, end = new Date(last.getFullYear(), last.getMonth(), last.getDate() + 1).getTime();
  for (const event of list) {
    const base = new Date(event.startsAt), length = event.endsAt ? Date.parse(event.endsAt) - base.getTime() : 0;
    let start = base;
    for (let n = 0; start.getTime() < end; n++) {
      const date: EventDate = { event, startsAt: start.toISOString(), endsAt: event.endsAt && new Date(start.getTime() + length).toISOString(), later: n > 0 };
      const stop = start.getTime() + Math.max(length - 1, 0); // one ending at midnight is not on the next day
      for (let d = new Date(start.getFullYear(), start.getMonth(), start.getDate()); d.getTime() <= stop; d = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1)) out.get(dayKey(d))?.push(date);
      if (!event.repeats || event.cancelled) break;
      start = nextStart(base, event.repeats, event.timezone ?? zone, start.getTime());
    }
  }
  for (const dates of out.values()) dates.sort((a, b) => a.startsAt.localeCompare(b.startsAt));
  return out;
}
