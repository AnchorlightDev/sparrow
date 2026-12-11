import { useEffect, useRef, useState } from "react";
import type { ClientMessage, ServerMessage, ChatMessage, PresenceEntry } from "@sparrow/shared";
import { register, login, getChannels } from "./api";

const GATEWAY_URL = import.meta.env.VITE_GATEWAY_URL ?? "ws://localhost:3002";

export function App() {
  const [mode, setMode] = useState<"login" | "register">("login");
  const [email, setEmail] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const [connected, setConnected] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [online, setOnline] = useState<PresenceEntry[]>([]);
  const [draft, setDraft] = useState("");
  const [theme, setTheme] = useState<"dark" | "light">("dark");

  const socketRef = useRef<WebSocket | null>(null);
  const channelRef = useRef<string>("");

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
  }, [theme]);

  function connect(token: string) {
    const socket = new WebSocket(GATEWAY_URL);
    socketRef.current = socket;

    socket.onopen = () => {
      const auth: ClientMessage = { type: "auth", token };
      socket.send(JSON.stringify(auth));
    };

    socket.onmessage = (event) => {
      const msg: ServerMessage = JSON.parse(event.data);
      if (msg.type === "auth.ok") setConnected(true);
      else if (msg.type === "auth.error") setError(msg.reason);
      else if (msg.type === "history") setMessages(msg.messages);
      else if (msg.type === "message.new") setMessages((prev) => [...prev, msg.message]);
      else if (msg.type === "presence.update") setOnline(msg.online);
    };

    socket.onclose = () => setConnected(false);
  }

  async function submitAuth() {
    setError("");
    if (!email.trim() || !password.trim() || (mode === "register" && !displayName.trim())) return;
    setBusy(true);
    try {
      const result = mode === "register"
        ? await register(email.trim(), displayName.trim(), password)
        : await login(email.trim(), password);
      const channels = await getChannels(result.token);
      const general = channels.find((c) => c.name === "general") ?? channels[0];
      if (!general) throw new Error("No channels available");
      channelRef.current = general.id;
      connect(result.token);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  }

  function sendMessage() {
    const socket = socketRef.current;
    if (!socket || !draft.trim() || !channelRef.current) return;
    const msg: ClientMessage = { type: "message.send", channelId: channelRef.current, content: draft.trim() };
    socket.send(JSON.stringify(msg));
    setDraft("");
  }

  if (!connected) {
    return (
      <div className="gate">
        <div className="gate-card">
          <h1 className="brand">Sparrow</h1>
          <p className="tagline">Every voice matters.</p>
          <input className="input" placeholder="Email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
          {mode === "register" && (
            <input className="input" placeholder="Display name" value={displayName} onChange={(e) => setDisplayName(e.target.value)} />
          )}
          <input className="input" placeholder="Password" type="password" value={password}
            onChange={(e) => setPassword(e.target.value)} onKeyDown={(e) => e.key === "Enter" && submitAuth()} />
          <button className="button" onClick={submitAuth} disabled={busy}>
            {busy ? "..." : mode === "register" ? "Create account" : "Log in"}
          </button>
          {error && <p className="error small">{error}</p>}
          <button className="link" onClick={() => { setMode(mode === "register" ? "login" : "register"); setError(""); }}>
            {mode === "register" ? "Already have an account? Log in" : "New here? Create an account"}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="sidebar-head">
          <span className="brand small">Sparrow</span>
          <button className="ghost" onClick={() => setTheme(theme === "dark" ? "light" : "dark")}>
            {theme === "dark" ? "Light" : "Dark"}
          </button>
        </div>
        <div className="section-label">Members ({online.length})</div>
        <ul className="members">
          {online.map((p) => (
            <li key={p.userId}><span className="dot" />{p.displayName}</li>
          ))}
        </ul>
      </aside>
      <main className="main">
        <header className="channel-head"># general</header>
        <div className="messages">
          {messages.map((m, i) => {
            const grouped = i > 0 && messages[i - 1]?.authorId === m.authorId;
            return (
              <div className={grouped ? "message grouped" : "message"} key={m.id}>
                {!grouped && <span className="author">{m.authorName}</span>}
                <span className="content">{m.content}</span>
              </div>
            );
          })}
        </div>
        <div className="composer">
          <input className="input" placeholder="Message #general" value={draft}
            onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => e.key === "Enter" && sendMessage()} />
          <button className="button" onClick={sendMessage}>Send</button>
        </div>
      </main>
    </div>
  );
}
