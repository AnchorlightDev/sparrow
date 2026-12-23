import { describe, expect, it } from "vitest";
import type { ChatMessage } from "@sparrow/shared";
import { putBack, type Draft, type Upload } from "./drafts";
import { TOKEN_KEY, forgetToken, untilAnswered } from "./session";

const refusal = (status: number) => Object.assign(new Error("no"), { status });

describe("staying signed in", () => {
  it("keeps trying while the server restarts, however long that takes", async () => {
    let tries = 0, slow = 0;
    const waits: number[] = [];
    const answer = await untilAnswered(async () => { if (++tries < 30) throw tries % 2 ? new TypeError("Failed to fetch") : refusal(502); return "me"; }, () => { slow++; }, async (ms) => { waits.push(ms); });
    expect([answer, tries, slow]).toEqual(["me", 30, 1]);
    expect(Math.max(...waits)).toBe(8000);
  });
  it("stops at a real refusal", async () => {
    for (const status of [401, 403]) await expect(untilAnswered(async () => { throw refusal(status); }, () => {}, async () => {})).rejects.toMatchObject({ status });
  });
  it("does not forget a newer sign-in from another tab", () => {
    let saved: string | null = "new";
    const store = { getItem: (k: string) => (k === TOKEN_KEY ? saved : null), removeItem: () => { saved = null; } };
    forgetToken(store, "old");
    expect(saved).toBe("new");
    forgetToken(store, "new");
    expect(saved).toBeNull();
  });
});

describe("a message that could not be sent", () => {
  const files = (n: number, from = 0) => Array.from({ length: n }, (_, i) => ({ key: `f${from + i}` }) as unknown as Upload);
  const draft = (over: Partial<Draft>): Draft => ({ text: "", uploads: [], reply: null, replyPing: true, ...over });
  const reply = { id: "r" } as ChatMessage;
  it("goes back in an empty box whole", () => {
    const d = draft({ text: "  " });
    putBack(d, draft({ text: "first", uploads: files(2), reply }));
    expect(d).toMatchObject({ text: "first", reply, uploads: files(2) });
  });
  it("goes in front of what was typed since, with its files and reply", () => {
    const d = draft({ text: "second" });
    putBack(d, draft({ text: "first", uploads: files(2), reply, replyPing: false }));
    expect(d).toEqual({ text: "first\nsecond", uploads: files(2), reply, replyPing: false });
    const full = draft({ uploads: files(6, 6), reply: { id: "mine" } as ChatMessage });
    putBack(full, draft({ uploads: files(6), reply }));
    expect(full.uploads).toHaveLength(10);
    expect([full.text, full.reply?.id]).toEqual(["", "mine"]);
  });
});
