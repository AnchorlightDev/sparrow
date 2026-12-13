/// <reference types="vite-plugin-pwa/client" />
import React from "react";
import { createRoot } from "react-dom/client";
import { registerSW } from "virtual:pwa-register";
import "@sparrow/tokens/tokens.css";
import "./styles.css";
import { App } from "./App";

// Auto-update: check for a new build on load, on focus, and every minute.
// With registerType "autoUpdate" the page reloads itself once the new version
// is ready, so users never have to hard refresh.
const updateSW = registerSW({
  immediate: true,
  onRegisteredSW(_swUrl, registration) {
    if (!registration) return;
    const check = () => registration.update().catch(() => {});
    setInterval(check, 60 * 1000);
    window.addEventListener("focus", check);
  }
});
void updateSW;

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
