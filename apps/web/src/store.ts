// Whether this is the app from Google Play or the App Store. Both stores only
// allow subscriptions sold through them, so Songbird is not offered there.
export type Store = "android" | "ios" | null;

export function storeOf(at: { search: string; referrer: string; agent: string; standalone: boolean; saved: string | null }): Store {
  const named = new URLSearchParams(at.search).get("store");
  if (named === "android" || named === "ios") return named;
  if (at.agent.includes("SparrowApp/ios")) return "ios";
  if (at.agent.includes("SparrowApp/android")) return "android";
  if (at.referrer.startsWith("android-app://dev.anchorlight.sparrow")) return "android";
  // The first builds were run by Chrome. A tapped notification opens those without either sign. They share
  // their storage with Chrome, so what was saved only counts outside a browser tab.
  return at.standalone && at.saved === "android" ? "android" : null;
}

let known: Store | undefined;
export function store(): Store {
  if (known !== undefined) return known;
  const KEY = "sparrow.store";
  let saved: string | null = null;
  try { saved = localStorage.getItem(KEY); } catch { /* storage is off */ }
  // Kept for this window too, as signing in and out loads the page again without any sign.
  try { const here = sessionStorage.getItem(KEY); if (here === "android" || here === "ios") return known = here; } catch { /* storage is off */ }
  known = storeOf({ search: location.search, referrer: document.referrer, agent: navigator.userAgent, standalone: matchMedia("(display-mode: standalone), (display-mode: fullscreen)").matches, saved });
  if (known) try { localStorage.setItem(KEY, known); sessionStorage.setItem(KEY, known); } catch { /* storage is off */ }
  return known;
}
// The store apps say what the limit is, without mentioning what could be bought.
export const withoutOffer = (problem: string | null) => problem && (store() ? problem.replace(/\. With Songbird.*$/, "") : problem);
