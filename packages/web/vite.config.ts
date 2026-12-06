import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  esbuild: {
    // Supply-chain hygiene: no console/debugger output in production code
    // (there are none in src — keep it that way).
    drop: ["console", "debugger"],
  },
  build: {
    // No source maps in shipped bundles.
    sourcemap: false,
  },
  server: {
    port: 5173,
    proxy: {
      "/api": "http://127.0.0.1:8420",
      "/ws": { target: "ws://127.0.0.1:8420", ws: true },
    },
  },
});
