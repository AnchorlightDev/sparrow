// The order roles are listed in, and what moving one does to their ranks.
// A higher rank has authority over a lower one, so the list runs from the most
// authority to the least. Built-in roles keep their rank: Admin is always at
// the top and Member at the bottom, and the roles a nest adds sit in between.

export interface RankedRole { id: string; rank: number; isSystem: boolean; createdAt?: string | Date; }

const TOP = 100; // nothing a nest adds can reach Admin
const BOTTOM = 0; // or sink to Member

const made = (r: RankedRole) => (r.createdAt ? new Date(r.createdAt).getTime() : 0);

// Highest rank first. On a tie, a nest's own role goes above a built-in one, then the older one first.
export function sortRoles<T extends RankedRole>(roles: T[]): T[] {
  return [...roles].sort((a, b) => b.rank - a.rank || Number(a.isSystem) - Number(b.isSystem) || made(a) - made(b) || a.id.localeCompare(b.id));
}

export type RoleMove = { ranks: Map<string, number> } | { error: string };

// Put one role just above another, or at the very end when `before` is null.
// Gives back the new rank of every role that has to change, which is usually
// only the one that moved.
export function moveRole(roles: RankedRole[], id: string, before: string | null): RoleMove {
  const list = sortRoles(roles);
  const moved = list.find((r) => r.id === id);
  if (!moved) return { error: "no such role" };
  if (moved.isSystem) return { error: "built-in roles stay where they are" };
  const rest = list.filter((r) => r.id !== id);
  const at = before === null ? rest.length : rest.findIndex((r) => r.id === before);
  if (at < 0) return { error: "no such role" };
  const next = [...rest.slice(0, at), moved, ...rest.slice(at)];

  // Usually there is a free rank between the two neighbours.
  const above = next[at - 1]?.rank ?? TOP, below = next[at + 1]?.rank ?? BOTTOM;
  if (above - below >= 2) {
    const rank = below + Math.floor((above - below) / 2);
    return { ranks: new Map(rank === moved.rank ? [] : [[id, rank]]) };
  }

  // Otherwise spread out the nest's own roles around it, between the built-in ones on either side.
  let first = at, last = at;
  while (first > 0 && !next[first - 1]!.isSystem) first--;
  while (last < next.length - 1 && !next[last + 1]!.isSystem) last++;
  const high = next[first - 1]?.rank ?? TOP, low = next[last + 1]?.rank ?? BOTTOM;
  const count = last - first + 1;
  if (high - low - 1 < count) return { error: "a role cannot go there" };
  const step = (high - low) / (count + 1);
  const ranks = new Map<string, number>();
  for (let i = 0; i < count; i++) {
    const role = next[first + i]!, rank = Math.round(high - (i + 1) * step);
    if (rank !== role.rank) ranks.set(role.id, rank);
  }
  return { ranks };
}
