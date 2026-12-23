import { describe, it, expect } from "vitest";
import { parseMentions } from "./mentions";

describe("parseMentions", () => {
  it("finds usernames once each, ignoring case", () => {
    expect(parseMentions("hi @Ada and @ada, meet @grace_h!").usernames).toEqual(["ada", "grace_h"]);
  });
  it("separates everyone and here from people", () => {
    expect(parseMentions("@everyone look, @here too")).toEqual({ usernames: [], everyone: true, here: true });
  });
  it("does not treat email addresses as mentions", () => {
    expect(parseMentions("write to pip@sparrow.example").usernames).toEqual([]);
  });
  it("ignores mentions inside code", () => {
    expect(parseMentions("`@ada` and ```\n@everyone\n```")).toEqual({ usernames: [], everyone: false, here: false });
  });
  it("does not cut a name that is too long down to a shorter one", () => {
    expect(parseMentions("@" + "a".repeat(21)).usernames).toEqual([]);
  });
});
