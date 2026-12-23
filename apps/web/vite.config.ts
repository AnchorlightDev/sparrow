import { defineConfig, searchForWorkspaceRoot } from "vite";
import react from "@vitejs/plugin-react-swc";
import { VitePWA } from "vite-plugin-pwa";

export default defineConfig({
  server: {
    port: 5173,
    host: true,
    allowedHosts: ["sparrowapp.au", ".sparrowapp.au", "localhost"],
    fs: { allow: [searchForWorkspaceRoot(process.cwd())] }
  },
  plugins: [
    react(),
    VitePWA({
      registerType: "autoUpdate",
      workbox: {
        importScripts: ["/push-sw.js"],
        globIgnores: ["push-sw.js"],
        globPatterns: ["**/*.{js,css,html,ico,png,svg,woff2}"],
        cleanupOutdatedCaches: true,
        clientsClaim: true,
        skipWaiting: true,
        navigateFallbackDenylist: [/^\/api/, /^\/ws/],
        runtimeCaching: [
          {
            // Never let the service worker cache or intercept API / WebSocket
            // traffic. It must always go straight to the network, otherwise a
            // stale cached response (e.g. an empty channel list) can mask the
            // live API. This is the authoritative rule and comes first.
            urlPattern: ({ url }: { url: URL }) => url.hostname.startsWith("api.") || url.hostname.startsWith("ws.") || url.pathname.startsWith("/api") || url.pathname.startsWith("/ws"),
            handler: "NetworkOnly"
          },
          {
            urlPattern: ({ request }: { request: Request }) => request.mode === "navigate",
            handler: "NetworkFirst",
            options: { cacheName: "html", networkTimeoutSeconds: 3 }
          }
        ]
      },
      manifest: {
        name: "Sparrow",
        short_name: "Sparrow",
        description: "A private home for your community. No ads, no tracking.",
        id: "/",
        scope: "/",
        lang: "en",
        categories: ["social"],
        theme_color: "#111814",
        background_color: "#111814",
        display: "standalone",
        start_url: "/",
        icons: [
          { src: "/sparrow-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
          { src: "/sparrow-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
          { src: "/sparrow-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" }
        ]
      }
    })
  ]
});
