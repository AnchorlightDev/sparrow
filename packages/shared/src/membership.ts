// Songbird is the monthly subscription. In the code and the database it is
// called premium.
export const FREE_MESSAGE_WORDS = 1000;
export const SONGBIRD_MESSAGE_WORDS = 3000;
const CHARS_PER_WORD = 8; // room for long words, and a limit for text without spaces

// Songbird lasts until the later of what a keeper gave and what was paid for.
// Paid time gets a day extra, so a renewal has time to come through.
export function premiumEnds(u: { premiumUntil: Date | null; paidUntil: Date | null }): Date | null {
  const given = u.premiumUntil && u.premiumUntil.getTime() > Date.now() ? u.premiumUntil : null;
  const paid = u.paidUntil && u.paidUntil.getTime() + 86_400_000 > Date.now() ? u.paidUntil : null;
  return given && paid ? (given > paid ? given : paid) : given ?? paid;
}
export const isPremium = (u: { premiumUntil: Date | null; paidUntil: Date | null }) => !!premiumEnds(u);

export const wordCount = (text: string): number => text.match(/\S+/g)?.length ?? 0;

// Why a message is too long to send, or null when it fits. `before` is the text
// being edited: a message that was allowed once can still be edited, not grown.
export function messageTooLong(text: string, songbird: boolean, before = ""): string | null {
  const most = songbird ? SONGBIRD_MESSAGE_WORDS : FREE_MESSAGE_WORDS;
  const words = wordCount(text), chars = most * CHARS_PER_WORD;
  if (words <= Math.max(most, wordCount(before)) && text.length <= Math.max(chars, before.length)) return null;
  const limit = words > most ? `${most.toLocaleString("en")} words` : `${chars.toLocaleString("en")} characters`;
  return `messages can be up to ${limit}${songbird ? "" : `. With Songbird you can write up to ${SONGBIRD_MESSAGE_WORDS.toLocaleString("en")} words`}`;
}
