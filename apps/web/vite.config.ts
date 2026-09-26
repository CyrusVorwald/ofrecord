import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  resolve: { tsconfigPaths: true },
  plugins: [tailwindcss(), tanstackStart(), viteReact()],
  server: {
    proxy: {
      "/api": { target: process.env.API_URL ?? "http://localhost:3001", changeOrigin: true },
      "/auth": { target: process.env.API_URL ?? "http://localhost:3001", changeOrigin: true },
      // The emailed pages, server-rendered by the API.
      "/email": { target: process.env.API_URL ?? "http://localhost:3001", changeOrigin: true },
      // Signed upload and download URLs from the local storage adapter.
      "/storage": { target: process.env.API_URL ?? "http://localhost:3001", changeOrigin: true },
    },
  },
});
