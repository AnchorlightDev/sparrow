import { useState } from "react";

const TABLE = `👍 thumbsup yes|👎 thumbsdown no|❤️ heart love|😂 joy laugh|🎉 tada party|🙏 pray thanks|😮 wow surprised|😢 cry sad|👀 eyes look|🔥 fire|💯 hundred|✅ check done|❌ cross no|⭐ star|✨ sparkles|😀 grinning|😄 smile|😁 grin|😅 sweat_smile|🤣 rofl|😊 blush|😇 innocent angel|🙂 slight_smile|🙃 upside_down|😉 wink|😍 heart_eyes|🥰 smiling_hearts|😘 kiss|😋 yum|😛 tongue|🤪 zany|🤔 thinking|🤨 raised_eyebrow|😐 neutral|😏 smirk|🙄 eye_roll|😬 grimace|😴 sleeping|🤒 sick|🤯 mind_blown|🥳 partying|😎 cool sunglasses|🤓 nerd|😕 confused|😳 flushed|🥺 pleading|😨 fearful|😭 sob|😱 scream|😤 triumph|😡 angry rage|💀 skull|👻 ghost|🤖 robot|👋 wave hello|👌 ok|✌️ peace|🤞 fingers_crossed|🤝 handshake|👏 clap|🙌 raised_hands|💪 muscle strong|✍️ writing|🧡 orange_heart|💛 yellow_heart|💚 green_heart|💙 blue_heart|💜 purple_heart|🖤 black_heart|💔 broken_heart|💬 speech|💤 zzz|🐦 bird sparrow|🕊️ dove|🐶 dog|🐱 cat|🦊 fox|🐻 bear|🐼 panda|🐸 frog|🐝 bee|🦋 butterfly|🌱 seedling|🌳 tree|🌸 blossom|🌞 sun|🌙 moon|🌈 rainbow|☁️ cloud|❄️ snowflake|⚡ zap lightning|🌊 wave_water|🍎 apple|🍕 pizza|🍔 burger|🍞 bread|🍪 cookie|🎂 cake birthday|☕ coffee|🍵 tea|⚽ soccer|🏀 basketball|🏆 trophy|🎮 game|🎲 dice|🎵 music|🎸 guitar|🎨 art|🎬 film|📷 camera|💻 laptop|📱 phone|💡 idea bulb|🔧 wrench|🔨 hammer|⛏️ pickaxe|🧱 brick|🔒 lock|🔑 key|📌 pin|📎 paperclip|📅 calendar|📖 book|✏️ pencil|📣 megaphone|🔔 bell|⏰ alarm|⏳ hourglass|🚀 rocket|🚗 car|✈️ plane|🏠 home|⛪ church|✝️ cross_faith|🎁 gift|🎄 christmas_tree|🎈 balloon|❓ question|❗ exclamation|⚠️ warning|➕ plus`;

export const EMOJI = TABLE.split("|").map((row) => { const [char, ...names] = row.split(" "); return { char: char!, names }; });

export function findEmoji(q: string, limit: number) {
  const s = q.toLowerCase();
  return EMOJI.filter((e) => e.names.some((n) => n.includes(s))).sort((a, b) => Number(b.names.some((n) => n.startsWith(s))) - Number(a.names.some((n) => n.startsWith(s)))).slice(0, limit);
}

export function EmojiPicker({ onPick, onClose, className = "" }: { onPick: (emoji: string) => void; onClose: () => void; className?: string }) {
  const [q, setQ] = useState("");
  const list = q.trim() ? findEmoji(q.trim(), 60) : EMOJI;
  return (
    <>
      <div className="pop-backdrop" onClick={onClose} />
      <div className={`emoji-pop ${className}`} role="dialog" aria-label="Choose an emoji">
        <input className="input" autoFocus placeholder="Find an emoji" value={q} onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Escape") onClose(); if (e.key === "Enter" && list[0]) onPick(list[0].char); }} />
        <div className="emoji-grid">
          {list.map((e) => <button key={e.char} title={e.names[0]} aria-label={e.names[0]} onClick={() => onPick(e.char)}>{e.char}</button>)}
          {!list.length && <p className="muted small">No emoji by that name.</p>}
        </div>
      </div>
    </>
  );
}
