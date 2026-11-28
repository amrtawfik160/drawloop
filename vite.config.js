import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { excalidrawPatch } from "./web/patch-excalidraw.js";

export default defineConfig({
  root: "web",
  plugins: [react(), excalidrawPatch()],
  define: { "process.env.IS_PREACT": JSON.stringify("false") },
  build: { outDir: "../dist/web", emptyOutDir: true, chunkSizeWarningLimit: 4000 },
  server: {
    proxy: {
      "/api": "http://127.0.0.1:4747",
      "/attachments": "http://127.0.0.1:4747",
      "/ws": { target: "ws://127.0.0.1:4747", ws: true },
    },
  },
});
