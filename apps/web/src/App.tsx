import { useEffect, useRef, useState } from "react";
import type { ClientMessage, ServerMessage, ChatMessage, PresenceEntry } from "@sparrow/shared";

const GATEWAY_URL = import.meta.env.VITE_GATEWAY_URL ?? "ws://localhost:3002";
const CHANNEL_ID = "general";

export function App() {
  const [name, setName] = useState("");
  const [connected, setConnected] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [online, setOnline] = useState<PresenceEntry[]>([]);
  const [draft, setDraft] = useState("");
  const [theme, setTheme] = useState<"dark" | "light">("dark");
  const socketRef = useRef<WebSocket | null>(null);

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
  }, [theme]);

  function connect() {
    if (!name.trim()) return;
    const socket = new WebSocket(GATEWAY_URL);
    socketRef.current = socket;

    socket.onopen = () => {
      const auth: ClientMessage = { type: "auth", token: `${name}:${name}` };
      socket.send(JSON.stringify(auth));
    };

    socket.onmessage = (event) => {
      const msg: ServerMessage = JSON.parse(event.data);
      if (msg.type === "auth.ok") setConnected(true);
      else if (msg.type === "history") setMessages(msg.messages);
      else if (msg.type === "message.new") setMessages((prev) => [...prev, msg.message]);
      else if (msg.type === "presence.update") setOnline(msg.online);
    };

    socket.onclose = () => setConnected(false);
  }

  function sendMessage() {
    const socket = socketRef.current;
    if (!socket || !draft.trim()) return;
    const msg: ClientMessage = { type: "message.send", channelId: CHANNEL_ID, content: draft.trim() };
    socket.send(JSON.stringify(msg));
    setDraft("");
  }

  if (!connected) {
    return (
      <div className="gate">
        <div className="gate-card">
          <h1 className="brand">Sparrow</h1>
          <p className="tagline">Every voice matters.</p>
          <input
            className="input"
            placeholder="Pick a display name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && connect()}
          />
          <button className="button" onClick={connect}>Join #general</button>
          <p className="muted small">Local scaffold. Messages broadcast through the gateway, nothing is stored yet.</p>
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
          <input
            className="input"
            placeholder="Message #general"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && sendMessage()}
          />
          <button className="button" onClick={sendMessage}>Send</button>
        </div>
      </main>
    </div>
  );
}
