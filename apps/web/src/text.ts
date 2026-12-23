// Everything we tell people starts with a capital and ends with a full stop.
export const sentence = (text: string) => {
  const t = text.trim();
  return t && t.charAt(0).toUpperCase() + t.slice(1) + (/[.!?]$/.test(t) ? "" : ".");
};
export const errorText = (e: unknown, fallback: string) => sentence(e instanceof Error ? e.message : fallback);
