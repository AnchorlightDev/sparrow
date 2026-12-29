import { NAMED_LINK } from "./format";

// The modules that check messages in one nest. The word and link filters are on
// until its staff turn them off, and the rest are off until they turn them on.
export type LinkMode = "listed" | "all"; // block the listed sites, or everything but the allowed ones
export interface AutoMod {
  words: boolean;
  starterWords: boolean; // Sparrow's own list of slurs, on top of the words the nest adds
  swearing: boolean; // and its list of swear words
  links: boolean;
  linkMode: LinkMode;
  blockedSites: string[];
  allowedSites: string[];
  caps: boolean;
  spam: boolean;
  muteMinutes: number; // mute after three refused messages, 0 = never
}
export const AUTOMOD_MUTES = [0, 5, 10, 60, 1440];
export const MAX_SITES = 100;
export const AUTOMOD_DEFAULT: AutoMod = { words: true, starterWords: true, swearing: true, links: true, linkMode: "listed", blockedSites: [], allowedSites: [], caps: false, spam: false, muteMinutes: 0 };

// "https://www.Example.com/page" becomes "example.com". Null if it is not a site.
export function cleanSite(input: unknown): string | null {
  if (typeof input !== "string" || input.length > 300) return null;
  const host = hostOf(input.trim());
  return host && /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host) ? host : null;
}
function hostOf(link: string): string | null {
  try {
    const host = new URL(/^https?:\/\//i.test(link) ? link : `https://${link}`).hostname.replace(/^www\./, "");
    // A comma or bracket after an address belongs to the sentence.
    let end = host.length;
    while (end && !/[a-z0-9]/.test(host[end - 1]!)) end--;
    return host.slice(0, end);
  } catch { return null; }
}
function cleanSites(input: unknown): string[] {
  return Array.isArray(input) ? [...new Set(input.map(cleanSite).filter((s): s is string => !!s))].slice(0, MAX_SITES) : [];
}

// Accepts stored JSON or a request body, and falls back to the defaults for
// anything odd. Settings saved before there were modules have no linkMode: back
// then "links" meant every link, so that choice is kept.
export function cleanAutoMod(input: unknown): AutoMod {
  let v = input;
  if (typeof v === "string") { try { v = JSON.parse(v); } catch { v = null; } }
  const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const mute = Number(o.muteMinutes);
  const old = o.linkMode === undefined;
  return {
    words: o.words !== false, starterWords: o.starterWords !== false, swearing: o.swearing !== false,
    links: old || o.links !== false, linkMode: o.linkMode === "all" || (old && o.links === true) ? "all" : "listed",
    blockedSites: cleanSites(o.blockedSites), allowedSites: cleanSites(o.allowedSites),
    caps: o.caps === true, spam: o.spam === true, muteMinutes: AUTOMOD_MUTES.includes(mute) ? mute : 0
  };
}

// Web addresses, with or without the https part. A bare "example.com" is left
// alone, because "thanks.see you" would look the same.
const LINK = /https?:\/\/\S|\bwww\.\S|(?<![a-z0-9.-])[a-z0-9.-]*[a-z0-9-]\.[a-z]{2,}\/\S/i;
const LINKS = new RegExp(`(?:${LINK.source})\\S*`, "gi");
export function hasLink(text: string): boolean { return LINK.test(text); }

// Sites made to record the address and location of whoever opens a link.
export const TRACKING_SITES = [
  "grabify.link", "iplogger.org", "iplogger.com", "iplogger.ru", "iplogger.co", "iplogger.info", "2no.co", "yip.su", "iplis.ru", "02ip.ru", "ezstat.ru", "blasze.com", "blasze.tk"
];
// Slurs and abuse with no everyday meaning. Nests add their own words on top.
export const STARTER_WORDS = [
  "nigger", "niggers", "nigga", "niggas", "faggot", "faggots", "kike", "kikes", "spic", "spics", "wetback", "wetbacks", "gook", "gooks", "paki", "pakis",
  "raghead", "ragheads", "towelhead", "towelheads", "boong", "boongs", "tranny", "trannies", "retard", "retards", "kys", "kill yourself"
];
// Swearing. Left out on purpose: words with an everyday, church or Bible meaning,
// such as hell, damn, ass, cock, whore, bastard and piss.
export const SWEAR_WORDS = [
  "fuck", "fucks", "fucked", "fucker", "fuckers", "fuckin", "fucking", "fuckwit", "fuk", "fck", "fcking", "phuck", "motherfucker", "motherfuckers", "motherfucking",
  "shit", "shits", "shitty", "shitted", "shitting", "shithead", "shitheads", "shite", "bullshit", "horseshit", "dipshit", "dumbshit",
  "cunt", "cunts", "twat", "twats", "wank", "wanker", "wankers", "wanking", "bitch", "bitches", "bitching", "bitchy", "bollocks",
  "asshole", "assholes", "arsehole", "arseholes", "dumbass", "jackass", "dickhead", "dickheads", "cocksucker", "cocksuckers", "pissed", "pissing", "slut", "sluts", "slutty", "goddamn", "goddamned"
];

// What keepers and wardens decide for the whole of Sparrow, besides their own
// blocked words: sites blocked in every nest, and built-in entries they allow.
export interface SystemList { sites: string[]; allowed: string[] }
export const SYSTEM_LIST_EMPTY: SystemList = { sites: [], allowed: [] };
export const MAX_SYSTEM_SITES = 1000;
export const isBuiltIn = (entry: string): boolean => [STARTER_WORDS, SWEAR_WORDS, TRACKING_SITES].some((l) => l.includes(entry));
export function cleanSystemList(stored: string | null | undefined): SystemList {
  try {
    const o = JSON.parse(stored ?? "") as Partial<SystemList> | null;
    const texts = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
    return { sites: texts(o?.sites), allowed: texts(o?.allowed).filter(isBuiltIn) };
  } catch { return SYSTEM_LIST_EMPTY; }
}

// Sparrow's own words that the nest has switched on, less any allowed everywhere.
export function builtInWords(rules: AutoMod, system = SYSTEM_LIST_EMPTY): string[] {
  const words = rules.words ? [...(rules.starterWords ? STARTER_WORDS : []), ...(rules.swearing ? SWEAR_WORDS : [])] : [];
  return words.filter((w) => !system.allowed.includes(w));
}

// Without look-alike letters or invisible characters.
const plainLinks = (text: string): string => text.normalize("NFKC").replace(/\p{Cf}/gu, "").replace(/\u3002/g, ".").toLowerCase();
// Where each link in the text goes. Marks for bold and italics can end one link and
// start another without a space, so those count on their own as well.
const linkHosts = (plain: string): (string | null)[] => [...(plain.match(LINKS) ?? []), ...[...plain.matchAll(new RegExp(NAMED_LINK.source, "gi"))].map((m) => m[2]!)] // two named links can sit side by side without a space
  .flatMap((link) => [link, ...link.split(/[*~`]+/).filter((part, i) => part !== link && (i === 0 || /^https?:\/\/\S/.test(part)))]).map(hostOf);
const isIn = (host: string | null, sites: string[]): boolean => !!host && sites.some((s) => host === s || host.endsWith(`.${s}`));
// Whether the text names any of these sites. The name alone is enough, as people
// can still type it in.
export function mentionsSite(text: string, sites: string[]): boolean {
  if (!sites.length) return false;
  const plain = plainLinks(text);
  // A browser reads some spellings differently from how they look, so check where links go too.
  return linkHosts(plain).some((host) => isIn(host, sites)) || sites.some((s) => plain.includes(s) && new RegExp(`(?<![a-z0-9-])${s.replace(/\./g, "\\.")}(?!-?[a-z0-9]|\\.[a-z0-9])`).test(plain));
}

// Why the link filter refuses this text, or null.
export function linkProblem(text: string, rules: AutoMod, system = SYSTEM_LIST_EMPTY): string | null {
  if (!rules.links) return null;
  if (rules.linkMode === "all") {
    if (linkHosts(plainLinks(text)).every((host) => isIn(host, rules.allowedSites))) return null;
    return rules.allowedSites.length ? "only links to some sites are allowed in this nest" : "links are not allowed in this nest";
  }
  const listed = [...TRACKING_SITES.filter((s) => !system.allowed.includes(s)), ...rules.blockedSites];
  return mentionsSite(text, listed) ? "links to that site are not allowed in this nest" : null;
}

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
