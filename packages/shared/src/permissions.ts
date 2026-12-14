// Shared permission model for Sparrow roles. A role carries a set of permission
// keys; "administrator" implies every permission. Used by both the API (to gate
// endpoints) and the web client (to gate UI).

export interface PermissionDef { key: string; label: string; desc: string; }

export const PERMISSIONS: PermissionDef[] = [
  { key: "administrator", label: "Administrator", desc: "All permissions, and bypasses every restriction. Give sparingly." },
  { key: "manage_roles", label: "Manage roles", desc: "Create, edit, delete and assign roles." },
  { key: "manage_channels", label: "Manage channels", desc: "Create, rename, configure and delete channels." },
  { key: "manage_messages", label: "Manage messages", desc: "Delete and pin anyone's messages." },
  { key: "mute_members", label: "Mute members", desc: "Temporarily mute members." },
  { key: "ban_members", label: "Ban members", desc: "Ban and unban members." },
  { key: "manage_rules", label: "Manage rules", desc: "Edit the community rules." },
  { key: "manage_words", label: "Manage word filter", desc: "Edit the blocked-word list." },
  { key: "view_reports", label: "View reports", desc: "See and resolve member reports." },
  { key: "view_staff_channels", label: "View staff channels", desc: "Access staff-only channels." },
  { key: "view_analytics", label: "View analytics", desc: "See server analytics and stats." }
];

export const PERMISSION_KEYS: string[] = PERMISSIONS.map((p) => p.key);

// Permissions that, if held, make someone "staff" (shown moderation tools).
export const STAFF_PERMS: string[] = [
  "manage_roles", "manage_channels", "manage_messages", "mute_members",
  "ban_members", "manage_rules", "manage_words", "view_reports", "view_analytics"
];

export function hasPerm(perms: string[], key: string): boolean {
  return perms.includes("administrator") || perms.includes(key);
}

export function isStaff(perms: string[]): boolean {
  return perms.includes("administrator") || STAFF_PERMS.some((p) => perms.includes(p));
}

// Normalise a free-form label into a stable role key.
export function roleKey(label: string): string {
  return label.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32);
}

// Keep only known permission keys from arbitrary input.
export function cleanPermissions(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  const set = new Set<string>();
  for (const v of input) if (typeof v === "string" && PERMISSION_KEYS.includes(v)) set.add(v);
  return [...set];
}
