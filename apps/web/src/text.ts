// Everything we tell people starts with a capital and ends with a full stop.
export const sentence = (text: string) => {
  const t = text.trim();
  return t && t.charAt(0).toUpperCase() + t.slice(1) + (/[.!?]$/.test(t) ? "" : ".");
};
export const errorText = (e: unknown, fallback: string) => sentence(e instanceof Error ? e.message : fallback);

// Accept a whole invite link, whatever follows it, or just the code.
export function inviteCode(text: string): string {
  return (/\/join\/([\w-]{6,})/.exec(text) ?? /([\w-]{6,})\/?$/.exec(text.trim()))?.[1] ?? "";
}

// Full stops and brackets around a web address belong to the sentence, not the address.
export function trimLink(url: string): string {
  let out = url;
  for (;;) {
    const last = out.at(-1)!;
    if (/[.,!?;:'"]/.test(last) || (last === ")" && out.split(")").length > out.split("(").length)) out = out.slice(0, -1); else return out;
  }
}
