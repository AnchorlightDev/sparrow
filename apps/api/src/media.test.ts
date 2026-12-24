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
  describe("iPhone photos", () => {
    const u = (n: number, bytes: number) => { const b = Buffer.alloc(bytes); b.writeUIntBE(n, 0, bytes); return b; };
    const box = (type: string, ...body: Buffer[]) => { const b = Buffer.concat(body); return Buffer.concat([u(b.length + 8, 4), Buffer.from(type), b]); };
    const full = (version: number) => Buffer.from([version, 0, 0, 0]);
    type Part = { id: number; type: string; body: string; idat?: boolean };
    // Builds one the way phones do: the list first, then the bytes it points at.
    const photo = (parts: Part[], v: 0 | 1 | 2, length = (p: Part) => p.body.length) => {
      const wide = v === 2 ? 4 : 2, start = box("ftyp", Buffer.from("heic"), u(0, 4), Buffer.from("mif1heic"));
      const near = parts.filter((p) => p.idat), far = parts.filter((p) => !p.idat);
      const at = (p: Part, from: number) => { const all = p.idat ? near : far; return from + all.slice(0, all.indexOf(p)).reduce((n, x) => n + x.body.length, 0); };
      const meta = (data: number) => box("meta", full(0), box("hdlr", full(0), Buffer.from("pict")),
        box("iinf", full(0), u(parts.length, 2), ...parts.map((p) => box("infe", full(v === 2 ? 3 : 2), u(p.id, wide), u(0, 2), Buffer.from(p.type + "\0")))),
        box("iloc", full(v), Buffer.from([0x44, 0]), u(parts.length, wide), ...parts.map((p) => Buffer.concat([u(p.id, wide), v ? u(p.idat ? 1 : 0, 2) : Buffer.alloc(0), u(0, 2), u(1, 2), u(at(p, p.idat ? 0 : data), 4), u(length(p), 4)]))),
        box("idat", Buffer.from(near.map((p) => p.body).join(""))));
      return Buffer.concat([start, meta(start.length + meta(0).length + 8), box("mdat", Buffer.from(far.map((p) => p.body).join("")))]);
    };
    const parts: Part[] = [{ id: 1, type: "hvc1", body: "first tile" }, { id: 9, type: "Exif", body: "GPS -33.8 151.2" }, { id: 2, type: "hvc1", body: "second tile" }, { id: 10, type: "mime", body: "<x:xmpmeta GPS>" }];
    const blank = (p: Part): Part => (["Exif", "mime"].includes(p.type) ? { ...p, body: "\0".repeat(p.body.length) } : p);

    it("blanks the place and leaves every part of the picture where it was", () => {
      for (const v of [0, 1, 2] as const) {
        const out = stripMetadata(photo(parts, v));
        expect(out.includes("GPS")).toBe(false);
        expect(out).toEqual(photo(parts.map(blank), v));
      }
      const near = parts.map((p) => ({ ...p, idat: p.type !== "hvc1" }));
      expect(stripMetadata(photo(near, 1))).toEqual(photo(near.map(blank), 1));
    });
    it("copes with broken ones", () => {
      const good = photo(parts, 1);
      for (let n = 0; n < good.length; n++) expect(stripMetadata(good.subarray(0, n)).length).toBe(n);
      for (let n = 0; n < good.length; n++) { const bad = Buffer.from(good); bad[n] = 0xff; expect(stripMetadata(bad).length).toBe(good.length); }
      // A list that claims a part runs past the end of the file.
      expect(stripMetadata(photo(parts, 1, () => 5000))).toEqual(photo(parts, 1, () => 5000));
    });
    it("does not spend long on one built to waste time", () => {
      const item = Buffer.concat([u(1, 2), u(0, 2), u(0, 2), u(1, 2), u(0, 4), u(20_000_000, 4)]);
      const evil = Buffer.concat([box("ftyp", Buffer.from("heic")), box("meta", full(0), box("iinf", full(0), u(1, 2), box("infe", full(2), u(1, 2), u(0, 2), Buffer.from("Exif\0"))), box("iloc", full(1), Buffer.from([0x44, 0]), u(60_000, 2), ...Array<Buffer>(60_000).fill(item))), box("mdat", Buffer.alloc(20_000_000))]);
      const began = Date.now();
      expect(stripMetadata(evil).length).toBe(evil.length);
      expect(Date.now() - began).toBeLessThan(2000);
      // Parts described in no bytes at all, so a small file can claim billions of them.
      const none = Buffer.concat([u(1, 2), u(0, 2), u(65_535, 2)]);
      const tiny = Buffer.concat([box("ftyp", Buffer.from("heic")), box("meta", full(0), box("iinf", full(0), u(0, 2)), box("iloc", full(0), u(0, 2), u(60_000, 2), ...Array<Buffer>(60_000).fill(none)))]);
      const again = Date.now(), out = stripMetadata(tiny), took = Date.now() - again;
      expect(out.equals(tiny)).toBe(true);
      expect(took).toBeLessThan(2000);
    });
  });
  it("makes filenames safe", () => {
    expect(cleanFilename("../../etc/passwd")).toBe(".._.._etc_passwd");
    expect(cleanFilename("photo\u202Egpj.exe")).toBe("photogpj.exe");
    expect(cleanFilename("\n")).toBe("file");
  });
});
