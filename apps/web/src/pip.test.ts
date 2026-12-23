import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { pipColours } from "./pip";

it("gives each account a steady colour, spread evenly over all of them", () => {
  const key = (id: string) => Object.values(pipColours(id)).join();
  const one = randomUUID();
  expect(key(one)).toBe(key(one));
  const count = new Map<string, number>();
  for (let i = 0; i < 2400; i++) { const k = key(randomUUID()); count.set(k, (count.get(k) ?? 0) + 1); }
  expect(count.size).toBe(24);
  expect(Math.max(...count.values())).toBeLessThan(200); // 100 each if perfectly even
});
