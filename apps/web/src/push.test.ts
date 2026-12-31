import { beforeEach, describe, expect, it, vi } from "vitest";

// Sparrow inside its Android app: the app answers each question, one at a time.
const stored = new Map<string, string>(), subscribed: string[] = [];
const app = { asked: [] as any[], onmessage: null as ((e: { data: string }) => void) | null, postMessage(text: string) { this.asked.push(JSON.parse(text)); } };
const answer = (id: number, more: object) => app.onmessage!({ data: JSON.stringify({ id, ...more }) });
const device = { endpoint: "https://fcm.googleapis.com/fcm/send/a", p256dh: "p", auth: "a" };
vi.stubGlobal("sparrowApp", app);
vi.stubGlobal("localStorage", { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => void stored.set(k, v), removeItem: (k: string) => void stored.delete(k) });
vi.mock("./api", () => ({ pushRenewUrl: "https://api/push/renew", pushKey: async () => "key", pushSubscribe: async (token: string) => { subscribed.push(token); }, pushUnsubscribe: async () => {} }));
const push = await import("./push");

describe("notifications in the Android app", () => {
  beforeEach(() => { stored.clear(); subscribed.length = 0; app.asked.length = 0; });

  it("asks once, and never again after a no", () => {
    expect([push.shouldAskOnce(), push.shouldAskOnce()]).toEqual([true, false]);
  });

  it("does not ask someone who already chose", () => {
    stored.set("sparrow.push-off", "1");
    expect(push.shouldAskOnce()).toBe(false);
  });

  it("signs up once when asked twice at the same moment", async () => {
    const both = Promise.all([push.turnPushOn("t"), push.turnPushOn("t")]);
    await vi.waitFor(() => expect(app.asked).toHaveLength(1));
    answer(app.asked[0].id, { value: device });
    await both;
    expect(subscribed).toEqual(["t"]);
    expect(push.pushWanted()).toBe(true);
  });

  it("can try again after a no from the phone", async () => {
    const first = push.turnPushOn("t");
    await vi.waitFor(() => expect(app.asked).toHaveLength(1));
    answer(app.asked[0].id, { problem: "blocked" });
    await expect(first).rejects.toThrow(/blocked/);
    expect(push.pushWanted()).toBe(false);
    const second = push.turnPushOn("t");
    await vi.waitFor(() => expect(app.asked).toHaveLength(2));
    answer(app.asked[1].id, { value: device });
    await second;
    expect(subscribed).toEqual(["t"]);
  });
});
