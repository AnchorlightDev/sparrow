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
      manifest: {
        name: "Sparrow",
        short_name: "Sparrow",
        description: "Every voice matters.",
        theme_color: "#0B1220",
        background_color: "#0B1220",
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
