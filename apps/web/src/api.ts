function resolveApi(): string {
  if (import.meta.env.VITE_API_URL) return import.meta.env.VITE_API_URL;
  const { protocol, hostname } = window.location;
  const local = hostname === "localhost" || hostname === "127.0.0.1" || /^[0-9.]+$/.test(hostname);
  return local ? "http://localhost:3001" : `${protocol}//api.${hostname.replace(/^app\./, "")}`;
}

const API = resolveApi();

export interface AuthUser { id: string; email: string; username: string | null; displayName: string; emailVerified?: boolean; }
export interface AuthResult { token: string; user: AuthUser; }
export interface AuthChallenge { mfaRequired?: boolean; enrollRequired?: boolean; mfaToken?: string; token?: string; user?: AuthUser; methods?: string[]; }
export interface EnableResult { token: string; user: AuthUser; recoveryCodes: string[]; }
export interface Channel { id: string; name: string; kind: string; slowMode?: number; category?: string | null; visibility?: string; }

async function request<T>(path: string, opts: { method?: string; body?: unknown; token?: string } = {}): Promise<T> {
  const headers: Record<string, string> = {};
  if (opts.body !== undefined) headers["Content-Type"] = "application/json";
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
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

export interface Profile { bio: string | null; pronouns: string | null; timezone: string | null; }
export interface PublicProfile { id: string; username: string | null; displayName: string; role: string; bio: string | null; pronouns: string | null; timezone: string | null; joinedAt: string; }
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
export function acceptRules(token: string): Promise<{ ok: boolean }> {
  return request("/me/accept-rules", { method: "POST", token });
}

export async function getChannels(token: string): Promise<Channel[]> {
  return (await request<{ channels: Channel[] }>("/channels", { token })).channels;
}

export async function createChannel(token: string, name: string, opts: { category?: string | null; visibility?: string; kind?: string } = {}): Promise<Channel> {
  return (await request<{ channel: Channel }>("/channels", { method: "POST", body: { name, category: opts.category ?? null, visibility: opts.visibility ?? "public", kind: opts.kind ?? "text" }, token })).channel;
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

export function resendVerification(email: string): Promise<{ ok: boolean }> {
  return request("/auth/resend-verification", { method: "POST", body: { email } });
}

export function mfaSetup(mfaToken: string): Promise<{ secret: string; otpauth: string }> {
  return request("/auth/mfa/setup", { method: "POST", body: { mfaToken } });
}

export function mfaEnable(mfaToken: string, code: string): Promise<EnableResult> {
  return request("/auth/mfa/enable", { method: "POST", body: { mfaToken, code } });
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
  messageId: string | null; messageContent: string | null; channelId: string | null;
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

export interface Member { id: string; username: string | null; displayName: string; role: string; roleLabel?: string; roleColor?: string | null; rank?: number; banned: boolean; mutedUntil: string | null; createdAt: string; }
export async function adminMembers(token: string): Promise<Member[]> {
  return (await request<{ members: Member[] }>("/admin/members", { token })).members;
}
export function muteMember(token: string, id: string, minutes: number): Promise<{ ok: boolean }> {
  return request(`/admin/members/${id}/mute`, { method: "POST", body: { minutes }, token });
}
export function unmuteMember(token: string, id: string): Promise<{ ok: boolean }> {
  return request(`/admin/members/${id}/unmute`, { method: "POST", token });
}
export function banMember(token: string, id: string): Promise<{ ok: boolean }> {
  return request(`/admin/members/${id}/ban`, { method: "POST", token });
}
export function unbanMember(token: string, id: string): Promise<{ ok: boolean }> {
  return request(`/admin/members/${id}/unban`, { method: "POST", token });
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
export async function deleteRole(token: string, id: string): Promise<{ ok: boolean }> {
  return request(`/admin/roles/${id}`, { method: "DELETE", token });
}

export function setMemberRole(token: string, id: string, role: string): Promise<{ ok: boolean; role: string }> {
  return request(`/admin/members/${id}/role`, { method: "POST", body: { role }, token });
}

export function renameChannel(token: string, id: string, name: string): Promise<{ channel: Channel }> {
  return request(`/channels/${id}`, { method: "PATCH", body: { name }, token });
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

export function setChannelKind(token: string, id: string, kind: string): Promise<{ channel: Channel }> {
  return request(`/channels/${id}`, { method: "PATCH", body: { kind }, token });
}

export function setChannelSlow(token: string, id: string, slowModeSeconds: number): Promise<{ channel: Channel }> {
  return request(`/channels/${id}`, { method: "PATCH", body: { slowModeSeconds }, token });
}

export function setChannelCategory(token: string, id: string, category: string | null): Promise<{ channel: Channel }> {
  return request(`/channels/${id}`, { method: "PATCH", body: { category }, token });
}

export function setChannelVisibility(token: string, id: string, visibility: string): Promise<{ channel: Channel }> {
  return request(`/channels/${id}`, { method: "PATCH", body: { visibility }, token });
}

export interface BlockedWord { id: string; word: string; }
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

export interface RosterMember { id: string; displayName: string; username: string | null; }
export async function listMembers(token: string): Promise<RosterMember[]> {
  return (await request<{ members: RosterMember[] }>("/members", { token })).members;
}
