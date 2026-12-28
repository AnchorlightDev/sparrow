// On phones the back button closes the window on top, instead of leaving what is
// behind it. While one is open there is an extra step in the history to go back from.
const WINDOWS = ".modal-backdrop:not([data-leaving]), .ctx-backdrop:not([data-leaving]), .lightbox:not([data-leaving])";

export function backClosesWindows(root: HTMLElement): void {
  const phone = window.matchMedia("(max-width: 760px)");
  const windows = () => [...root.querySelectorAll<HTMLElement>(WINDOWS)];
  const marked = () => !!(window.history.state as { window?: boolean } | null)?.window;
  let timer = 0;
  // Slightly later, as choosing something in a window can close it and open a page or another window.
  const settle = () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      if (!windows().length) { if (marked()) window.history.back(); }
      else if (phone.matches && !marked()) window.history.pushState({ ...window.history.state, window: true }, "");
    }, 60);
  };
  if (marked()) window.history.replaceState({ ...window.history.state, window: undefined }, ""); // left over from before a reload
  new MutationObserver(settle).observe(root, { childList: true, subtree: true });
  window.addEventListener("popstate", (e) => {
    settle(); // a window that would not close gets its step back
    const top = windows().at(-1);
    if (!top || !phone.matches || marked()) return;
    e.stopImmediatePropagation();
    top.click(); // the same as tapping beside it
  });
}
