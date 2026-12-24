import { describe, expect, it } from "vitest";
import { asJpegName, isHeic } from "./upload";

describe("iPhone photos", () => {
  it("are recognised, and named as the JPEGs they become", () => {
    expect(["image/heic", "image/heif", "image/jpeg", "image/heic-sequence", ""].map(isHeic)).toEqual([true, true, false, false, false]);
    expect(["IMG_0042.HEIC", "beach.heif", "photo", "a.heic.png"].map(asJpegName)).toEqual(["IMG_0042.jpg", "beach.jpg", "photo.jpg", "a.heic.png.jpg"]);
  });
});
