import { afterEach, expect, it, vi } from "vitest";

// The app's side of the line, as Bridge.java answers it.
function phone(answer: (said: { id?: number; do: string; [k: string]: unknown }) => object | undefined) {
  const line = { onmessage: null as ((e: { data: string }) => void) | null, said: [] as { do: string }[], postMessage(text: string) {
    const said = JSON.parse(text); line.said.push(said);
    const back = answer(said);
    if (back) line.onmessage!({ data: JSON.stringify({ id: said.id, ...back }) });
  } };
  vi.stubGlobal("sparrowApp", line);
  return line;
}
afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

it("is off in a browser", async () => {
  expect((await import("./native")).inApp).toBe(false);
});
it("turns notifications on, with the key as the phone wants it", async () => {
  const device = { endpoint: "https://fcm.googleapis.com/fcm/send/x", p256dh: "p", auth: "a" };
  const line = phone(() => ({ value: device }));
  expect(await (await import("./native")).appPushOn("a+b/c==", "https://api/renew")).toEqual(device);
  expect(line.said[0]).toMatchObject({ do: "push-on", key: "a-b_c", renew: "https://api/renew" });
});
it("says in words what went wrong", async () => {
  phone(() => ({ problem: "blocked" }));
  await expect((await import("./native")).appPushOn("k", "r")).rejects.toThrow("blocked. Allow them");
});
it("goes where a tapped notification points, until told to stop", async () => {
  const line = phone(() => undefined), went: unknown[] = [];
  const stop = (await import("./native")).onAppPlace((to) => went.push(to));
  expect(line.said).toEqual([{ do: "hello" }]);
  line.onmessage!({ data: JSON.stringify({ open: { nestId: "n" } }) });
  stop();
  line.onmessage!({ data: JSON.stringify({ open: { nestId: "m" } }) });
  expect(went).toEqual([{ nestId: "n" }]);
});
