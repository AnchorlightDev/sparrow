// Making channels, and making and organising the categories they sit under.
import { useEffect, useState } from "react";
import { cleanChannelName, MAX_CATEGORIES, MAX_CATEGORY_NAME, MAX_CHANNEL_NAME } from "@sparrow/shared";
import { createCategory, createChannel, deleteCategory, getRoles, updateCategory, type Channel, type Role } from "./api";
import { Modal, RolePicker } from "./Panels";
import { errorText } from "./text";
import { IconMegaphone } from "./ui";

const taken = (names: string[], name: string) => [...names, "System"].some((n) => n.toLowerCase() === name.trim().toLowerCase());
const onTouch = () => window.matchMedia("(pointer: coarse)").matches; // opening the keyboard would cover half the window

const NEW = "\n"; // never a real name, those are trimmed
export function CategoryPicker({ categories, value, onChange }: { categories: string[]; value: string; onChange: (name: string) => void }) {
  const [making, setMaking] = useState(false);
  return (
    <div className="field">
      <label htmlFor="sp-category">Category</label>
      <select id="sp-category" className="input" value={making ? NEW : value} onChange={(e) => { const make = e.target.value === NEW; setMaking(make); onChange(make ? "" : e.target.value); }}>
        <option value="">No category</option>
        {categories.map((c) => <option key={c} value={c}>{c}</option>)}
        {!making && value && !categories.includes(value) && <option value={value}>{value}</option>}
        {categories.length < MAX_CATEGORIES && <option value={NEW}>New category...</option>}
      </select>
      {making && <input className="input" autoFocus aria-label="New category name" placeholder="Name the new category" maxLength={MAX_CATEGORY_NAME} value={value} onChange={(e) => onChange(e.target.value)} />}
    </div>
  );
}

const KINDS = [
  { kind: "text", icon: <span className="kind-hash">#</span>, label: "Text", about: "Everyone who can see it can post" },
  { kind: "announcement", icon: <IconMegaphone />, label: "Announcement", about: "Staff post, everyone reads" }
];

export function CreateChannel({ token, channels, categories, category: start, canStaff, onDone, onClose }: {
  token: string; channels: Channel[]; categories: string[]; category: string; canStaff: boolean; onDone: (channel: Channel) => void; onClose: () => void;
}) {
  const [kind, setKind] = useState("text");
  const [name, setName] = useState("");
  const [category, setCategory] = useState(start);
  const [sees, setSees] = useState("public");
  const [viewRoles, setViewRoles] = useState<string[]>([]);
  const [roles, setRoles] = useState<Role[] | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (sees === "roles" && !roles) getRoles(token).then(setRoles, (e) => setErr(errorText(e, "Could not load roles"))); }, [sees]); // eslint-disable-line react-hooks/exhaustive-deps

  const clean = cleanChannelName(name);
  const clash = !!clean && channels.some((c) => c.kind !== "thread" && c.name === clean);
  const ready = !!clean && !clash && !busy && (sees !== "roles" || viewRoles.length > 0);
  const hint = clash ? `There is already a #${clean} channel.` : name.trim() && !clean ? "Use letters a to z or numbers." : clean && clean !== name ? `It will be called #${clean}` : "";
  const go = async () => {
    if (!ready) return;
    setBusy(true); setErr("");
    try { onDone(await createChannel(token, clean, { kind, category: category.trim() || null, visibility: sees, ...(sees === "roles" ? { viewRoles } : {}) })); }
    catch (e) { setErr(errorText(e, "Could not create the channel")); setBusy(false); }
  };

  return (
    <Modal title="Create channel" onClose={onClose}>
      <fieldset className="kind-cards"><legend className="sr-only">Type</legend>
        {KINDS.map((k) => (
          <label key={k.kind} className={kind === k.kind ? "kind-card on" : "kind-card"}>
            <input type="radio" name="channel-kind" checked={kind === k.kind} onChange={() => setKind(k.kind)} />
            <span className="kind-icon" aria-hidden="true">{k.icon}</span>
            <span><strong>{k.label}</strong><span className="muted small">{k.about}</span></span>
          </label>
        ))}
      </fieldset>
      <div className="field">
        <label htmlFor="sp-channel-name">Name</label>
        <input id="sp-channel-name" className="input" autoFocus={!onTouch()} placeholder="e.g. prayer-requests" maxLength={MAX_CHANNEL_NAME} autoCapitalize="none" autoComplete="off" value={name}
          aria-describedby="sp-channel-hint" onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") void go(); }} />
        <span id="sp-channel-hint" className={clash || (name.trim() && !clean) ? "error small" : "muted small"} aria-live="polite">{hint}</span>
      </div>
      <CategoryPicker categories={categories} value={category} onChange={setCategory} />
      <label className="field"><span>Who can see it</span>
        <select className="input" value={sees} onChange={(e) => setSees(e.target.value)}><option value="public">Everyone in the nest</option>{canStaff && <option value="staff">Staff only</option>}<option value="roles">Only some roles</option></select></label>
      {sees === "roles" && <RolePicker label="Roles that can see it" roles={roles} value={viewRoles} onChange={setViewRoles} />}
      {sees === "roles" && !viewRoles.length && <p className="muted small">Choose at least one role to continue.</p>}
      {err && <p className="error small">{err}</p>}
      <button className="button block" disabled={!ready} onClick={go}>{busy ? "Creating..." : "Create channel"}</button>
      <button className="link center" onClick={onClose}>Cancel</button>
    </Modal>
  );
}

// Makes a category, or changes the one named in `category`.
export function CategoryDialog({ token, category, categories, onDone, onClose }: {
  token: string; category?: string; categories: string[]; onDone: (text: string) => void; onClose: () => void;
}) {
  const [name, setName] = useState(category ?? "");
  const [confirm, setConfirm] = useState(false);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const wanted = name.trim();
  const clash = !!wanted && taken(categories.filter((c) => c !== category), wanted);
  const ready = !!wanted && wanted !== category && !clash && !busy;
  const run = async (work: () => Promise<unknown>, done?: string) => {
    setBusy(true); setErr("");
    try { await work(); if (done) { onDone(done); onClose(); } } catch (e) { setErr(errorText(e, "Could not save the category")); }
    setBusy(false);
  };
  const save = () => { if (ready) void (category ? run(() => updateCategory(token, category, { to: wanted }), "Category renamed.") : run(() => createCategory(token, wanted), "Category created.")); };
  const index = category ? categories.indexOf(category) : -1;
  const move = (by: number) => run(() => updateCategory(token, category!, { before: categories[by < 0 ? index - 1 : index + 2] ?? null }));

  return (
    <Modal title={category ? "Edit category" : "Create category"} onClose={onClose}>
      {!category && <p className="muted small">Categories group channels under a heading.</p>}
      <div className="field">
        <label htmlFor="sp-category-name">Name</label>
        <input id="sp-category-name" className="input" autoFocus={!category || !onTouch()} placeholder="e.g. Community" maxLength={MAX_CATEGORY_NAME} value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") save(); }} />
        {clash && <span className="error small">There is already a category with that name.</span>}
      </div>
      {category && categories.length > 1 && <div className="order-row"><span className="muted small">Position in the list</span><button className="ghost" disabled={busy || index <= 0} onClick={() => move(-1)}>Move up</button><button className="ghost" disabled={busy || index < 0 || index >= categories.length - 1} onClick={() => move(1)}>Move down</button></div>}
      {err && <p className="error small">{err}</p>}
      <button className="button block" disabled={!ready} onClick={save}>{category ? "Save name" : "Create category"}</button>
      {category && (confirm
        ? <div className="confirm-row"><span className="small">Delete the {category} category? Its channels and messages are kept, outside any category.</span>
            <button className="button sm danger" disabled={busy} onClick={() => run(() => deleteCategory(token, category), "Category deleted.")}>Delete</button><button className="ghost" onClick={() => setConfirm(false)}>Keep</button></div>
        : <button className="link danger center" onClick={() => setConfirm(true)}>Delete category</button>)}
      <button className="link center" onClick={onClose}>{category ? "Close" : "Cancel"}</button>
    </Modal>
  );
}
