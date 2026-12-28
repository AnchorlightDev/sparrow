// Lets menus and windows fade out. React takes them off the page the moment they
// close, so put each one back for an instant, out of reach, while it animates.
const FADES = ".ctx-backdrop, .nest-menu, .pin-pop, .emoji-pop, .status-pop, .modal-backdrop, .lightbox, .toast";
const LEAVE_MS = 140; // the same as in styles.css

export function fadeOutWhenClosed(root: HTMLElement): void {
  const still = window.matchMedia("(prefers-reduced-motion: reduce)");
  // Taking something off the page scrolls it back to its top, so remember where it was.
  const scrolled = new WeakMap<EventTarget, number>();
  document.addEventListener("scroll", (e) => { if (e.target instanceof HTMLElement) scrolled.set(e.target, e.target.scrollTop); }, { capture: true, passive: true });
  new MutationObserver((changes) => {
    if (still.matches) return;
    for (const { target, removedNodes } of changes) for (const node of removedNodes) {
      if (!(node instanceof HTMLElement) || node.isConnected || node.dataset.leaving || !node.matches(FADES) || !target.isConnected) continue;
      node.dataset.leaving = "yes";
      node.inert = true;
      target.appendChild(node);
      for (const el of [node, ...node.querySelectorAll<HTMLElement>(".modal")]) { const top = scrolled.get(el); if (top) el.scrollTop = top; }
      setTimeout(() => node.remove(), LEAVE_MS);
    }
  }).observe(root, { childList: true, subtree: true });
}
