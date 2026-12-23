import { describe, it, expect } from "vitest";
import { cleanFilename, isInline, sniffMime, stripJpegMetadata, stripMetadata } from "./media";

const seg = (marker: number, body: string) => { const b = Buffer.from(body); const h = Buffer.from([0xff, marker, 0, 0]); h.writeUInt16BE(b.length + 2, 2); return Buffer.concat([h, b]); };

describe("uploads", () => {
  it("goes by content, not claims", () => {
    expect(sniffMime(Buffer.from("<script>alert(1)</script>"))).toBe("application/octet-stream");
    expect(sniffMime(Buffer.from("<svg onload='x'/>"))).toBe("application/octet-stream");
    expect(sniffMime(Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]))).toBe("image/png");
    expect(sniffMime(Buffer.alloc(0))).toBe("application/octet-stream");
    expect(isInline("application/octet-stream")).toBe(false);
  });
  it("removes location metadata from a JPEG and keeps the picture", () => {
    const image = Buffer.concat([seg(0xda, "scan"), Buffer.from([1, 2, 3, 0xff, 0xd9])]);
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8]), seg(0xe0, "JFIF"), seg(0xe1, "Exif GPS -33.8"), seg(0xdb, "table"), image]);
    const out = stripJpegMetadata(jpeg);
    expect(out.includes("GPS")).toBe(false);
    expect(out).toEqual(Buffer.concat([Buffer.from([0xff, 0xd8]), seg(0xe0, "JFIF"), seg(0xdb, "table"), image]));
  });
  it("leaves a truncated JPEG alone", () => {
    const bad = Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff, 1]);
    expect(stripJpegMetadata(bad)).toEqual(bad);
  });
  it("removes hidden details from a PNG and anything after its end", () => {
    const block = (type: string, body: string) => { const n = Buffer.alloc(4); n.writeUInt32BE(body.length); return Buffer.concat([n, Buffer.from(type + body + "crc.")]); };
    const start = Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]);
    const png = Buffer.concat([start, block("IHDR", "size"), block("eXIf", "GPS"), block("iTXt", "XMP GPS"), block("IDAT", "pixels"), block("IEND", ""), Buffer.from("GPS")]);
    expect(stripMetadata(png)).toEqual(Buffer.concat([start, block("IHDR", "size"), block("IDAT", "pixels"), block("IEND", "")]));
    const cut = png.subarray(0, 30);
    expect(stripMetadata(cut)).toEqual(cut);
    expect(stripMetadata(start)).toEqual(start);
  });
  it("removes hidden details from a WebP and corrects its size and flags", () => {
    const block = (type: string, body: Buffer) => { const n = Buffer.alloc(4); n.writeUInt32LE(body.length); return Buffer.concat([Buffer.from(type), n, body, Buffer.alloc(body.length % 2)]); };
    const webp = (...blocks: Buffer[]) => { const body = Buffer.concat(blocks), n = Buffer.alloc(4); n.writeUInt32LE(body.length + 4); return Buffer.concat([Buffer.from("RIFF"), n, Buffer.from("WEBP"), body]); };
    const flags = (f: number) => block("VP8X", Buffer.from([f, 0, 0, 0, 1, 0, 0, 1, 0, 0])), pixels = block("VP8 ", Buffer.from("odd"));
    expect(stripMetadata(webp(flags(0x1e), pixels, block("EXIF", Buffer.from("GPS")), block("XMP ", Buffer.from("GPS!"))))).toEqual(webp(flags(0x12), pixels));
  });
  it("blanks the place in a video without moving anything", () => {
    const box = (type: string, ...body: Buffer[]) => { const b = Buffer.concat(body), n = Buffer.alloc(4); n.writeUInt32BE(b.length + 8); return Buffer.concat([n, Buffer.from(type), b]); };
    const t = (s: string) => Buffer.from(s);
    for (const brand of ["isom", "qt  "]) {
      const film = (place: Buffer, trackNote: Buffer) => Buffer.concat([box("ftyp", t(brand)), box("moov", box("mvhd", t("time")), box("trak", box("tkhd", t("id")), trackNote), place), box("mdat", t("udta frames"))]);
      const out = stripMetadata(film(box("udta", t("+33.8-151.2/")), box("meta", t("+33.8"))));
      expect(out).toEqual(film(box("free", Buffer.alloc(12)), box("free", Buffer.alloc(5))));
    }
    // A HEIC photo keeps its picture in "meta" at the top level, so that must stay.
    const heic = Buffer.concat([box("ftyp", t("heic")), box("meta", t("picture")), box("mdat", t("x"))]);
    expect(stripMetadata(heic)).toEqual(heic);
  });
  it("makes filenames safe", () => {
    expect(cleanFilename("../../etc/passwd")).toBe(".._.._etc_passwd");
    expect(cleanFilename("photo\u202Egpj.exe")).toBe("photogpj.exe");
    expect(cleanFilename("\n")).toBe("file");
  });
});
