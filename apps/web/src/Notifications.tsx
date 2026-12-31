// What to be notified about in a nest, and in each of its channels.
import { useState } from "react";
import type { NotifyLevel } from "@sparrow/shared";
import { setChannelNotify, setNestNotify, type Channel, type Nest } from "./api";
import { Modal } from "./Panels";
import { errorText } from "./text";

const LEVELS: { level: NotifyLevel; label: string; about: string }[] = [
  { level: "all", label: "All messages", about: "Everything people post, and when someone joins" },
  { level: "mentions", label: "Only mentions", about: "When someone mentions you or replies to you" },
  { level: "none", label: "Nothing", about: "Unread markers still show in the app" }
];

export function NotificationsDialog({ token, nest, channels, device, busy, onTurnOn, onNest, onChannel, onClose }: {
  token: string; nest: Nest; channels: Channel[]; device: "on" | "off" | "home-screen" | null; // null = this browser cannot
  busy: boolean; onTurnOn: () => void;
  onNest: (level: NotifyLevel) => void; onChannel: (id: string, level: NotifyLevel | null) => void; onClose: () => void;
}) {
  const [err, setErr] = useState("");
  // Shows the choice at once, and puts it back if it could not be saved.
  const save = async (work: Promise<unknown>, undo: () => void) => {
    setErr("");
    try { await work; } catch (e) { undo(); setErr(errorText(e, "Could not save that")); }
  };
  const pickNest = (level: NotifyLevel) => { const was = nest.notify; onNest(level); void save(setNestNotify(token, nest.id, level), () => onNest(was)); };
  const pickChannel = (c: Channel, level: NotifyLevel | null) => { const was = c.notify ?? null; onChannel(c.id, level); void save(setChannelNotify(token, c.id, level), () => onChannel(c.id, was)); };

  return (
    <Modal title={`Notifications in ${nest.name}`} onClose={onClose}>
      {device === "off" && <div className="notify-row"><span className="small">Notifications are off on this device</span><button className="button sm" disabled={busy} onClick={onTurnOn}>{busy ? "Turning on..." : "Turn on"}</button></div>}
      {device !== "on" && device !== "off" && <p className="notice small">{device === "home-screen" ? "To get notifications on this device, add Sparrow to your Home Screen, then turn them on in your profile."
        : "This browser cannot show notifications. Your choices still apply to your other devices."}</p>}
      <fieldset className="kind-cards stacked"><legend className="sr-only">Notify me about</legend>
        {LEVELS.map((l) => (
          <label key={l.level} className={nest.notify === l.level ? "kind-card on" : "kind-card"}>
            <input type="radio" name="nest-notify" checked={nest.notify === l.level} onChange={() => pickNest(l.level)} />
            <span><strong>{l.label}</strong><span className="muted small">{l.about}</span></span>
          </label>
        ))}
      </fieldset>
      <h4 className="notify-head">Channels</h4>
      <div className="notify-list">
        {channels.filter((c) => c.kind !== "thread").map((c) => (
          <label key={c.id} className="notify-channel"><span># {c.name}</span>
            <select className="input" value={c.notify ?? ""} onChange={(e) => pickChannel(c, (e.target.value || null) as NotifyLevel | null)}>
              <option value="">Same as the nest</option>
              {LEVELS.map((l) => <option key={l.level} value={l.level}>{l.label}</option>)}
            </select>
          </label>
        ))}
      </div>
      <p className="muted small">Threads follow their channel. Reminders for events you are going to always arrive.</p>
      {err && <p className="error small" role="alert">{err}</p>}
      <button className="button block" onClick={onClose}>Done</button>
    </Modal>
  );
}
