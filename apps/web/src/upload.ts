import { MAX_UPLOAD_BYTES, type Attachment } from "@sparrow/shared";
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

// A square, small profile picture whatever was chosen.
export async function squareAvatar(file: File): Promise<File> {
  const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
  const side = Math.min(bmp.width, bmp.height);
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 256;
  canvas.getContext("2d")!.drawImage(bmp, (bmp.width - side) / 2, (bmp.height - side) / 2, side, side, 0, 0, 256, 256);
  const blob = await new Promise<Blob | null>((ok) => canvas.toBlob(ok, "image/png"));
  if (!blob) throw new Error("could not read that image");
  return new File([blob], "avatar.png", { type: "image/png" });
}
