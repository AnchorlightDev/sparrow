// Search box syntax: free text plus from:, in:, has:, before: and after:.

export type HasFilter = "link" | "file" | "image";
export interface SearchQuery { text: string; from?: string; in?: string; has: HasFilter[]; before?: string; after?: string; }

function validDate(v: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(v);
}

export function parseSearch(input: string): SearchQuery {
  const out: SearchQuery = { text: "", has: [] };
  const words: string[] = [];
  for (const word of input.trim().split(/\s+/).filter(Boolean)) {
    const m = /^(from|in|has|before|after):(.+)$/i.exec(word);
    const value = m?.[2]!.toLowerCase() ?? "";
    switch (m?.[1]!.toLowerCase()) {
      case "from": out.from = value.replace(/^@/, ""); continue;
      case "in": out.in = value.replace(/^#/, ""); continue;
      case "has": if (value === "link" || value === "file" || value === "image") { if (!out.has.includes(value)) out.has.push(value); continue; } break;
      case "before": if (validDate(value)) { out.before = value; continue; } break;
      case "after": if (validDate(value)) { out.after = value; continue; } break;
    }
    words.push(word); // not a filter we understand, so search for it literally
  }
  out.text = words.join(" ");
  return out;
}

export function isSearchable(q: SearchQuery): boolean {
  return q.text.length >= 2 || !!(q.from || q.in || q.before || q.after || q.has.length);
}
