function resolveApi(): string {
  if (import.meta.env.VITE_API_URL) return import.meta.env.VITE_API_URL;
  const { protocol, hostname } = window.location;
  const local = hostname === "localhost" || hostname === "127.0.0.1" || /^[0-9.]+$/.test(hostname);
  return local ? "http://localhost:3001" : `${protocol}//api.${hostname}`;
}

const API = resolveApi();

export interface AuthUser { id: string; email: string; username: string | null; displayName: string; emailVerified?: boolean; }
export interface AuthResult { token: string; user: AuthUser; }
export interface Channel { id: string; name: string; kind: string; }

async function request<T>(path: string, opts: { method?: string; body?: unknown; token?: string } = {}): Promise<T> {
  const headers: Record<string, string> = {};
  if (opts.body !== undefined) headers["Content-Type"] = "application/json";
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  const res = await fetch(`${API}${path}`, {
    method: opts.method ?? "GET",
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string }).error ?? "Request failed");
  return data as T;
}

export function register(email: string, username: string, displayName: string, password: string): Promise<AuthResult> {
  return request("/auth/register", { method: "POST", body: { email, username, displayName, password } });
}

export function login(email: string, password: string): Promise<AuthResult> {
  return request("/auth/login", { method: "POST", body: { email, password } });
}

export interface MeResult { user: AuthUser; usernameChangeableAt: string | null; }
export function getMe(token: string): Promise<MeResult> {
  return request("/me", { token });
}

export async function getChannels(token: string): Promise<Channel[]> {
  return (await request<{ channels: Channel[] }>("/channels", { token })).channels;
}

export async function createChannel(token: string, name: string): Promise<Channel> {
  return (await request<{ channel: Channel }>("/channels", { method: "POST", body: { name }, token })).channel;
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
