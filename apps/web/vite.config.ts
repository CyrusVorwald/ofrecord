import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import { defineConfig } from "vite";
import { shared } from "./vite.shared.ts";

const api = { target: process.env.API_URL ?? "http://localhost:3001", changeOrigin: true };

export default defineConfig({
  ...shared,
  // Start's plugin comes before React's.
  plugins: [tanstackStart(), ...shared.plugins],
  server: { proxy: { "/api": api, "/auth": api, "/email": api, "/storage": api } },
});
