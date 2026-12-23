// Pure moderation helpers, safe to use on both the server and the client.

export function escapeRegex(word: string): string {
  return word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Whole-word, case-insensitive match of any blocked word in the content. A word
// ends where letters and numbers end, in any alphabet, so names such as "$hit"
// and words that begin with an accent count too.
export function containsBlockedWord(content: string, words: string[]): boolean {
  const text = content.normalize("NFC");
  for (const w of words) {
    if (!w) continue;
    if (new RegExp(`(?<![\\p{L}\\p{M}\\p{N}_])${escapeRegex(w.normalize("NFC"))}(?![\\p{L}\\p{M}\\p{N}_])`, "iu").test(text)) return true;
  }
  return false;
}
