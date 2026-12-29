// On phones the back button closes the window on top, instead of leaving what is
// behind it. While one is open there is an extra step in the history to go back from.
const WINDOWS = ".modal-backdrop:not([data-leaving]), .ctx-backdrop:not([data-leaving]), .lightbox:not([data-leaving])";

// "chat" is a step from the list of conversations into one, and "window" is a window on top.
type Step = "chat" | "window";
const at = (step: Step) => !!(window.history.state as Partial<Record<Step, boolean>> | null)?.[step];
let leaving = false; // going back takes a moment, and a second tap must not go back twice
let replacing = false; // this page is about to go, so its windows no longer need steps

// Newer browsers can say what is behind this step. Older ones are taken at their word.
type Steps = { currentEntry?: { index: number } | null; entries(): { sameDocument: boolean }[] };
const samePageBehind = () => {
  const steps = (window as unknown as { navigation?: Steps }).navigation;
  return !steps?.currentEntry || !!steps.entries()[steps.currentEntry.index - 1]?.sameDocument;
};

// Goes back out of a step Sparrow added. Never further: an older page would have to load again.
export async function stepBack(step: Step): Promise<void> {
  if (leaving || !at(step)) return;
  if (!samePageBehind()) { window.history.replaceState({ ...window.history.state, [step]: undefined }, ""); return; }
  leaving = true;
  await new Promise<void>((resolve) => {
    const done = () => { window.clearTimeout(timer); window.removeEventListener("popstate", done, true); resolve(); };
    const timer = window.setTimeout(done, 1000); // in case the browser never answers
    window.addEventListener("popstate", done, true);
    window.history.back();
  });
  leaving = false;
}

// Loads a page in place of this one, so going back later does not bring this one up again.
export async function replacePage(url: string): Promise<void> {
  if (replacing) return;
  replacing = true;
  for (let i = 0; i < 4 && (at("window") || at("chat")); i++) await stepBack(at("window") ? "window" : "chat");
  window.location.replace(url);
}

export function backClosesWindows(root: HTMLElement): void {
  const phone = window.matchMedia("(max-width: 760px)");
  const windows = () => [...root.querySelectorAll<HTMLElement>(WINDOWS)];
  const marked = () => at("window");
  let timer = 0;
  // Slightly later, as choosing something in a window can close it and open a page or another window.
  const settle = () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      if (replacing) return;
      if (!windows().length) { void stepBack("window"); }
      else if (phone.matches && !marked()) window.history.pushState({ ...window.history.state, window: true }, "");
    }, 60);
  };
  if (marked()) window.history.replaceState({ ...window.history.state, window: undefined }, ""); // left over from before a reload
  new MutationObserver(settle).observe(root, { childList: true, subtree: true });
  window.addEventListener("popstate", (e) => {
    if (replacing) { e.stopImmediatePropagation(); return; }
    settle(); // a window that would not close gets its step back
    const top = windows().at(-1);
    if (!top || !phone.matches || marked()) return;
    e.stopImmediatePropagation();
    top.click(); // the same as tapping beside it
  });
}
