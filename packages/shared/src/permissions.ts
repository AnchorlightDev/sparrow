// Shared permission model for Sparrow roles. A role carries a set of permission
// keys; "administrator" implies every permission. Used by both the API (to gate
// endpoints) and the web client (to gate UI).

export interface PermissionDef { key: string; label: string; desc: string; }

export const PERMISSIONS: PermissionDef[] = [
  { key: "administrator", label: "Administrator", desc: "All permissions, and bypasses every restriction. Give sparingly." },
  { key: "manage_nest", label: "Manage nest", desc: "Change the nest's name and description." },
  { key: "manage_invites", label: "Manage invites", desc: "Create and cancel invite links." },
  { key: "manage_roles", label: "Manage roles", desc: "Create, edit, delete and assign roles." },
  { key: "manage_channels", label: "Manage channels", desc: "Create, rename, configure and delete channels." },
  { key: "manage_emojis", label: "Manage emojis and stickers", desc: "Remove emojis and stickers that anyone has added." },
  { key: "manage_events", label: "Manage events", desc: "Create, edit and cancel events." },
  { key: "manage_apps", label: "Manage apps", desc: "Add, change and remove apps that post messages." },
  { key: "manage_messages", label: "Manage messages", desc: "Delete and pin anyone's messages." },
  { key: "mute_members", label: "Warn and mute members", desc: "Give warnings, and temporarily mute members." },
  { key: "ban_members", label: "Kick and ban members", desc: "Kick, ban and unban members." },
  { key: "manage_rules", label: "Manage rules", desc: "Edit the nest's rules." },
  { key: "manage_words", label: "Manage filters", desc: "Edit the blocked-word list and automatic moderation." },
  { key: "view_reports", label: "View reports", desc: "See and resolve member reports." },
  { key: "view_staff_channels", label: "View staff channels", desc: "Access staff-only channels." },
  { key: "mention_everyone", label: "Mention everyone", desc: "Notify the whole nest with @everyone and @here." },
  { key: "view_audit_log", label: "View audit log", desc: "See what staff have changed, and when." },
  { key: "view_analytics", label: "View analytics", desc: "See this nest's analytics and stats." }
];

export const PERMISSION_KEYS: string[] = PERMISSIONS.map((p) => p.key);

// Permissions that, if held, make someone "staff" (shown moderation tools).
export const STAFF_PERMS: string[] = [
  "manage_nest", "manage_invites", "manage_roles", "manage_channels", "manage_messages", "mute_members",
  "ban_members", "manage_rules", "manage_words", "view_reports", "view_analytics", "view_audit_log"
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

// Who someone is in one nest, as far as channels care. "active" is false for
// people who are banned or whose nest is closed, and they can open nothing.
export interface Viewer { role: string; perms: string[]; active?: boolean; }
export interface ChannelRules {
  kind: string;
  visibility: string; // "public" | "staff" | "roles"
  viewRoles?: string[] | null; // role keys, used when visibility is "roles"
  postRoles?: string[] | null; // role keys, or null for the channel type's own rule
}

// Who can open a channel. Every read path (list, history, search, pins, files)
// must go through this so a hidden channel cannot leak from a side door.
export function canViewChannel(who: Viewer, channel: Omit<ChannelRules, "kind" | "postRoles">): boolean {
  if (who.active === false) return false;
  if (channel.visibility === "roles") return hasPerm(who.perms, "administrator") || !!channel.viewRoles?.includes(who.role);
  return channel.visibility !== "staff" || hasPerm(who.perms, "view_staff_channels");
}

// Chosen roles win over the channel type. Without them, announcement channels
// are for people who manage messages, and anyone who can see the rest can post.
export function canPostIn(who: Viewer, channel: ChannelRules): boolean {
  if (!canViewChannel(who, channel)) return false;
  if (channel.postRoles) return hasPerm(who.perms, "administrator") || channel.postRoles.includes(who.role);
  return channel.kind !== "announcement" || hasPerm(who.perms, "manage_messages");
}

// ---------- the Aviary ----------
// Power over the whole app rather than one nest. It is only ever used through
// the Aviary; inside a nest, keepers and wardens have just the role they hold there.
export type AppRole = "member" | "warden" | "keeper";
export const APP_ROLE_LABEL: Record<AppRole, string> = { member: "Member", warden: "Warden", keeper: "Keeper" };
const APP_RANK: Record<string, number> = { member: 0, warden: 1, keeper: 2 };
export function appRank(role: string | null | undefined): number { return APP_RANK[role ?? ""] ?? 0; }
export function isAviaryStaff(role: string | null | undefined): boolean { return appRank(role) > 0; }
