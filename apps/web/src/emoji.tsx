import { useContext, useState } from "react";
import type { NestEmoji } from "@sparrow/shared";
import { fileHref } from "./api";
import { NestEmojis } from "./customEmoji";

const TABLE = `👍 thumbsup yes|👎 thumbsdown no|❤️ heart love|😂 joy laugh|🎉 tada party|🙏 pray thanks|😮 wow surprised|😢 cry sad|👀 eyes look|🔥 fire|💯 hundred|✅ check done|❌ cross no|⭐ star|✨ sparkles|😀 grinning|😄 smile|😁 grin|😅 sweat_smile|🤣 rofl|😊 blush|😇 innocent angel|🙂 slight_smile|🙃 upside_down|😉 wink|😍 heart_eyes|🥰 smiling_hearts|😘 kiss|😋 yum|😛 tongue|🤪 zany|🤔 thinking|🤨 raised_eyebrow|😐 neutral|😏 smirk|🙄 eye_roll|😬 grimace|😴 sleeping|🤒 sick|🤯 mind_blown|🥳 partying|😎 cool sunglasses|🤓 nerd|😕 confused|😳 flushed|🥺 pleading|😨 fearful|😭 sob|😱 scream|😤 triumph|😡 angry rage|💀 skull|👻 ghost|🤖 robot|👋 wave hello|👌 ok|✌️ peace|🤞 fingers_crossed|🤝 handshake|👏 clap|🙌 raised_hands|💪 muscle strong|✍️ writing|🧡 orange_heart|💛 yellow_heart|💚 green_heart|💙 blue_heart|💜 purple_heart|🖤 black_heart|💔 broken_heart|💬 speech|💤 zzz|🐦 bird sparrow|🕊️ dove|🐶 dog|🐱 cat|🦊 fox|🐻 bear|🐼 panda|🐸 frog|🐝 bee|🦋 butterfly|🌱 seedling|🌳 tree|🌸 blossom|🌞 sun|🌙 moon|🌈 rainbow|☁️ cloud|❄️ snowflake|⚡ zap lightning|🌊 wave_water|🍎 apple|🍕 pizza|🍔 burger|🍞 bread|🍪 cookie|🎂 cake birthday|☕ coffee|🍵 tea|⚽ soccer|🏀 basketball|🏆 trophy|🎮 game|🎲 dice|🎵 music|🎸 guitar|🎨 art|🎬 film|📷 camera|💻 laptop|📱 phone|💡 idea bulb|🔧 wrench|🔨 hammer|⛏️ pickaxe|🧱 brick|🔒 lock|🔑 key|📌 pin|📎 paperclip|📅 calendar|📖 book|✏️ pencil|📣 megaphone|🔔 bell|⏰ alarm|⏳ hourglass|🚀 rocket|🚗 car|✈️ plane|🏠 home|⛪ church|✝️ cross_faith|🎁 gift|🎄 christmas_tree|🎈 balloon|❓ question|❗ exclamation|⚠️ warning|➕ plus`;

export const EMOJI = TABLE.split("|").map((row) => { const [char, ...names] = row.split(" "); return { char: char!, names }; });

export function findEmoji(q: string, limit: number) {
  const s = q.toLowerCase();
  return EMOJI.filter((e) => e.names.some((n) => n.includes(s))).sort((a, b) => Number(b.names.some((n) => n.startsWith(s))) - Number(a.names.some((n) => n.startsWith(s)))).slice(0, limit);
}

export function EmojiPicker({ onPick, onSticker, onClose, className = "" }: { onPick: (emoji: string) => void; onSticker?: (s: NestEmoji) => void; onClose: () => void; className?: string }) {
  const [q, setQ] = useState("");
  const [stickers, setStickers] = useState(false);
  const { items, onManage } = useContext(NestEmojis);
  const find = q.trim().toLowerCase();
  const added = (items ?? []).filter((e) => e.kind === (stickers ? "sticker" : "emoji") && e.name.includes(find));
  const list = q.trim() ? findEmoji(q.trim(), 60) : EMOJI;
  return (
    <>
      <div className="pop-backdrop" onClick={onClose} />
      <div className={`emoji-pop ${className}`} role="dialog" aria-label="Choose an emoji">
        {onSticker && <div className="emoji-tabs" role="tablist"><button role="tab" aria-selected={!stickers} onClick={() => setStickers(false)}>Emojis</button><button role="tab" aria-selected={stickers} onClick={() => setStickers(true)}>Stickers</button></div>}
        <input className="input" autoFocus={window.matchMedia("(pointer: fine)").matches} placeholder={stickers ? "Find a sticker" : "Find an emoji"} aria-label={stickers ? "Find a sticker" : "Find an emoji"} value={q} onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Escape") onClose(); if (e.key !== "Enter") return; if (stickers) { if (added[0]) onSticker?.(added[0]); } else if (find && added[0]) onPick(`:${added[0].name}:`); else if (list[0]) onPick(list[0].char); }} />
        {stickers ? (
          <div className="sticker-grid">
            {added.map((s) => <button key={s.id} title={s.name} aria-label={s.name} onClick={() => onSticker?.(s)}><img src={fileHref(s.url)} alt="" /></button>)}
            {!added.length && <p className="muted small">{find ? "No sticker by that name." : "Nobody has added a sticker to this nest yet."}</p>}
          </div>
        ) : <div className="emoji-grid">
          {added.map((e) => <button key={e.id} title={`:${e.name}:`} aria-label={e.name} onClick={() => onPick(`:${e.name}:`)}><img src={fileHref(e.url)} alt="" /></button>)}
          {list.map((e) => <button key={e.char} title={e.names[0]} aria-label={e.names[0]} onClick={() => onPick(e.char)}>{e.char}</button>)}
          {!list.length && !added.length && <p className="muted small">No emoji by that name.</p>}
        </div>}
        {onManage && <button className="link small" onClick={() => { onClose(); onManage(); }}>Add your own</button>}
      </div>
    </>
  );
}
