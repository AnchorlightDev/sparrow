// Making a poll, and voting in one.
import { useEffect, useState } from "react";
import { MAX_POLL_OPTIONS, MAX_POLL_OPTION_LENGTH, MAX_POLL_QUESTION, POLL_LENGTHS, cleanPoll, pollClosed, pollVoters, type Poll } from "@sparrow/shared";
import { Modal } from "./Panels";
import { errorText } from "./text";
import { whenOf } from "./ui";

export interface PollForm { question: string; options: string[]; multiple: boolean; hours: number; }
export const newPoll = (): PollForm => ({ question: "", options: ["", ""], multiple: false, hours: 24 });

export function PollDialog({ start, onSend, onClose }: { start: PollForm; onSend: (p: PollForm) => boolean; onClose: () => void }) {
  const [p, setP] = useState(start);
  const [err, setErr] = useState("");
  const set = (more: Partial<PollForm>) => { setP((was) => ({ ...was, ...more })); setErr(""); };
  function send() {
    const clean = cleanPoll(p);
    if (!p.question.trim()) return setErr("Write a question first.");
    if (typeof clean === "string") return setErr(errorText(null, clean));
    if (onSend({ ...clean, question: p.question.trim() })) onClose(); else setErr("You are offline. Try again in a moment.");
  }
  return (
    <Modal title="Start a poll" onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); send(); }}>
        <label className="field"><span>Question</span><input className="input" autoFocus maxLength={MAX_POLL_QUESTION} value={p.question} onChange={(e) => set({ question: e.target.value })} /></label>
        <fieldset className="poll-answers"><legend>Answers</legend>
          {p.options.map((o, i) => (
            <div className="field" key={i}><label htmlFor={`sp-answer-${i}`}>Answer {i + 1}</label><div className="inline">
              <input className="input" maxLength={MAX_POLL_OPTION_LENGTH} id={`sp-answer-${i}`} value={o} onChange={(e) => set({ options: p.options.map((x, j) => (j === i ? e.target.value : x)) })} />
              {p.options.length > 2 && <button type="button" className="ghost" aria-label={`Remove answer ${i + 1}`} onClick={() => set({ options: p.options.filter((_, j) => j !== i) })}>Remove</button>}
            </div></div>
          ))}
          {p.options.length < MAX_POLL_OPTIONS && <button type="button" className="link small" onClick={() => set({ options: [...p.options, ""] })}>Add an answer</button>}
        </fieldset>
        <label className="field"><span>Runs for</span><select className="input" value={p.hours} onChange={(e) => set({ hours: Number(e.target.value) })}>{POLL_LENGTHS.map(([h, label]) => <option key={h} value={h}>{label}</option>)}</select></label>
        <label className="check-row"><input type="checkbox" checked={p.multiple} onChange={(e) => set({ multiple: e.target.checked })} /> Let people choose more than one</label>
        <p className="muted small">Everyone in the channel can see who voted for what. A poll cannot be edited once it is sent.</p>
        {err && <p className="error small">{err}</p>}
        <button className="button block">Send poll</button>
      </form>
      <button className="link center" onClick={onClose}>Cancel</button>
    </Modal>
  );
}

export function PollCard({ poll, question, myId, nameOf, canEnd, onVote, onEnd }: {
  poll: Poll; question: string; myId: string; nameOf: (id: string) => string; canEnd: boolean; onVote: (options: number[]) => void; onEnd: () => void;
}) {
  const [, tick] = useState(0);
  const [names, setNames] = useState(false);
  const closed = pollClosed(poll), voters = pollVoters(poll);
  // Redraw at the moment it closes.
  useEffect(() => {
    const left = Date.parse(poll.closesAt) - Date.now();
    if (left <= 0) return;
    const t = setTimeout(() => tick((n) => n + 1), Math.min(left + 200, 2 ** 31 - 1));
    return () => clearTimeout(t);
  }, [poll.closesAt]);
  const mine = poll.options.flatMap((o, i) => (o.userIds.includes(myId) ? [i] : []));
  const most = Math.max(...poll.options.map((o) => o.userIds.length));
  const pick = (i: number) => onVote(mine.includes(i) ? mine.filter((x) => x !== i) : poll.multiple ? [...mine, i] : [i]);
  return (
    <div className="poll" role="group" aria-label={`Poll: ${question}`}>
      {poll.options.map((o, i) => {
        const n = o.userIds.length, share = voters ? Math.round((n / voters) * 100) : 0;
        return (
          <div key={i}>
            <button className={`poll-option${mine.includes(i) ? " mine" : ""}${closed && n && n === most ? " top" : ""}`} aria-pressed={mine.includes(i)} disabled={closed} onClick={() => pick(i)}>
              <span className="poll-bar" style={{ width: `${share}%` }} aria-hidden="true" />
              <span className="poll-text">{o.text}</span><span className="poll-n">{n} ({share}%)</span>
            </button>
            {names && n > 0 && <p className="muted small poll-names">{o.userIds.map(nameOf).join(", ")}</p>}
          </div>
        );
      })}
      <p className="muted small poll-foot">
        <span>{voters === 1 ? "1 person" : `${voters} people`} voted. {closed ? "This poll has ended." : `${poll.multiple ? "Choose as many as you like. " : ""}Ends ${whenOf(poll.closesAt)}.`}</span>
        {voters > 0 && <button className="link small" onClick={() => setNames((v) => !v)}>{names ? "Hide names" : "Who voted"}</button>}
        {!closed && canEnd && <button className="link small" onClick={onEnd}>End now</button>}
      </p>
    </div>
  );
}
