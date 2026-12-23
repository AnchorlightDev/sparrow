import { describe, expect, it } from "vitest";
import { deviceZone, zoneGroups, zoneLabel } from "./timezones";

describe("time zones", () => {
  it("names a place with the offset in force on that date", () => {
    expect(zoneLabel("Australia/Sydney", new Date("2026-12-23T00:00:00Z"))).toBe("Sydney (GMT+11)");
    expect(zoneLabel("Australia/Sydney", new Date("2026-07-01T00:00:00Z"))).toBe("Sydney (GMT+10)");
    expect(zoneLabel("America/Argentina/Buenos_Aires")).toBe("Buenos Aires, Argentina (GMT-3)");
  });
  it("shows something typed before there was a list as it is", () => expect(zoneLabel("Sydney time")).toBe("Sydney time"));
  it("offers every zone once, and always UTC", () => {
    const zones = zoneGroups().flatMap((g) => g.zones.map((z) => z.zone));
    expect(new Set(zones).size).toBe(zones.length);
    expect(zones).toEqual(expect.arrayContaining(["UTC", "Australia/Sydney", "Europe/London"]));
  });
  it("reads the device's zone", () => expect(zoneLabel(deviceZone())).toBeTruthy());
});
