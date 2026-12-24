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

export function timeOf(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}
// Short enough for a list: the time today, the day this week, then the date.
export function agoOf(iso: string, now = new Date()): string {
  const d = new Date(iso), midnight = new Date(now); midnight.setHours(0, 0, 0, 0);
  if (d >= midnight) return timeOf(iso);
  if (midnight.getTime() - d.getTime() < 6 * 86_400_000) return d.toLocaleDateString([], { weekday: "short" });
  return d.toLocaleDateString([], { day: "numeric", month: "short", ...(d.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }) });
}

// iPhone photos, and the name one gets once it has been redrawn as a JPEG.
export const isHeic = (type: string) => /^image\/hei[cf]$/.test(type);
export const asJpegName = (name: string) => name.replace(/\.hei[cf]$/i, "") + ".jpg";
