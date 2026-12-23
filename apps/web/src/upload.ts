import { EMOJI_MAX_BYTES, MAX_UPLOAD_BYTES, type Attachment, type EmojiKind } from "@sparrow/shared";
import { uploadFile } from "./api";

// Photos carry their rotation in the same metadata as their location, and the
// server removes both. Redrawing JPEGs first bakes the rotation in.
export async function prepareAndUpload(token: string, file: File): Promise<Attachment> {
  let blob: Blob = file;
  let dims: { width: number; height: number } | undefined;
  if (file.type.startsWith("image/")) {
    try {
      const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
      dims = { width: bmp.width, height: bmp.height };
      if (file.type === "image/jpeg") {
        const canvas = document.createElement("canvas");
        canvas.width = bmp.width; canvas.height = bmp.height;
        canvas.getContext("2d")!.drawImage(bmp, 0, 0);
        blob = (await new Promise<Blob | null>((ok) => canvas.toBlob(ok, "image/jpeg", 0.92))) ?? file;
      }
      bmp.close();
    } catch { /* not decodable here: send it as it is */ }
  }
  if (!blob.size) throw new Error("that file is empty");
  if (blob.size > MAX_UPLOAD_BYTES) throw new Error("files can be up to 25 MB");
  return uploadFile(token, blob, file.name || "file", dims);
}

// Emojis and stickers: made small with nothing cut off. Moving pictures are left
// alone, because redrawing one would keep only its first frame.
export async function shrinkEmoji(file: File, kind: EmojiKind): Promise<File> {
  const max = kind === "emoji" ? 128 : 320;
  const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
  const head = file.type === "image/webp" ? await file.slice(0, 64).text() : "";
  if (file.type === "image/gif" || head.includes("ANIM")) {
    bmp.close();
    if (file.size > EMOJI_MAX_BYTES[kind]) throw new Error(`moving ${kind}s can be up to ${EMOJI_MAX_BYTES[kind] / 1024} KB`);
    return file;
  }
  const scale = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bmp.width * scale)); canvas.height = Math.max(1, Math.round(bmp.height * scale));
  canvas.getContext("2d")!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  bmp.close();
  const blob = await new Promise<Blob | null>((ok) => canvas.toBlob(ok, "image/png"));
  if (!blob) throw new Error("could not read that image");
  return new File([blob], `${kind}.png`, { type: "image/png" });
}

// Profile pictures and banners: cut from the middle and made small, whatever was chosen.
const SHAPES = { avatar: [256, 256, "image/png"], banner: [900, 300, "image/jpeg"] } as const;
export async function cropPicture(file: File, kind: keyof typeof SHAPES): Promise<File> {
  const [w, h, type] = SHAPES[kind];
  const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
  const scale = Math.min(bmp.width / w, bmp.height / h);
  const cw = w * scale, ch = h * scale;
  const canvas = document.createElement("canvas");
  canvas.width = w; canvas.height = h;
  canvas.getContext("2d")!.drawImage(bmp, (bmp.width - cw) / 2, (bmp.height - ch) / 2, cw, ch, 0, 0, w, h);
  bmp.close();
  const blob = await new Promise<Blob | null>((ok) => canvas.toBlob(ok, type, 0.88));
  if (!blob) throw new Error("could not read that image");
  return new File([blob], `${kind}.${type === "image/png" ? "png" : "jpg"}`, { type });
}
