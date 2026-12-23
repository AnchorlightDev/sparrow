// Automatic moderation for one nest. Everything is off until its staff turn it on.
export interface AutoMod {
  links: boolean;
  caps: boolean;
  spam: boolean;
  muteMinutes: number; // mute after three refused messages, 0 = never
}
export const AUTOMOD_MUTES = [0, 5, 10, 60, 1440];
export const AUTOMOD_OFF: AutoMod = { links: false, caps: false, spam: false, muteMinutes: 0 };

// Accepts stored JSON or a request body, and falls back to "off" for anything odd.
export function cleanAutoMod(input: unknown): AutoMod {
  let v = input;
  if (typeof v === "string") { try { v = JSON.parse(v); } catch { v = null; } }
  const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const mute = Number(o.muteMinutes);
  return { links: o.links === true, caps: o.caps === true, spam: o.spam === true, muteMinutes: AUTOMOD_MUTES.includes(mute) ? mute : 0 };
}

// Web addresses, with or without the https part. A bare "example.com" is left
// alone, because "thanks.see you" would look the same.
const LINK = /https?:\/\/\S|\bwww\.\S|\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}\/\S/i;
export function hasLink(text: string): boolean { return LINK.test(text); }

// Mostly capitals. Short messages, and scripts without capitals, never count.
export function isShouting(text: string): boolean {
  const upper = text.match(/\p{Lu}/gu)?.length ?? 0;
  const lower = text.match(/\p{Ll}/gu)?.length ?? 0;
  return upper >= 12 && upper / (upper + lower) >= 0.7;
}

const BURST = 5, BURST_MS = 5_000;
const REPEATS = 3, REPEAT_MS = 60_000;
const STRIKES = 3, STRIKE_MS = 10 * 60_000;

// Remembers just enough about recent messages to spot spam. Kept in memory only.
export class SpamGuard {
  private sent = new Map<string, { at: number; text: string }[]>();
  private strikes = new Map<string, number[]>();

  // True if this message is too much. Only messages that get through are remembered.
  isSpam(key: string, text: string, now = Date.now()): boolean {
    const recent = (this.sent.get(key) ?? []).filter((m) => now - m.at < REPEAT_MS);
    const same = text.toLowerCase().replace(/\s+/g, " ").trim();
    const spam = recent.filter((m) => now - m.at < BURST_MS).length >= BURST || (!!same && recent.filter((m) => m.text === same).length >= REPEATS);
    if (!spam) recent.push({ at: now, text: same });
    this.sent.set(key, recent);
    return spam;
  }
  // Count a refused message. True once there have been enough of them to mute.
  strike(key: string, now = Date.now()): boolean {
    const recent = [...(this.strikes.get(key) ?? []).filter((at) => now - at < STRIKE_MS), now];
    if (recent.length >= STRIKES) { this.strikes.delete(key); return true; }
    this.strikes.set(key, recent);
    return false;
  }
  sweep(now = Date.now()): void {
    for (const [k, v] of this.sent) if (!v.some((m) => now - m.at < REPEAT_MS)) this.sent.delete(k);
    for (const [k, v] of this.strikes) if (!v.some((at) => now - at < STRIKE_MS)) this.strikes.delete(k);
  }
}
