import { beforeEach, describe, expect, it, vi } from "vitest";

// Sparrow inside its Android app: the app answers each question, one at a time.
const stored = new Map<string, string>(), subscribed: string[] = [];
const app = { asked: [] as any[], onmessage: null as ((e: { data: string }) => void) | null, postMessage(text: string) { this.asked.push(JSON.parse(text)); } };
const answer = (id: number, more: object) => app.onmessage!({ data: JSON.stringify({ id, ...more }) });
const device = { endpoint: "https://fcm.googleapis.com/fcm/send/a", p256dh: "p", auth: "a" };
vi.stubGlobal("sparrowApp", app);
vi.stubGlobal("localStorage", { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => void stored.set(k, v), removeItem: (k: string) => void stored.delete(k) });
vi.mock("./api", () => ({ pushRenewUrl: "https://api/push/renew", pushKey: async () => "key", pushSubscribe: async (token: string) => { subscribed.push(token); }, pushUnsubscribe: async () => {} }));
// Opening the app again starts the page afresh.
const reopen = async () => { vi.resetModules(); return import("./push"); };
let push: Awaited<ReturnType<typeof reopen>>;

describe("notifications in the Android app", () => {
  beforeEach(async () => { stored.clear(); subscribed.length = 0; app.asked.length = 0; push = await reopen(); });

  const token = (sid: string, exp = 1) => `${btoa(JSON.stringify({ sid, exp })).replace(/=+$/, "")}.x`;

  it("asks once for each sign-in, not each time the connection comes back", () => {
    expect([push.shouldAsk(token("one")), push.shouldAsk(token("one", 2)), push.shouldAsk(token("two"))]).toEqual([true, false, true]);
  });

  it.each([["blocked", false], ["slow", true]])("when the phone says %s, asks again on reopening: %s", async (problem, again) => {
    expect(push.shouldAsk(token("three"))).toBe(true);
    const on = push.turnPushOn(token("three"));
    await vi.waitFor(() => expect(app.asked).toHaveLength(1));
    answer(app.asked[0].id, { problem });
    await expect(on).rejects.toThrow();
    const reopened = await reopen();
    expect(reopened.shouldAsk(token("three"))).toBe(again);
    expect(reopened.shouldAsk(token("four"))).toBe(true);
  });

  it("does not ask someone who already chose", () => {
    stored.set("sparrow.push-off", "1");
    expect(push.shouldAsk(token("five"))).toBe(false);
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
