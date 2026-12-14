/// <reference types="vite-plugin-pwa/client" />
import React from "react";
import { createRoot } from "react-dom/client";
import { registerSW } from "virtual:pwa-register";
import "@sparrow/tokens/tokens.css";
import "./styles.css";
import { App } from "./App";

// Seamless updates, no hard refresh required.
//
// The service worker auto-activates a new build (skipWaiting + clientsClaim).
// But the already-open page keeps running the OLD bundle until it reloads under
// the new worker, which is exactly why a plain refresh used to still serve the
// stale shell. So when a new worker takes control we reload the page once,
// automatically, and only at a safe moment: never while a message is being
// typed, and preferably when the tab is in the background.
if ("serviceWorker" in navigator) {
  const hadController = !!navigator.serviceWorker.controller;
  let reloaded = false;
  const reloadNow = () => {
    if (reloaded) return;
    reloaded = true;
    window.location.reload();
  };
  const isBusy = () => !!(window as unknown as { __sparrowBusy?: boolean }).__sparrowBusy;
  const reloadWhenSafe = () => {
    // Background tab or nothing being typed: refresh straight away.
    if (document.visibilityState !== "visible" || !isBusy()) { reloadNow(); return; }
    // Otherwise wait for the draft to clear or the tab to be backgrounded.
    const timer = window.setInterval(() => { if (!isBusy()) { window.clearInterval(timer); reloadNow(); } }, 2000);
    const onHide = () => {
      if (document.visibilityState === "hidden") {
        window.clearInterval(timer);
        document.removeEventListener("visibilitychange", onHide);
        reloadNow();
      }
    };
    document.addEventListener("visibilitychange", onHide);
  };
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    // Skip the very first install (clientsClaim on a page that had no worker).
    if (hadController) reloadWhenSafe();
  });
}

const updateSW = registerSW({
  immediate: true,
  onRegisteredSW(_swUrl, registration) {
    if (!registration) return;
    const check = () => { void registration.update().catch(() => {}); };
    check();                                   // check immediately on load
    setInterval(check, 60 * 1000);             // and every minute
    window.addEventListener("focus", check);   // and when the window regains focus
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") check(); });
  }
});
void updateSW;

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
