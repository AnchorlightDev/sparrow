import { expect, it } from "vitest";
import { cleanPoll, pollClosed, pollVoters } from "./poll";

it("tidies a poll, or says what is wrong with it", () => {
  expect(cleanPoll({ options: [" Yes ", "", "No  way"], hours: 24, multiple: "yes" })).toEqual({ options: ["Yes", "No way"], multiple: false, hours: 24 });
  const why = (p: unknown) => cleanPoll(p) as string;
  expect(why(null)).toMatch(/two answers/);
  expect(why({ options: ["a", 5], hours: 1 })).toMatch(/two answers/);
  expect(why({ options: ["Yes", "yes"], hours: 1 })).toMatch(/same/);
  expect(why({ options: Array.from({ length: 11 }, (_, i) => `a${i}`), hours: 1 })).toMatch(/up to 10/);
  expect(why({ options: ["a", "x".repeat(81)], hours: 1 })).toMatch(/80/);
  expect(why({ options: ["a", "b"], hours: 9999 })).toMatch(/how long/);
});
it("counts people rather than votes, and knows when it is over", () => {
  expect(pollVoters({ options: [{ text: "a", userIds: ["1", "2"] }, { text: "b", userIds: ["1"] }] })).toBe(2);
  expect([pollClosed({ closesAt: new Date(1000).toISOString() }, 1000), pollClosed({ closesAt: new Date(1000).toISOString() }, 999)]).toEqual([true, false]);
});
