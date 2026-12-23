// Counts tries against an account, such as codes entered or emails asked for.
// Kept in memory: a restart forgets them, which costs an attacker nothing useful.
export function limiter(max: number, ms: number, now: () => number = Date.now) {
  const seen = new Map<string, { n: number; until: number }>();
  return {
    // Counts this try and says whether it may go ahead. Counted before the work
    // is done, so many requests sent at once cannot all get in.
    allow(key: string): boolean {
      for (const [k, v] of seen) if (v.until <= now()) seen.delete(k);
      const entry = seen.get(key) ?? { n: 0, until: now() + ms };
      seen.set(key, entry);
      return ++entry.n <= max;
    },
    // Takes back a try that turned out not to be a wrong one.
    undo(key: string): void { const entry = seen.get(key); if (entry && entry.n > 0) entry.n--; },
    clear(key: string): void { seen.delete(key); }
  };
}
