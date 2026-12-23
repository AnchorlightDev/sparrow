// Emojis and stickers that members upload to a nest. In text and reactions a custom emoji is its
// name between colons, so a removed one simply reads as :name: again.
export type EmojiKind = "emoji" | "sticker";
export interface NestEmoji { id: string; kind: EmojiKind; name: string; url: string; addedBy: string | null; mine: boolean; }

export const FREE_EMOJIS = 5;     // of each kind for one person, over all their nests
export const PREMIUM_EMOJIS = 50; // with Songbird
export const NEST_EMOJIS = 500;   // of each kind in one nest, from everyone together
export const EMOJI_MAX_BYTES: Record<EmojiKind, number> = { emoji: 512 * 1024, sticker: 1024 * 1024 };

// Needs a letter, so that times such as 10:30:45 are never an emoji.
const NAME = /^(?=.*[a-z])[a-z0-9_]{2,32}$/;
export const isEmojiName = (name: string): boolean => NAME.test(name);

// "My cat.png" -> "my_cat"
export function emojiNameFrom(filename: string): string {
  return filename.replace(/\.[^.]*$/, "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 32);
}

// ":party:" -> "party", or null for anything else.
export function customEmojiName(text: string): string | null {
  const name = /^:([a-z0-9_]+):$/.exec(text)?.[1];
  return name && isEmojiName(name) ? name : null;
}

// One ordinary emoji and nothing else: a picture (with a skin tone, or several
// joined into one), a flag, or a keycap such as 1 in a box.
const PICTURE = String.raw`\p{Extended_Pictographic}(?:\p{Emoji_Modifier}|\uFE0F)*[\u{E0020}-\u{E007F}]*`;
const EMOJI = new RegExp(String.raw`^(?:${PICTURE}(?:\u200D${PICTURE})*|[\u{1F1E6}-\u{1F1FF}]{2}|[0-9#*]\uFE0F?\u20E3)$`, "u");
export const isEmoji = (text: string): boolean => text.length <= 64 && EMOJI.test(text);

// How a sticker reads where only words fit, such as a reply or a report.
export const stickerLabel = (name: string | null | undefined): string => (name ? `Sticker: ${name}` : "");
