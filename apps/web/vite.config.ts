import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import { defineConfig } from "vite";
import { shared } from "./vite.shared.ts";

// The repository's .env, as the API reads it, so the checkout's slot sets both ports.
const envFile = fileURLToPath(new URL("../../.env", import.meta.url));
if (existsSync(envFile)) process.loadEnvFile(envFile);

const api = {
  target: process.env.API_URL ?? `http://localhost:${process.env.API_PORT ?? 3001}`,
  changeOrigin: true,
};

export default defineConfig({
  ...shared,
  // Start's plugin comes before React's.
  plugins: [tanstackStart(), ...shared.plugins],
  // Licence comments stay in the built client, as the MIT licence of the code it ports requires.
  // The manifest says what each route loads first, which tools/check-client.ts holds to its budget
  // and keeps zod out of (owner, 24 October); it deletes the manifest once read. It measures Brotli
  // itself, so the build reports no compressed size.
  build: {
    manifest: true,
    reportCompressedSize: false,
    rolldownOptions: { output: { comments: { legal: true } } },
  },
  server: {
    port: Number(process.env.WEB_PORT ?? 3000),
    strictPort: true,
    proxy: {
      // The capture socket (apps/api/src/capture.ts) upgrades under /api.
      "/api": { ...api, ws: true },
      "/auth": api,
      "/email": api,
      "/storage": api,
      "/chat": api,
      // A provider's return when a person connects their own mailbox (slice K2).
      "/accounts": api,
      // An administrator connecting the organization's Microsoft tenant (static review SB-1).
      "/microsoft": api,
      "/fake-teams": api,
      "/fake-slack": api,
      // The public check of an audit package's hash (apps/api/src/verify.ts).
      "/verify": api,
      // The connectivity probe asks the API's own health (src/lib/online.ts).
      "/healthz": api,
    },
  },
});
