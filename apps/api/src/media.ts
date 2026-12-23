// Upload helpers. File types are decided from the bytes, never from the name or
// the browser's claim, so a script renamed to .png can't be shown as a picture.

const ascii = (b: Buffer, from: number, to: number) => b.toString("latin1", from, to);

export function sniffMime(b: Buffer): string {
  if (b.length >= 8 && b.readUInt32BE(0) === 0x89504e47) return "image/png";
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (/^GIF8[79]a/.test(ascii(b, 0, 6))) return "image/gif";
  if (ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 12) === "WEBP") return "image/webp";
  if (ascii(b, 4, 8) === "ftyp" && /^(isom|iso[2-6]|mp4[12]|avc1|M4V |dash)/.test(ascii(b, 8, 12))) return "video/mp4";
  if (b.length >= 4 && b.readUInt32BE(0) === 0x1a45dfa3) return "video/webm";
  if (ascii(b, 0, 4) === "OggS") return "audio/ogg";
  if (ascii(b, 0, 3) === "ID3") return "audio/mpeg";
  return "application/octet-stream";
}

export function isInline(mime: string): boolean { return /^(image|video|audio)\//.test(mime); }

// Drop EXIF/XMP (APP1) and IPTC (APP13) blocks from a JPEG. Phones record where a
// photo was taken there, and members should not share their home by accident.
export function stripJpegMetadata(b: Buffer): Buffer {
  if (b[0] !== 0xff || b[1] !== 0xd8) return b;
  const keep: Buffer[] = [b.subarray(0, 2)];
  let i = 2;
  while (i + 4 <= b.length && b[i] === 0xff) {
    const marker = b[i + 1]!;
    if (marker === 0xda) break; // image data starts here
    const end = i + 2 + b.readUInt16BE(i + 2);
    if (end > b.length) return b; // malformed, leave it alone
    if (marker !== 0xe1 && marker !== 0xed) keep.push(b.subarray(i, end));
    i = end;
  }
  keep.push(b.subarray(i));
  return Buffer.concat(keep);
}

export function cleanFilename(name: string): string {
  // eslint-disable-next-line no-control-regex
  return name.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, "").replace(/[/\\]/g, "_").trim().slice(-120) || "file";
}
