// Pure moderation helpers, safe to use on both the server and the client.

export function escapeRegex(word: string): string {
  return word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Whole-word, case-insensitive match of any blocked word in the content. A word
// ends where letters and numbers end, in any alphabet, so names such as "$hit"
// and words that begin with an accent count too. Disguised spellings are caught
// as well. The built-in words are matched a little more freely than a nest's own.
export function containsBlockedWord(content: string, words: string[], builtIn: string[] = []): boolean {
  const text = content.normalize("NFC");
  if (words.some((w) => w && exact(w).test(text)) || (builtIn.length && builtIn.some((w) => exact(w).test(text.replace(HARMLESS, ""))))) return true;

  const plain = undisguise(content), spelled = joinSpelled(plain), fair = plain.replace(HARMLESS, "");
  const hit = (w: string, loose: boolean) => {
    const pattern = disguised(w, loose);
    return !!pattern && [loose ? fair : plain, spelled].some((t) => t && [...t.matchAll(pattern)].some(([found]) => mostlyLetters(found)));
  };
  return words.some((w) => hit(w, false)) || builtIn.some((w) => hit(w, true));
}

// An everyday saying with a built-in word in it.
const HARMLESS = /\bspic(?:[ -]and[ -]|[ -]?&[ -]?|[ -]?'?n'?[ -]?)span\b/giu;

// Compiled once per word, as every message is checked against all of them.
const patterns = new Map<string, RegExp | null>();
function remember(key: string, make: () => RegExp | null): RegExp | null {
  let p = patterns.get(key);
  if (p === undefined) { if (patterns.size > 5000) patterns.clear(); patterns.set(key, p = make()); }
  return p;
}
const exact = (word: string): RegExp => remember(`=${word}`, () => new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])${escapeRegex(word.normalize("NFC"))}(?![\\p{L}\\p{M}\\p{N}])`, "iu"))!;

// ---------- disguised spellings ----------
const LOOKALIKES: Record<string, string> = { "\u0430": "a", "\u0435": "e", "\u043e": "o", "\u0440": "p", "\u0441": "c", "\u0443": "y", "\u0445": "x", "\u0456": "i", "\u0455": "s", "\u0458": "j", "\u043a": "k", "\u0442": "t", "\u03bf": "o", "\u03b1": "a" }; // Cyrillic and Greek
const STANDS_FOR: Record<string, string> = { a: "a@4", b: "b8", e: "e3", g: "g9", i: "i1!|", o: "o0", s: "s$5", t: "t7+", u: "uv" };

// Plain lower case: no accents, invisible characters, look-alike letters or long runs.
function undisguise(text: string): string {
  return text.normalize("NFKD").replace(/[\p{M}\p{Cf}]/gu, "").toLowerCase()
    .replace(/[\u0370-\u04ff]/g, (c) => LOOKALIKES[c] ?? c).replace(/(.)\1{4,}/gsu, "$1$1$1$1");
}
// "s.h.i.t" and "s h i t" become one word. Empty if nothing is spelled out.
function joinSpelled(text: string): string {
  const runs = text.match(/(?<![\p{L}\p{N}])[^\s._\-~/*](?:[ \t._\-~/*]{1,3}[^\s._\-~/*](?![\p{L}\p{N}])){3,}/gu) ?? [];
  return runs.map((r) => r.replace(/[ \t._\-~/*]/g, "")).join("\n");
}
// "a55" could be anything, so most of what matched has to be real letters.
const mostlyLetters = (found: string): boolean => (found.match(/[a-z]/g)?.length ?? 0) * 2 >= found.length;

// Matches a word with swapped or stretched letters. Short words, and words that
// are not plain letters, only count when written exactly.
function disguised(word: string, loose: boolean): RegExp | null {
  return remember(`${loose ? "~" : "-"}${word}`, () => {
    const w = word.toLowerCase();
    if (w.length < 4 || !/^[a-z]+( [a-z]+)*$/.test(w)) return null;
    const parts = [...w.matchAll(/(.)\1*/g)].map(([run]) => {
      const letter = run[0]!, n = run.length;
      if (letter === " ") return "\\s+";
      const set = `[${STANDS_FOR[letter] ?? letter}]`;
      // Blocking "lose" must not block "loose", so a nest's own words need three in a row.
      const stretched = loose ? `${set}{${n},}` : `(?:${set}{${n}}|${set}{${Math.max(n + 1, 3)},})`;
      return "aeiou".includes(letter) && n === 1 ? `(?:${stretched}|\\*)` : stretched;
    });
    // Only from the start of a run: trying "$s$s$s$s" from every letter would hold everyone up.
    return new RegExp(`(?<![\\p{L}\\p{N}]|[${STANDS_FOR[w[0]!] ?? w[0]!}])${parts.join("")}(?![\\p{L}\\p{N}])`, "gu");
  });
}
