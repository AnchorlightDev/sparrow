import { describe, expect, it } from "vitest";
import { storeOf } from "./store";

const web = { search: "", referrer: "", agent: "Mozilla/5.0 Chrome/140", standalone: false, saved: null };
describe("which store the app came from", () => {
  it("is neither in a browser, or when installed from the website", () => {
    expect(storeOf(web)).toBeNull();
    expect(storeOf({ ...web, standalone: true })).toBeNull();
    expect(storeOf({ ...web, search: "?store=other", referrer: "https://sparrowapp.au/" })).toBeNull();
  });
  it("knows both store apps", () => {
    expect(storeOf({ ...web, search: "?store=android" })).toBe("android");
    expect(storeOf({ ...web, referrer: "android-app://dev.anchorlight.sparrow/" })).toBe("android");
    expect(storeOf({ ...web, agent: web.agent + " SparrowApp/ios" })).toBe("ios");
    expect(storeOf({ ...web, agent: web.agent + " SparrowApp/android" })).toBe("android");
  });
  it("remembers the Play app when a notification opens it, but not in a Chrome tab", () => {
    expect(storeOf({ ...web, standalone: true, saved: "android" })).toBe("android");
    expect(storeOf({ ...web, saved: "android" })).toBeNull();
  });
});
