// Polls. The question is the message's own text, so search, reports and the
// word filter treat it like any other message.
export interface Poll { options: { text: string; userIds: string[] }[]; multiple: boolean; closesAt: string; }
export interface PollDraft { options: string[]; multiple: boolean; hours: number; }

export const MAX_POLL_OPTIONS = 10;
export const MAX_POLL_OPTION_LENGTH = 80;
export const MAX_POLL_QUESTION = 300;
export const POLL_LENGTHS: [number, string][] = [[1, "1 hour"], [8, "8 hours"], [24, "1 day"], [72, "3 days"], [168, "1 week"], [336, "2 weeks"]];

// A poll someone wants to send, tidied, or the reason it cannot be sent.
export function cleanPoll(input: unknown): PollDraft | string {
  const p = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const options = (Array.isArray(p.options) ? p.options : []).filter((o): o is string => typeof o === "string").map((o) => o.trim().replace(/\s+/g, " ")).filter(Boolean);
  if (options.length < 2) return "a poll needs at least two answers";
  if (options.length > MAX_POLL_OPTIONS) return `a poll can have up to ${MAX_POLL_OPTIONS} answers`;
  if (options.some((o) => o.length > MAX_POLL_OPTION_LENGTH)) return `answers can be up to ${MAX_POLL_OPTION_LENGTH} characters`;
  if (new Set(options.map((o) => o.toLowerCase())).size !== options.length) return "two of the answers are the same";
  const hours = POLL_LENGTHS.find(([h]) => h === p.hours)?.[0];
  return hours ? { options, multiple: p.multiple === true, hours } : "choose how long the poll runs";
}

export const pollClosed = (p: Pick<Poll, "closesAt">, now = Date.now()): boolean => Date.parse(p.closesAt) <= now;
// People, not votes: with several answers allowed, one person can be in more than one.
export const pollVoters = (p: Pick<Poll, "options">): number => new Set(p.options.flatMap((o) => o.userIds)).size;
