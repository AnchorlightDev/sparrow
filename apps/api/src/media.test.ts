import { describe, it, expect } from "vitest";
import { cleanFilename, isInline, sniffMime, stripJpegMetadata } from "./media";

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
  it("makes filenames safe", () => {
    expect(cleanFilename("../../etc/passwd")).toBe(".._.._etc_passwd");
    expect(cleanFilename("photo\u202Egpj.exe")).toBe("photogpj.exe");
    expect(cleanFilename("\n")).toBe("file");
  });
});
