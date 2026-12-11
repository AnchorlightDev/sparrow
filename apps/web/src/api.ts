const API = import.meta.env.VITE_API_URL ?? "http://localhost:3001";

export interface AuthUser { id: string; email: string; displayName: string; }
export interface AuthResult { token: string; user: AuthUser; }
export interface Channel { id: string; name: string; kind: string; }

async function post(path: string, body: unknown): Promise<AuthResult> {
  const res = await fetch(`${API}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string }).error ?? "Request failed");
  return data as AuthResult;
}

export function register(email: string, displayName: string, password: string): Promise<AuthResult> {
  return post("/auth/register", { email, displayName, password });
}

export function login(email: string, password: string): Promise<AuthResult> {
  return post("/auth/login", { email, password });
}

export async function getChannels(token: string): Promise<Channel[]> {
  const res = await fetch(`${API}/channels`, { headers: { Authorization: `Bearer ${token}` } });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string }).error ?? "Failed to load channels");
  return (data as { channels: Channel[] }).channels;
}

export async function createChannel(token: string, name: string): Promise<Channel> {
  const res = await fetch(`${API}/channels`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ name })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string }).error ?? "Failed to create channel");
  return (data as { channel: Channel }).channel;
}
