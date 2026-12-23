// Showing the emojis and stickers people have added to the open nest.
import { createContext, useContext } from "react";
import type { MessageSticker, NestEmoji } from "@sparrow/shared";
import { fileHref } from "./api";

// Null until the nest's list has loaded.
export const NestEmojis = createContext<{ items: NestEmoji[] | null; onManage?: () => void }>({ items: null });

// A picture if the nest has that emoji, otherwise just the words.
export function CustomEmoji({ name }: { name: string }) {
  const found = useContext(NestEmojis).items?.find((e) => e.kind === "emoji" && e.name === name);
  return found ? <img className="custom-emoji" src={fileHref(found.url)} alt={`:${name}:`} title={`:${name}:`} /> : <>:{name}:</>;
}

export function StickerView({ sticker }: { sticker: MessageSticker }) {
  const { items } = useContext(NestEmojis);
  const gone = !sticker.url || (items && !items.some((e) => e.id === sticker.id));
  return gone ? <p className="muted small">Sticker removed: {sticker.name}</p> : <img className="sticker" src={fileHref(sticker.url!)} alt={`Sticker: ${sticker.name}`} title={sticker.name} />;
}
