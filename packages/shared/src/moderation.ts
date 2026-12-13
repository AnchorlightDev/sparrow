// Pure moderation helpers, safe to use on both the server and the client.

export function escapeRegex(word: string): string {
  return word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Whole-word, case-insensitive match of any blocked word in the content.
export function containsBlockedWord(content: string, words: string[]): boolean {
  for (const w of words) {
    if (!w) continue;
    if (new RegExp(`\\b${escapeRegex(w)}\\b`, "i").test(content)) return true;
  }
  return false;
}
