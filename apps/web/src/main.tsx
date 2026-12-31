/// <reference types="vite-plugin-pwa/client" />
import React from "react";
import { createRoot } from "react-dom/client";
import { registerSW } from "virtual:pwa-register";
import "@sparrow/tokens/tokens.css";
import "./styles.css";
import { App } from "./App";
import { fadeOutWhenClosed } from "./motion";
import { backClosesWindows } from "./back";
import { setUpApp } from "./native";
import { store } from "./store";

// Seamless updates, no hard refresh required.
//
// The service worker auto-activates a new build (skipWaiting + clientsClaim).
// But the already-open page keeps running the OLD bundle until it reloads under
// the new worker, which is exactly why a plain refresh used to still serve the
// stale shell. So when a new worker takes control we reload the page once,
// automatically, and only at a safe moment: never while a message is being
// typed. Switching to another app does not make it safe: people do that to copy
// a sign-in code or some text, and a reload would lose what they were doing.
if ("serviceWorker" in navigator) {
  const hadController = !!navigator.serviceWorker.controller;
  let reloaded = false;
  const reloadNow = () => {
    if (reloaded) return;
    reloaded = true;
    window.location.reload();
  };
  const isBusy = () => !!(window as unknown as { __sparrowBusy?: boolean }).__sparrowBusy || !!document.querySelector(".modal-backdrop:not([data-leaving]) .modal, .edit-box, .auth-card");
  const reloadWhenSafe = () => {
    if (!isBusy()) { reloadNow(); return; }
    const timer = window.setInterval(() => { if (!isBusy()) { window.clearInterval(timer); reloadNow(); } }, 2000);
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

setUpApp();
store(); // the signs are only there when the app opens
backClosesWindows(document.getElementById("root")!); // before the app, so it hears about going back first
fadeOutWhenClosed(document.getElementById("root")!);
createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
