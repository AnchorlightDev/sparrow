// The time zones to choose from, grouped by region, with the one this device is set to.
export function deviceZone(): string {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"; } catch { return "UTC"; }
}

const known = (zone: string) => { try { new Intl.DateTimeFormat("en", { timeZone: zone }); return true; } catch { return false; } };

// "Australia/Sydney" becomes "Sydney (GMT+11)". The offset is the one in force today.
export function zoneLabel(zone: string, when = new Date()): string {
  const place = zone.split("/").slice(1).reverse().join(", ").replace(/_/g, " ") || zone;
  if (!known(zone)) return zone;
  const offset = new Intl.DateTimeFormat("en", { timeZone: zone, timeZoneName: "shortOffset" }).formatToParts(when).find((p) => p.type === "timeZoneName")?.value;
  return offset && offset !== place ? `${place} (${offset})` : place;
}

let groups: { region: string; zones: { zone: string; label: string }[] }[] | null = null;
export function zoneGroups(): NonNullable<typeof groups> {
  if (groups) return groups;
  let all: string[] = [];
  try { all = Intl.supportedValuesOf("timeZone"); } catch { /* an older browser: only the device's own zone and UTC are offered */ }
  const by = new Map<string, { zone: string; label: string }[]>();
  for (const zone of new Set([...all, "UTC"])) {
    const region = zone.includes("/") ? zone.split("/")[0]! : "Other";
    by.set(region, [...(by.get(region) ?? []), { zone, label: zoneLabel(zone) }]);
  }
  return groups = [...by].sort(([a], [b]) => Number(a === "Other") - Number(b === "Other") || a.localeCompare(b))
    .map(([region, zones]) => ({ region, zones: zones.sort((a, b) => a.label.localeCompare(b.label)) }));
}
