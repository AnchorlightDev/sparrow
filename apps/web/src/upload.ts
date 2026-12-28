import { EMOJI_MAX_BYTES, MAX_UPLOAD_BYTES, type Attachment, type EmojiKind } from "@sparrow/shared";
import { uploadFile } from "./api";
import { asJpegName, isHeic } from "./text";

// iPhones refuse to draw anything bigger than this, in dots.
const MAX_CANVAS = 16_777_216;

// Photos carry their rotation in the same metadata as their location, and the
// server removes both. Redrawing JPEGs first bakes the rotation in. iPhone photos
// (HEIC) are redrawn as JPEGs too where the browser can read them, which is mostly
// on Apple devices, because most others could not show them.
export async function prepareAndUpload(token: string, file: File): Promise<Attachment> {
  let blob: Blob = file, name = file.name || "file";
  let dims: { width: number; height: number } | undefined;
  if (file.type.startsWith("image/")) {
    try {
      const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
      dims = { width: bmp.width, height: bmp.height };
      const heic = isHeic(file.type);
      if (heic || file.type === "image/jpeg") {
        const scale = heic ? Math.min(1, Math.sqrt(MAX_CANVAS / (bmp.width * bmp.height))) : 1;
        const canvas = document.createElement("canvas");
        canvas.width = Math.floor(bmp.width * scale); canvas.height = Math.floor(bmp.height * scale);
        canvas.getContext("2d")!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
        const drawn = await new Promise<Blob | null>((ok) => canvas.toBlob(ok, "image/jpeg", 0.92));
        if (drawn) {
          blob = drawn;
          dims = { width: canvas.width, height: canvas.height };
          if (heic) name = asJpegName(name);
        }
      }
      bmp.close();
    } catch { /* not decodable here: send it as it is */ }
  }
  if (!blob.size) throw new Error("that file is empty");
  if (blob.size > MAX_UPLOAD_BYTES) throw new Error("files can be up to 25 MB");
  return uploadFile(token, blob, name, dims);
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
// A nest's logo is made small too, but kept whole, with clear space around it where it is not square.
const SHAPES = { avatar: [256, 256, "image/png"], logo: [256, 256, "image/png"], banner: [900, 300, "image/jpeg"] } as const;
export async function cropPicture(file: File, kind: keyof typeof SHAPES): Promise<File> {
  const [w, h, type] = SHAPES[kind];
  const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
  const canvas = document.createElement("canvas");
  canvas.width = w; canvas.height = h;
  if (kind === "logo") {
    const fit = Math.min(w / bmp.width, h / bmp.height);
    const dw = bmp.width * fit, dh = bmp.height * fit;
    canvas.getContext("2d")!.drawImage(bmp, (w - dw) / 2, (h - dh) / 2, dw, dh);
  } else {
    const scale = Math.min(bmp.width / w, bmp.height / h);
    const cw = w * scale, ch = h * scale;
    canvas.getContext("2d")!.drawImage(bmp, (bmp.width - cw) / 2, (bmp.height - ch) / 2, cw, ch, 0, 0, w, h);
  }
  bmp.close();
  const blob = await new Promise<Blob | null>((ok) => canvas.toBlob(ok, type, 0.88));
  if (!blob) throw new Error("could not read that image");
  return new File([blob], `${kind}.${type === "image/png" ? "png" : "jpg"}`, { type });
}
