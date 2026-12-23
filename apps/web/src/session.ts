// Keeping people signed in. Apart from the screens so that it can be tested.
type Store = Pick<Storage, "getItem" | "removeItem">;
export const TOKEN_KEY = "sparrow.token";

// Forget a sign-in that has ended, unless another tab has signed in again since:
// tabs and the installed app share one saved sign-in, and the newer must survive.
export function forgetToken(store: Store, token: string): void {
  if (store.getItem(TOKEN_KEY) === token) store.removeItem(TOKEN_KEY);
}

// Ask until there is an answer. Only a real refusal (401 or 403) is passed on:
// while the server restarts for an update there is no answer for a minute or so,
// and giving up then would look like being signed out.
export async function untilAnswered<T>(ask: () => Promise<T>, onSlow: () => void, wait = (ms: number) => new Promise<void>((r) => { setTimeout(r, ms); })): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try { return await ask(); }
    catch (e) {
      const { status } = e as { status?: number };
      if (status === 401 || status === 403) throw e;
      if (attempt === 4) onSlow();
      await wait(Math.min(700 * attempt, 8000));
    }
  }
}
