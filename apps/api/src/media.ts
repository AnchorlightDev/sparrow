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

// PNG: a list of blocks. These hold EXIF and free text, which is where XMP goes.
const PNG_NOTES = new Set(["eXIf", "tEXt", "zTXt", "iTXt"]);
function stripPng(b: Buffer): Buffer {
  const keep: Buffer[] = [b.subarray(0, 8)];
  let i = 8;
  while (i + 12 <= b.length) {
    const type = ascii(b, i + 4, i + 8), end = i + 12 + b.readUInt32BE(i);
    if (end > b.length) return b; // malformed, leave it alone
    if (!PNG_NOTES.has(type)) keep.push(b.subarray(i, end));
    i = end;
    if (type === "IEND") return Buffer.concat(keep); // nothing after this is picture
  }
  return b;
}

// WebP: also a list of blocks, with the total size at the top and flags that say
// which blocks to expect.
function stripWebp(b: Buffer): Buffer {
  const keep: Buffer[] = [];
  let i = 12;
  while (i + 8 <= b.length) {
    const type = ascii(b, i, i + 4), size = b.readUInt32LE(i + 4), end = i + 8 + size;
    if (end > b.length) return b;
    const next = Math.min(end + (size % 2), b.length);
    if (type !== "EXIF" && type !== "XMP ") {
      const block = Buffer.from(b.subarray(i, next));
      if (type === "VP8X" && size > 0) block[8]! &= ~0x0c; // no EXIF, no XMP
      keep.push(block);
    }
    i = next;
  }
  const body = Buffer.concat(keep), head = Buffer.from(b.subarray(0, 12));
  head.writeUInt32LE(body.length + 4, 4);
  return Buffer.concat([head, body]);
}

// MP4 and MOV: phones write the place into "udta" and "meta" boxes. The video's
// index holds positions in the file, so blank those boxes instead of removing them.
function blankVideoNotes(b: Buffer): Buffer {
  const out = Buffer.from(b);
  const walk = (from: number, to: number, inside: string) => {
    let i = from;
    while (i + 8 <= to) {
      const type = ascii(out, i + 4, i + 8);
      let size = out.readUInt32BE(i), head = 8;
      if (size === 1 && i + 16 <= to) { size = Number(out.readBigUInt64BE(i + 8)); head = 16; } else if (size === 0) size = to - i;
      if (size < head || i + size > to) return; // malformed, stop here
      if (type === "moov" && !inside) walk(i + head, i + size, "moov");
      else if (type === "trak" && inside === "moov") walk(i + head, i + size, "trak");
      else if (inside && (type === "udta" || type === "meta")) { out.write("free", i + 4, "latin1"); out.fill(0, i + head, i + size); }
      i += size;
    }
  };
  walk(0, out.length, "");
  return out;
}

// Take out where and how a picture or video was made, keeping the picture itself.
export function stripMetadata(b: Buffer): Buffer {
  const mime = sniffMime(b);
  if (mime === "image/jpeg") return stripJpegMetadata(b);
  if (mime === "image/png") return stripPng(b);
  if (mime === "image/webp") return stripWebp(b);
  return ascii(b, 4, 8) === "ftyp" ? blankVideoNotes(b) : b;
}

export function cleanFilename(name: string): string {
  // eslint-disable-next-line no-control-regex
  return name.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, "").replace(/[/\\]/g, "_").trim().slice(-120) || "file";
}
