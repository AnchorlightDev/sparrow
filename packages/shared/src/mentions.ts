// Mention parsing, shared so the server (who gets pinged) and the client (what
// gets highlighted) always agree. Text inside code is never a mention.

export interface Mentions { usernames: string[]; everyone: boolean; here: boolean; }

export const RESERVED_USERNAMES = ["everyone", "here"];

const MENTION = /(^|[^a-z0-9_@.])@([a-z0-9_]{3,20})(?![a-z0-9_])/gi;

export function stripCode(content: string): string {
  return content.replace(/```[\s\S]*?(```|$)/g, " ").replace(/`[^`\n]+`/g, " ");
}

export function parseMentions(content: string): Mentions {
  const names = new Set<string>();
  for (const m of stripCode(content).matchAll(MENTION)) names.add(m[2]!.toLowerCase());
  const everyone = names.delete("everyone");
  const here = names.delete("here");
  return { usernames: [...names], everyone, here };
}
