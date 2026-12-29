// The formatting people can type in a message, shared so that what is shown, what
// is filtered and what goes in a one-line preview all agree.

// [words](https://example.com). The address may hold one pair of brackets, as some do.
export const NAMED_LINK = /\[([^[\]\n]{1,300})\]\((https?:\/\/[^\s()]{1,2000}(?:\([^\s()]{0,300}\)[^\s()]{0,2000})?)\)/i;

// __underlined__. It never looks past the next pair of underscores, or a long message
// full of them could hold up everyone who reads it.
export const UNDERLINE = /(?<![a-zA-Z0-9_])__((?:(?!__)[^\n])+)__(?![a-zA-Z0-9_])/;

export type Line =
  | { kind: "heading"; level: number; text: string }
  | { kind: "bullet"; indent: number; text: string }
  | { kind: "number"; indent: number; n: number; text: string };

// What a line is, from how it starts. Null for an ordinary one, so "#general",
// "-5" and "2026. What a year" are left as they are.
export function lineOf(line: string): Line | null {
  const heading = /^(#{1,3}) +(\S.*)$/.exec(line);
  if (heading) return { kind: "heading", level: heading[1]!.length, text: heading[2]! };
  const item = /^( {0,12})(?:[-*\u2022]|(\d{1,3})[.)]) +(\S.*)$/.exec(line);
  if (!item) return null;
  const indent = Math.min(3, Math.floor(item[1]!.length / 2));
  return item[2] ? { kind: "number", indent, n: Number(item[2]), text: item[3]! } : { kind: "bullet", indent, text: item[3]! };
}

// A message without its marks, for a preview or a notification. Code keeps its
// text exactly, because a star in code is only a star.
export function plainText(content: string): string {
  return content.replace(/^[ \t]*```[^\n]*(?:\n|$)/gm, "").split(/(`[^`\n]+`)/).map((part, i) => {
    if (i % 2) return part.slice(1, -1);
    let out = part.replace(new RegExp(NAMED_LINK.source, "gi"), "$1").replace(i ? /\n(?:#{1,3} +|> )(?=\S)/g : /(?:^|(?<=\n))(?:#{1,3} +|> )(?=\S)/g, i ? "\n" : "");
    for (const mark of [/\*\*([^\n]+?)\*\*/g, /~~([^\n]+?)~~/g, new RegExp(UNDERLINE.source, "g"), /\*([^*\n]+?)\*/g, /(?<![a-zA-Z0-9_])_([^_\n]+?)_(?![a-zA-Z0-9_])/g]) out = out.replace(mark, "$1");
    return out;
  }).join("").trim();
}

// ---------- the buttons over the message box ----------
export type Format = "bold" | "italic" | "strike" | "code" | "link" | "heading" | "bullets" | "numbers" | "quote";
export interface Edit { text: string; from: number; to: number; } // and what is selected
const MARKS = { bold: "**", italic: "*", strike: "~~", code: "`" } as const;
const STARTS = { heading: /^#{1,3} +/, bullets: /^[-*\u2022] +/, numbers: /^\d{1,3}[.)] +/, quote: /^> / } as const;

const starsBefore = (s: string) => /\*{0,3}$/.exec(s)![0].length;
const starsAfter = (s: string) => /^\*{0,3}/.exec(s)![0].length;

// Adds the formatting to what is selected, or takes it off again if it is there.
export function applyFormat({ text, from, to }: Edit, format: Format): Edit {
  if (format === "heading" || format === "bullets" || format === "numbers" || format === "quote") {
    const start = from ? text.lastIndexOf("\n", from - 1) + 1 : 0;
    const next = text.indexOf("\n", to > from && text[to - 1] === "\n" ? to - 1 : to), end = next < 0 ? text.length : next;
    const lines = text.slice(start, end).split("\n"), full = lines.filter((l) => l.trim());
    const off = full.length > 0 && full.every((l) => STARTS[format].test(l));
    let n = 0;
    const done = lines.map((l) => {
      if (off) return l.replace(STARTS[format], "");
      if (!l.trim() && lines.length > 1) return l;
      n++;
      // A line is one of these at a time, but a quote can hold anything.
      const bare = format === "quote" ? l.replace(STARTS.quote, "") : l.replace(STARTS.heading, "").replace(STARTS.bullets, "").replace(STARTS.numbers, "");
      return { heading: "# ", bullets: "- ", numbers: `${n}. `, quote: "> " }[format] + bare;
    }).join("\n");
    const at = start + done.length;
    return { text: text.slice(0, start) + done + text.slice(end), from: from === to ? at : start, to: at };
  }
  // Marks have to touch the words, so leave out any spaces at the ends.
  while (from < to && /\s/.test(text[from]!)) from++;
  while (to > from && /\s/.test(text[to - 1]!)) to--;
  const picked = text.slice(from, to);
  if (format === "link") {
    if (/^https?:\/\/\S+$/i.test(picked)) return { text: `${text.slice(0, from)}[](${picked})${text.slice(to)}`, from: from + 1, to: from + 1 };
    const words = picked.replace(/[[\]]/g, "").replace(/\s*\n\s*/g, " "), at = from + words.length + 3;
    return { text: `${text.slice(0, from)}[${words}](https://)${text.slice(to)}`, from: words ? at : from + 1, to: words ? at + 8 : from + 1 };
  }
  const mark = MARKS[format], n = mark.length;
  const has = (stars: number) => (format === "bold" ? stars >= 2 : stars === 1 || stars === 3);
  const stars = format === "bold" || format === "italic";
  const before = text.slice(0, from), after = text.slice(to);
  const around = stars ? has(starsBefore(before)) && has(starsAfter(after)) : before.endsWith(mark) && after.startsWith(mark);
  if (around) return { text: before.slice(0, -n) + picked + after.slice(n), from: from - n, to: to - n };
  const within = picked.length > 2 * n && (stars ? has(starsAfter(picked)) && has(starsBefore(picked)) : picked.startsWith(mark) && picked.endsWith(mark));
  if (within) return { text: before + picked.slice(n, -n) + after, from, to: to - 2 * n };
  // Marks do not carry over to the next line, so each line gets its own.
  if (picked.includes("\n")) {
    const done = picked.split("\n").map((l) => { const m = /^(\s*(?:#{1,3} +|[-*\u2022] +|\d{1,3}[.)] +|> )?)(.*?)(\s*)$/.exec(l)!; return m[2] ? m[1]! + mark + m[2] + mark + m[3]! : l; }).join("\n");
    return { text: before + done + after, from, to: from + done.length };
  }
  return { text: before + mark + picked + mark + after, from: from + n, to: to + n };
}
