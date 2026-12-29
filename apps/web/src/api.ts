import type { Attachment, AutoMod, ChatMessage, EmojiKind, EventAnswer, EventRepeat, NestApp, NestEmoji, NestEvent, NotifyLevel, SystemList } from "@sparrow/shared";

function resolveApi(): string {
  if (import.meta.env.VITE_API_URL) return import.meta.env.VITE_API_URL;
  const { protocol, hostname } = window.location;
  const local = hostname === "localhost" || hostname === "127.0.0.1" || /^[0-9.]+$/.test(hostname);
  return local ? "http://localhost:3001" : `${protocol}//api.${hostname.replace(/^app\./, "")}`;
}

const API = resolveApi();

// Which nest requests are about. Set by the app when you switch nests.
let nest = "";
export function setNest(id: string): void { nest = id; }

export interface AuthUser { id: string; email: string; username: string | null; displayName: string; emailVerified?: boolean; appRole?: string; }
export interface AuthResult { token: string; user: AuthUser; }
export interface AuthChallenge { mfaRequired?: boolean; enrollRequired?: boolean; laterLeft?: number; mfaToken?: string; token?: string; user?: AuthUser; methods?: string[]; }
export interface EnableResult { token: string; user: AuthUser; recoveryCodes: string[]; }
export interface LastMessage { id: string; authorId: string; authorName: string; text: string; system?: boolean; at: string; }
export interface Channel { last?: LastMessage | null; notify?: NotifyLevel | null; id: string; name: string; kind: string; slowMode?: number; category?: string | null; visibility?: string; topic?: string | null; position?: number; parentId?: string | null; parentMessageId?: string | null; unread?: number; mentions?: number; canPost?: boolean; viewRoles?: string[] | null; postRoles?: string[] | null; }

// A random key this browser makes up once, so Sparrow can tell a device you have
// used before from a new one. Only sent when signing in, and it outlasts signing out.
function deviceKey(): string {
  try {
    let key = localStorage.getItem("sparrow.device");
    if (!key) {
      key = Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, "0")).join("");
      localStorage.setItem("sparrow.device", key);
    }
    return key;
  } catch { return ""; }
}

async function request<T>(path: string, opts: { method?: string; body?: unknown; token?: string } = {}): Promise<T> {
  const headers: Record<string, string> = {};
  if (opts.body !== undefined) headers["Content-Type"] = "application/json";
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  if (nest) headers["X-Sparrow-Nest"] = nest;
  const device = path.startsWith("/auth/") ? deviceKey() : "";
  if (device) headers["X-Sparrow-Device"] = device;
  const res = await fetch(`${API}${path}`, {
    method: opts.method ?? "GET",
    headers,
    cache: "no-store",
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { const err: Error & { status?: number } = new Error((data as { error?: string }).error ?? "Request failed"); err.status = res.status; throw err; }
  return data as T;
}

export function register(email: string, username: string, displayName: string, password: string): Promise<AuthChallenge> {
  return request("/auth/register", { method: "POST", body: { email, username, displayName, password } });
}

export function login(email: string, password: string): Promise<AuthChallenge> {
  return request("/auth/login", { method: "POST", body: { email, password } });
}

export interface Profile { bio: string | null; timezone: string | null; bannerUrl?: string | null; premiumUntil?: string | null; subscription?: { status: "renewing" | "ending" | "failed"; until: string } | null; }
export interface PublicProfile { id: string; username: string | null; displayName: string; role: string; songbird: boolean; bio: string | null; timezone: string | null; avatarUrl?: string | null; bannerUrl?: string | null; joinedAt: string; }
export interface MeResult { user: AuthUser; usernameChangeableAt: string | null; profile: Profile; rules: string | null; rulesRequired: boolean; permissions: string[]; rank: number; roleLabel: string; roleColor: string | null; }
export function getMe(token: string): Promise<MeResult> {
  return request("/me", { token });
}

export function updateProfile(token: string, fields: Partial<Profile>): Promise<{ profile: Profile }> {
  return request("/me/profile", { method: "PATCH", body: fields, token });
}
export function getUserProfile(token: string, id: string): Promise<{ profile: PublicProfile }> {
  return request(`/users/${id}`, { token });
}

export function getRules(token: string): Promise<{ rules: string | null; updatedAt: string | null }> {
  return request("/rules", { token });
}
export function setRules(token: string, rules: string): Promise<{ rules: string | null; updatedAt: string | null }> {
  return request("/rules", { method: "PUT", body: { rules }, token });
}
// ---------- Songbird ----------
export interface PremiumPrice { amount: number; currency: string; interval: string; }
export async function getPremiumPrice(token: string): Promise<PremiumPrice | null> { return (await request<{ price: PremiumPrice | null }>("/premium", { token })).price; }
export async function openPremiumPage(token: string, where: "checkout" | "manage"): Promise<string> { return (await request<{ url: string }>(`/me/premium/${where}`, { method: "POST", token })).url; }
export function refreshPremium(token: string): Promise<unknown> { return request("/me/premium/refresh", { method: "POST", token }); }

export interface SignIn { id: string; device: string; createdAt: string; lastSeenAt: string; current: boolean; }
export async function listSignIns(token: string): Promise<SignIn[]> { return (await request<{ sessions: SignIn[] }>("/me/sessions", { token })).sessions; }
export function endSignIn(token: string, id: string): Promise<{ ok: boolean }> { return request(`/me/sessions/${id}`, { method: "DELETE", token }); }
export function endOtherSignIns(token: string): Promise<{ ok: boolean }> { return request("/me/sessions/end-others", { method: "POST", token }); }
export interface BlockedPerson { id: string; displayName: string; username: string | null; }
export async function listBlocks(token: string): Promise<BlockedPerson[]> { return (await request<{ people: BlockedPerson[] }>("/me/blocks", { token })).people; }
export function setBlock(token: string, id: string, on: boolean): Promise<unknown> { return request(`/me/blocks/${id}`, { method: on ? "PUT" : "DELETE", token }); }
export function deleteMyAccount(token: string, password: string): Promise<unknown> { return request("/me/delete", { method: "POST", token, body: { password } }); }
// What Sparrow keeps about you, saved as a file on this device.
export async function downloadMyData(token: string): Promise<void> {
  const data = await request<unknown>("/me/export", { token });
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
  const a = document.createElement("a");
  a.href = url; a.download = `sparrow-data-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
export async function pushKey(token: string): Promise<string> { return (await request<{ key: string }>("/push/key", { token })).key; }
export const pushRenewUrl = `${API}/push/renew`;
export function pushSubscribe(token: string, device: { endpoint: string; p256dh: string; auth: string }): Promise<{ ok: boolean }> { return request("/push/subscribe", { method: "POST", token, body: device }); }
export function pushUnsubscribe(token: string): Promise<{ ok: boolean }> { return request("/push/unsubscribe", { method: "POST", token }); }
export function pushTest(token: string): Promise<{ ok: boolean }> { return request("/push/test", { method: "POST", token }); }
export function logout(token: string): Promise<{ ok: boolean }> { return request("/auth/logout", { method: "POST", token }); }
export function acceptRules(token: string): Promise<{ ok: boolean }> {
  return request("/me/accept-rules", { method: "POST", token });
}

export function getChannels(token: string): Promise<{ channels: Channel[]; categories: string[] }> {
  return request("/channels", { token });
}
export function createCategory(token: string, name: string): Promise<{ name: string }> { return request("/categories", { method: "POST", body: { name }, token }); }
export function updateCategory(token: string, name: string, change: { to: string } | { before: string | null }): Promise<{ name: string }> { return request("/categories", { method: "PATCH", body: { name, ...change }, token }); }
export function deleteCategory(token: string, name: string): Promise<unknown> { return request(`/categories?name=${encodeURIComponent(name)}`, { method: "DELETE", token }); }

export async function createChannel(token: string, name: string, opts: { category?: string | null; visibility?: string; viewRoles?: string[]; kind?: string } = {}): Promise<Channel> {
  return (await request<{ channel: Channel }>("/channels", { method: "POST", body: { name, category: opts.category ?? null, visibility: opts.visibility ?? "public", viewRoles: opts.viewRoles, kind: opts.kind ?? "text" }, token })).channel;
}

export function changeUsername(token: string, username: string): Promise<AuthResult> {
  return request("/me/username", { method: "PATCH", body: { username }, token });
}

export function changeDisplayName(token: string, displayName: string): Promise<AuthResult> {
  return request("/me/display-name", { method: "PATCH", body: { displayName }, token });
}

export function forgotPassword(email: string): Promise<{ ok: boolean }> {
  return request("/auth/forgot-password", { method: "POST", body: { email } });
}

export function resetPassword(token: string, password: string): Promise<{ ok: boolean }> {
  return request("/auth/reset-password", { method: "POST", body: { token, password } });
}

export function verifyEmail(token: string): Promise<{ ok: boolean }> {
  return request("/auth/verify", { method: "POST", body: { token } });
}

export function resendVerification(email: string): Promise<{ ok: boolean }> {
  return request("/auth/resend-verification", { method: "POST", body: { email } });
}

export function mfaSetup(mfaToken: string): Promise<{ secret: string; otpauth: string }> {
  return request("/auth/mfa/setup", { method: "POST", body: { mfaToken } });
}

export function mfaEnable(mfaToken: string, method: "totp" | "email", code: string): Promise<EnableResult> {
  return request("/auth/mfa/enable", { method: "POST", body: { mfaToken, method, code } });
}

export interface Security { method: "none" | "email" | "app"; email: string; recoveryLeft: number; }
export function getSecurity(token: string): Promise<Security> { return request("/me/security", { token }); }
export function startSecurity(token: string, method: "app" | "email", password: string): Promise<{ secret?: string; otpauth?: string }> { return request("/me/security/start", { method: "POST", token, body: { method, password } }); }
export function finishSecurity(token: string, method: "app" | "email", code: string): Promise<{ recoveryCodes: string[] | null }> { return request("/me/security/finish", { method: "POST", token, body: { method, code } }); }
export async function newRecoveryCodes(token: string, password: string): Promise<string[]> { return (await request<{ recoveryCodes: string[] }>("/me/security/recovery", { method: "POST", token, body: { password } })).recoveryCodes; }

export function mfaLater(mfaToken: string): Promise<AuthResult> {
  return request("/auth/mfa/later", { method: "POST", body: { mfaToken } });
}

export function mfaVerify(mfaToken: string, method: string, code: string): Promise<AuthResult> {
  return request("/auth/mfa/verify", { method: "POST", body: { mfaToken, method, code } });
}

export function mfaEmailCode(mfaToken: string): Promise<{ ok: boolean }> {
  return request("/auth/mfa/email-code", { method: "POST", body: { mfaToken } });
}

// --- moderation, channel admin, analytics ---
export interface ReportInput { messageId?: string; reportedUserId?: string; reason: string; }
export function reportContent(token: string, input: ReportInput): Promise<{ ok: boolean }> {
  return request("/reports", { method: "POST", body: input, token });
}

export interface AdminReport {
  id: string; reason: string; createdAt: string;
  reportedUserId: string | null; reportedName: string | null; reporterName: string | null;
  messageId: string | null; messageContent: string | null; messageDeleted?: boolean; channelId: string | null;
}
export async function reportsCount(token: string): Promise<number> {
  return (await request<{ count: number }>("/admin/reports/count", { token })).count;
}

export async function adminReports(token: string): Promise<AdminReport[]> {
  return (await request<{ reports: AdminReport[] }>("/admin/reports", { token })).reports;
}
export function resolveReport(token: string, id: string): Promise<{ ok: boolean }> {
  return request(`/admin/reports/${id}/resolve`, { method: "POST", token });
}

export interface Member { owner?: boolean; id: string; username: string | null; displayName: string; role: string; roleLabel?: string; roleColor?: string | null; rank?: number; banned: boolean; mutedUntil: string | null; createdAt: string; warnings?: number; }
export async function adminMembers(token: string): Promise<Member[]> {
  return (await request<{ members: Member[] }>("/admin/members", { token })).members;
}
export function muteMember(token: string, id: string, minutes: number): Promise<{ ok: boolean }> {
  return request(`/admin/members/${id}/mute`, { method: "POST", body: { minutes }, token });
}
export interface PendingWarning { id: string; reason: string; aviary: boolean; nestName: string | null; createdAt: string; }
export interface Warning extends PendingWarning { issuedBy: string | null; acknowledgedAt: string | null; }
export async function myWarnings(token: string): Promise<PendingWarning[]> { return (await request<{ warnings: PendingWarning[] }>("/me/warnings", { token })).warnings; }
export function acknowledgeWarning(token: string, id: string): Promise<{ ok: boolean }> { return request(`/me/warnings/${id}/acknowledge`, { method: "POST", token }); }
export async function memberWarnings(token: string, id: string): Promise<Warning[]> { return (await request<{ warnings: Warning[] }>(`/admin/members/${id}/warnings`, { token })).warnings; }
export function warnMember(token: string, id: string, reason: string): Promise<{ ok: boolean }> { return request(`/admin/members/${id}/warnings`, { method: "POST", body: { reason }, token }); }
export function withdrawWarning(token: string, id: string, warningId: string): Promise<{ ok: boolean }> { return request(`/admin/members/${id}/warnings/${warningId}`, { method: "DELETE", token }); }
export function unmuteMember(token: string, id: string): Promise<{ ok: boolean }> {
  return request(`/admin/members/${id}/unmute`, { method: "POST", token });
}
export function banMember(token: string, id: string): Promise<{ ok: boolean }> {
  return request(`/admin/members/${id}/ban`, { method: "POST", token });
}
export function unbanMember(token: string, id: string): Promise<{ ok: boolean }> {
  return request(`/admin/members/${id}/unban`, { method: "POST", token });
}

export function removeMember(token: string, id: string): Promise<{ ok: boolean }> {
  return request(`/admin/members/${id}/remove`, { method: "POST", token });
}

export interface Role { id: string; name: string; label: string; color: string | null; rank: number; permissions: string[]; isSystem: boolean; }

export async function getRoles(token: string): Promise<Role[]> {
  return (await request<{ roles: Role[] }>("/roles", { token })).roles;
}
export async function createRole(token: string, body: { label: string; color?: string | null; rank?: number; permissions?: string[] }): Promise<Role> {
  return (await request<{ role: Role }>("/admin/roles", { method: "POST", body, token })).role;
}
export async function updateRole(token: string, id: string, body: { label?: string; color?: string | null; rank?: number; permissions?: string[] }): Promise<Role> {
  return (await request<{ role: Role }>(`/admin/roles/${id}`, { method: "PATCH", body, token })).role;
}
// Puts a role just above another, or as low as it can go when before is null.
export function moveRole(token: string, id: string, before: string | null): Promise<unknown> {
  return request(`/admin/roles/${id}/move`, { method: "POST", body: { before }, token });
}
export async function deleteRole(token: string, id: string): Promise<{ ok: boolean }> {
  return request(`/admin/roles/${id}`, { method: "DELETE", token });
}

export function setMemberRole(token: string, id: string, role: string): Promise<{ ok: boolean; role: string }> {
  return request(`/admin/members/${id}/role`, { method: "POST", body: { role }, token });
}

export interface ChannelPatch { name?: string; topic?: string | null; category?: string | null; kind?: string; visibility?: string; viewRoles?: string[]; postRoles?: string[] | null; slowModeSeconds?: number; position?: number; }
export async function updateChannel(token: string, id: string, body: ChannelPatch): Promise<Channel> {
  return (await request<{ channel: Channel }>(`/channels/${id}`, { method: "PATCH", body, token })).channel;
}
// Arranges one category: the channels listed end up in it, in that order.
export function orderChannels(token: string, category: string | null, ids: string[]): Promise<unknown> {
  return request("/channels/order", { method: "PUT", body: { category, ids }, token });
}
export async function createThread(token: string, channelId: string, messageId: string, name: string): Promise<Channel> {
  return (await request<{ channel: Channel }>(`/channels/${channelId}/threads`, { method: "POST", body: { messageId, name }, token })).channel;
}
export function deleteChannel(token: string, id: string): Promise<{ ok: boolean }> {
  return request(`/channels/${id}`, { method: "DELETE", token });
}

export interface Stats {
  members: number; messages: number; channels: number; banned: number;
  perChannel: { name: string; count: number }[];
  messagesPerDay: { day: string; count: number }[];
  joinsPerDay: { day: string; count: number }[];
}
export function adminStats(token: string): Promise<Stats> {
  return request("/admin/stats", { token });
}

export interface BlockedWord { id: string; word: string; }
export async function getAutoMod(token: string): Promise<AutoMod> { return (await request<{ automod: AutoMod }>("/admin/automod", { token })).automod; }
export async function saveAutoMod(token: string, next: AutoMod): Promise<AutoMod> { return (await request<{ automod: AutoMod }>("/admin/automod", { method: "PUT", body: next, token })).automod; }
export async function adminWords(token: string): Promise<BlockedWord[]> {
  return (await request<{ words: BlockedWord[] }>("/admin/words", { token })).words;
}
export function addWord(token: string, word: string): Promise<{ ok: boolean }> {
  return request("/admin/words", { method: "POST", body: { word }, token });
}
export function removeWord(token: string, id: string): Promise<{ ok: boolean }> {
  return request(`/admin/words/${id}`, { method: "DELETE", token });
}

export interface PinnedMessage { id: string; content: string; authorName: string; createdAt: string; }
export async function channelPins(token: string, channelId: string): Promise<PinnedMessage[]> {
  return (await request<{ pins: PinnedMessage[] }>(`/channels/${channelId}/pins`, { token })).pins;
}

export interface SearchResult { id: string; channelId: string; channelName: string; authorName: string; content: string; createdAt: string; }
export async function searchMessages(token: string, q: string): Promise<SearchResult[]> {
  return (await request<{ results: SearchResult[] }>(`/search?q=${encodeURIComponent(q)}`, { token })).results;
}

export interface RosterMember { songbird: boolean; id: string; displayName: string; username: string | null; role: string; roleLabel: string; roleColor: string | null; rank: number; avatarUrl: string | null; }
export async function listMembers(token: string): Promise<RosterMember[]> {
  return (await request<{ members: RosterMember[] }>("/members", { token })).members;
}

export interface HistoryPage { messages: ChatMessage[]; hasMore: boolean; hasNewer: boolean; }
export function getMessages(token: string, channelId: string, where: "before" | "after" | "around", messageId: string): Promise<HistoryPage> {
  return request(`/channels/${channelId}/messages?${where}=${messageId}`, { token });
}

export interface AuditEntry { id: string; action: string; target: string | null; detail: string | null; actorName: string; createdAt: string; }
export async function adminAudit(token: string): Promise<AuditEntry[]> {
  return (await request<{ entries: AuditEntry[] }>("/admin/audit", { token })).entries;
}

// ---------- files ----------
export function fileHref(path: string): string { return `${API}${path}`; }

export async function uploadFile(token: string, blob: Blob, filename: string, dims?: { width: number; height: number }): Promise<Attachment> {
  const q = new URLSearchParams({ filename });
  if (dims) { q.set("width", String(dims.width)); q.set("height", String(dims.height)); }
  const res = await fetch(`${API}/uploads?${q}`, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/octet-stream" }, body: blob });
  const data = await res.json().catch(() => ({})) as { attachment?: Attachment; error?: string };
  if (!res.ok || !data.attachment) throw new Error(res.status === 413 ? "that file is too large" : data.error ?? "Upload failed");
  return data.attachment;
}
export function discardUpload(token: string, id: string): Promise<{ ok: boolean }> {
  return request(`/uploads/${id}`, { method: "DELETE", token });
}
export function setAvatar(token: string, attachmentId: string | null): Promise<{ avatarUrl: string | null }> {
  return request("/me/avatar", { method: "PUT", body: { attachmentId }, token });
}
export function setBanner(token: string, attachmentId: string | null): Promise<{ bannerUrl: string | null }> {
  return request("/me/banner", { method: "PUT", body: { attachmentId }, token });
}

// ---------- events ----------
export interface EventFields { title: string; place: string; description: string; startsAt: string | null; endsAt: string | null; repeats: EventRepeat | null; timezone: string; }
export async function listEvents(token: string): Promise<NestEvent[]> { return (await request<{ events: NestEvent[] }>("/events", { token })).events; }
export function saveEvent(token: string, id: string | null, fields: EventFields): Promise<unknown> { return request(id ? `/events/${id}` : "/events", { method: id ? "PATCH" : "POST", body: fields, token }); }
export function cancelEvent(token: string, id: string, all: boolean): Promise<unknown> { return request(`/events/${id}/cancel`, { method: "POST", body: { all }, token }); }
export function answerEvent(token: string, id: string, answer: EventAnswer | null): Promise<unknown> { return request(`/events/${id}/reply`, { method: "PUT", body: { answer }, token }); }

// Your own link to follow a nest's events in another calendar.
export interface CalendarLink { createdAt: string; lastUsedAt: string | null; }
export async function getCalendarLink(token: string): Promise<CalendarLink | null> { return (await request<{ link: CalendarLink | null }>("/events/calendar", { token })).link; }
export async function makeCalendarLink(token: string): Promise<string> { return (await request<{ url: string }>("/events/calendar", { method: "POST", token })).url; }
export function endCalendarLink(token: string): Promise<unknown> { return request("/events/calendar", { method: "DELETE", token }); }

// ---------- apps ----------
export interface AppFields { name: string; channelId: string; mentions: boolean; attachmentId?: string | null; }
export async function listApps(token: string): Promise<NestApp[]> { return (await request<{ apps: NestApp[] }>("/apps", { token })).apps; }
export function addApp(token: string, body: AppFields): Promise<{ id: string; url: string }> { return request("/apps", { method: "POST", body, token }); }
export function changeApp(token: string, id: string, body: AppFields): Promise<unknown> { return request(`/apps/${id}`, { method: "PATCH", body, token }); }
export async function newAppLink(token: string, id: string): Promise<string> { return (await request<{ url: string }>(`/apps/${id}/new-link`, { method: "POST", token })).url; }
export function testApp(token: string, id: string): Promise<unknown> { return request(`/apps/${id}/test`, { method: "POST", token }); }
export function removeApp(token: string, id: string): Promise<unknown> { return request(`/apps/${id}`, { method: "DELETE", token }); }

// ---------- emojis and stickers ----------
export interface EmojiList { items: NestEmoji[]; elsewhere: (NestEmoji & { nestName: string })[]; limit: number; }
export function listEmojis(token: string): Promise<EmojiList> { return request("/emojis", { token }); }
export function addEmoji(token: string, kind: EmojiKind, name: string, attachmentId: string): Promise<{ ok: boolean }> { return request("/emojis", { method: "POST", body: { kind, name, attachmentId }, token }); }
export function removeEmoji(token: string, id: string): Promise<{ ok: boolean }> { return request(`/emojis/${id}`, { method: "DELETE", token }); }

// ---------- nests ----------
// "saved" is only for the owner: what they set up with Songbird, even while it does not show.
export interface Nest { id: string; name: string; description: string | null; iconUrl: string | null; bannerUrl: string | null; saved?: { bannerUrl: string | null; inviteMessage: string | null }; home: boolean; approval: boolean; owner: boolean; closed: boolean; closedReason: string | null; unread: boolean; mentions: number; notify: NotifyLevel; }
export function listNests(token: string): Promise<{ nests: Nest[]; canCreate: boolean; needsPremium: boolean }> { return request("/nests", { token }); }
export async function createNest(token: string, name: string): Promise<{ id: string; name: string }> { return (await request<{ nest: { id: string; name: string } }>("/nests", { method: "POST", body: { name }, token })).nest; }
export function updateNest(token: string, id: string, body: { name?: string; description?: string; approval?: boolean }): Promise<unknown> { return request(`/nests/${id}`, { method: "PATCH", body, token }); }
export function setNestBanner(token: string, id: string, attachmentId: string | null): Promise<{ bannerUrl: string | null }> { return request(`/nests/${id}/banner`, { method: "PUT", body: { attachmentId }, token }); }
export function setInviteMessage(token: string, id: string, inviteMessage: string): Promise<unknown> { return request(`/nests/${id}`, { method: "PATCH", body: { inviteMessage }, token }); }
export function setNestPicture(token: string, id: string, attachmentId: string | null): Promise<{ iconUrl: string | null }> { return request(`/nests/${id}/picture`, { method: "PUT", body: { attachmentId }, token }); }
export function deleteNest(token: string, id: string, confirm: string): Promise<unknown> { return request(`/nests/${id}`, { method: "DELETE", body: { confirm }, token }); }
export function setNestNotify(token: string, id: string, level: NotifyLevel): Promise<unknown> { return request(`/nests/${id}/notify`, { method: "PUT", body: { level }, token }); }
export function setChannelNotify(token: string, id: string, level: NotifyLevel | null): Promise<unknown> { return request(`/channels/${id}/notify`, { method: "PUT", body: { level }, token }); }
export function leaveNest(token: string, id: string): Promise<unknown> { return request(`/nests/${id}/leave`, { method: "POST", token }); }
export function transferNest(token: string, id: string, userId: string): Promise<unknown> { return request(`/nests/${id}/owner`, { method: "POST", body: { userId }, token }); }

export interface Invite { code: string; uses: number; maxUses: number | null; expiresAt: string | null; createdAt: string; createdBy: string | null; }
export interface InvitePreview { id: string; name: string; description: string | null; iconUrl: string | null; bannerUrl: string | null; inviteMessage: string | null; members: number; joined: boolean; approval: boolean; waiting: boolean; }
export interface JoinRequest { id: string; displayName: string; username: string | null; avatarUrl: string | null; joinedAt: string; note: string | null; at: string; }
export async function listInvites(token: string): Promise<Invite[]> { return (await request<{ invites: Invite[] }>("/admin/invites", { token })).invites; }
export async function createInvite(token: string, days: number, maxUses: number): Promise<string> { return (await request<{ code: string }>("/admin/invites", { method: "POST", body: { days, maxUses }, token })).code; }
export function cancelInvite(token: string, code: string): Promise<unknown> { return request(`/admin/invites/${code}`, { method: "DELETE", token }); }
export async function getInvite(token: string, code: string): Promise<InvitePreview> { return (await request<{ nest: InvitePreview }>(`/invites/${code}`, { token })).nest; }
export async function joinByInvite(token: string, code: string, note = ""): Promise<{ id: string; waiting: boolean }> { const r = await request<{ nest: { id: string }; waiting?: boolean }>(`/invites/${code}/join`, { method: "POST", body: { note }, token }); return { id: r.nest.id, waiting: !!r.waiting }; }
export async function listRequests(token: string): Promise<JoinRequest[]> { return (await request<{ requests: JoinRequest[] }>("/admin/requests", { token })).requests; }
export function answerRequest(token: string, id: string, answer: "approve" | "decline"): Promise<unknown> { return request(`/admin/requests/${id}/${answer}`, { method: "POST", token }); }
export function withdrawRequest(token: string, nestId: string): Promise<unknown> { return request(`/nests/${nestId}/request`, { method: "DELETE", token }); }

// ---------- the Aviary ----------
type Day = { day: string; count: number };
export interface AviaryOverview { totals: { nests: number; closed: number; people: number; suspended: number; messages: number; reports: number }; messagesPerDay: Day[]; joinsPerDay: Day[]; }
export interface AviaryNest { id: string; name: string; description: string | null; iconUrl: string | null; bannerUrl: string | null; inviteMessage: string | null; ownerId: string | null; ownerName: string | null; ownerUsername: string | null; home: boolean; closedAt: string | null; closedReason: string | null; createdAt: string; members: number; messages: number; reports: number; lastMessageAt: string | null; }
export interface AviaryNestDetail {
  emojis: NestEmoji[];
  events: NestEvent[];
  apps: NestApp[];
  nest: AviaryNest;
  channels: { id: string; name: string; kind: string; visibility: string; parentId: string | null; messages: number }[];
  members: { id: string; displayName: string; username: string | null; appRole: string; suspended: boolean; role: string; roleLabel: string; banned: boolean; mutedUntil: string | null; joinedAt: string; avatarUrl: string | null }[];
}
export interface AviaryReport { id: string; reason: string; createdAt: string; handledAt: string | null; handledBy: string | null; nestId: string | null; nestName: string | null; channelId: string | null; channelName: string | null; messageId: string | null; content: string | null; removed: boolean; reporterName: string | null; reportedUserId: string | null; reportedName: string | null; reportedSuspended: boolean | null; }
export interface AviaryPerson { id: string; displayName: string; username: string | null; email: string | null; appRole: string; suspended: boolean; mutedUntil: string | null; createdAt: string; nests: number; reports: number; warnings: number; avatarUrl: string | null; bannerUrl: string | null; premiumUntil: string | null; given: boolean; subscribed: boolean; }
export interface AviaryLogEntry { id: string; action: string; target: string | null; detail: string | null; actorName: string; nestName: string | null; createdAt: string; }

export function aviary(token: string) {
  const get = <T,>(path: string, q: Record<string, string | number> = {}) => request<T>(`/aviary${path}?${new URLSearchParams(Object.entries(q).filter(([, v]) => v !== "").map(([k, v]) => [k, String(v)]))}`, { token });
  const send = (method: string, path: string, body: unknown = {}) => request<unknown>(`/aviary${path}`, { method, body, token });
  return {
    overview: () => get<AviaryOverview>("/overview"),
    settings: () => get<{ nestCreation: "staff" | "everyone" }>("/settings"),
    saveSettings: (nestCreation: "staff" | "everyone") => send("PUT", "/settings", { nestCreation }),
    nests: async (q: string, page: number) => { const r = await get<{ nests: AviaryNest[]; more: boolean }>("/nests", { q, page }); return { rows: r.nests, more: r.more }; },
    nest: (id: string) => get<AviaryNestDetail>(`/nests/${id}`),
    close: (id: string, reason: string) => send("POST", `/nests/${id}/close`, { reason }),
    reopen: (id: string) => send("POST", `/nests/${id}/reopen`),
    giveNest: (id: string, userId: string) => send("POST", `/nests/${id}/owner`, { userId }),
    deleteNest: (id: string, confirm: string) => send("DELETE", `/nests/${id}`, { confirm }),
    member: (nestId: string, id: string, action: "ban" | "unban" | "remove") => send("POST", `/nests/${nestId}/members/${id}/${action}`),
    read: (channelId: string, q: { before?: string; around?: string }) => get<HistoryPage>(`/channels/${channelId}/messages`, q as Record<string, string>),
    removeEvent: (id: string) => send("DELETE", `/events/${id}`),
    switchApp: (id: string, on: boolean) => send("POST", `/apps/${id}/${on ? "on" : "off"}`),
    removeEmoji: (id: string) => send("DELETE", `/emojis/${id}`),
    removeMessage: (id: string) => send("DELETE", `/messages/${id}`),
    reports: async (resolved: boolean, page: number) => { const r = await get<{ reports: AviaryReport[]; more: boolean }>("/reports", { status: resolved ? "resolved" : "open", page }); return { rows: r.reports, more: r.more }; },
    resolve: (id: string) => send("POST", `/reports/${id}/resolve`),
    people: async (q: string, show: string, page: number) => { const r = await get<{ people: AviaryPerson[]; more: boolean }>("/people", { q, show, page }); return { rows: r.people, more: r.more }; },
    personNests: async (id: string) => (await get<{ nests: { id: string; name: string; role: string; banned: boolean }[] }>(`/people/${id}/nests`)).nests,
    suspend: (id: string, reason: string) => send("POST", `/people/${id}/suspend`, { reason }),
    warnings: async (id: string) => (await get<{ warnings: Warning[] }>(`/people/${id}/warnings`)).warnings,
    warn: (id: string, reason: string) => send("POST", `/people/${id}/warnings`, { reason }),
    withdraw: (id: string, warningId: string) => send("DELETE", `/people/${id}/warnings/${warningId}`),
    premium: (id: string, months: number) => send("POST", `/people/${id}/premium`, { months }),
    clearNestPicture: (id: string) => send("POST", `/nests/${id}/clear-picture`),
    clearPictures: (id: string) => send("POST", `/people/${id}/clear-pictures`),
    restore: (id: string) => send("POST", `/people/${id}/restore`),
    mute: (id: string, minutes: number) => send("POST", `/people/${id}/mute`, { minutes }),
    setRole: (id: string, role: string) => send("POST", `/people/${id}/role`, { role }),
    words: () => get<{ words: BlockedWord[]; list: SystemList }>("/words"),
    addSite: (site: string) => send("POST", "/sites", { site }),
    removeSite: (site: string) => send("DELETE", `/sites/${encodeURIComponent(site)}`),
    setBuiltIn: (entry: string, blocked: boolean) => send("PUT", "/built-in", { entry, blocked }),
    addWord: (word: string) => send("POST", "/words", { word }),
    removeWord: (id: string) => send("DELETE", `/words/${id}`),
    log: async (page: number) => { const r = await get<{ entries: AviaryLogEntry[]; more: boolean }>("/log", { page }); return { rows: r.entries, more: r.more }; }
  };
}
