import { describe, expect, it } from "vitest";
import { moveRole, sortRoles, type RankedRole } from "./roleOrder";

const admin: RankedRole = { id: "admin", rank: 100, isSystem: true };
const moderator: RankedRole = { id: "moderator", rank: 50, isSystem: true };
const member: RankedRole = { id: "member", rank: 0, isSystem: true };
const role = (id: string, rank: number, createdAt = "2026-01-01"): RankedRole => ({ id, rank, isSystem: false, createdAt });

// The list as it would look after a move.
function after(roles: RankedRole[], id: string, before: string | null): string[] | string {
  const out = moveRole(roles, id, before);
  if ("error" in out) return out.error;
  return sortRoles(roles.map((r) => ({ ...r, rank: out.ranks.get(r.id) ?? r.rank }))).map((r) => r.id);
}

describe("the order of roles", () => {
  it("lists the most authority first, with a nest's own role above a built-in one of the same rank", () => {
    const list = sortRoles([member, role("b", 0, "2026-02-01"), admin, role("a", 0), role("lead", 50), moderator]);
    expect(list.map((r) => r.id)).toEqual(["admin", "lead", "moderator", "a", "b", "member"]);
  });

  it("moves one role and leaves the others alone when there is room", () => {
    const roles = [admin, moderator, member, role("helper", 10), role("greeter", 30)];
    const out = moveRole(roles, "helper", "greeter");
    expect("ranks" in out && [...out.ranks]).toEqual([["helper", 40]]);
    expect(after(roles, "helper", "greeter")).toEqual(["admin", "moderator", "helper", "greeter", "member"]);
  });

  it("can move a role above Moderator, and back below it", () => {
    const roles = [admin, moderator, member, role("helper", 10)];
    expect(after(roles, "helper", "moderator")).toEqual(["admin", "helper", "moderator", "member"]);
    expect(after([admin, moderator, member, role("helper", 75)], "helper", "member")).toEqual(["admin", "moderator", "helper", "member"]);
  });

  it("changes nothing when a role is dropped where it already is", () => {
    const roles = [admin, moderator, member, role("helper", 25)];
    const out = moveRole(roles, "helper", "member");
    expect("ranks" in out && out.ranks.size).toBe(0);
  });

  it("spreads roles out when two share a rank or sit side by side", () => {
    const roles = [admin, moderator, member, role("a", 1), role("b", 1, "2026-02-01"), role("c", 2)];
    expect(after(roles, "b", "c")).toEqual(["admin", "moderator", "b", "c", "a", "member"]);
    expect(after(roles, "c", "member")).toEqual(["admin", "moderator", "a", "b", "c", "member"]);
    const out = moveRole(roles, "c", "member");
    expect("ranks" in out && [...out.ranks.values()].every((r) => r > 0 && r < 50)).toBe(true);
  });

  it("keeps Admin at the top and Member at the bottom", () => {
    const roles = [admin, moderator, member, role("helper", 10)];
    expect(after(roles, "helper", "admin")).toBe("a role cannot go there");
    expect(after(roles, "helper", null)).toBe("a role cannot go there");
    expect(after(roles, "moderator", "member")).toBe("built-in roles stay where they are");
    expect(after(roles, "helper", "nope")).toBe("no such role");
    expect(after(roles, "nope", "member")).toBe("no such role");
  });

  it("works in a nest with no built-in roles", () => {
    const roles = [role("a", 5), role("b", 4), role("c", 3)];
    expect(after(roles, "c", "a")).toEqual(["c", "a", "b"]);
    expect(after(roles, "a", null)).toEqual(["b", "c", "a"]);
  });
});
