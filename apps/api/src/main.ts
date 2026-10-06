import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { serve } from "@hono/node-server";
import { createDb } from "@ofrecord/db";
import { createApp } from "./app.ts";
import { loadProfile } from "./profile.ts";
import { mountWebApp, type StartEntry } from "./web-app.ts";

const profile = await loadProfile();
const { db, pool } = createDb(profile.databaseUrl);
const { app, service, close } = createApp({ profile, db });
// One production process (docs/client-architecture.md, Server): the API, the event stream, the
// jobs worker (whose built-in kinds include sending the emailed notices), the emailed pages, and
// the built web app.
const worker = service.worker({ onError: (where, error) => console.error(where, error) });
worker.start();

// In production the same process serves the built web app: static assets first, then the Start server
// entry for every remaining request, both with the web app's headers (web-app.ts). In development the
// web app runs under Vite and proxies /api here.
if (process.env.NODE_ENV === "production") {
  const webDist = resolve(process.env.WEB_DIST || resolve(import.meta.dirname, "../../web/dist"));
  const { default: start } = (await import(pathToFileURL(`${webDist}/server/server.js`).href)) as {
    default: StartEntry;
  };
  mountWebApp(app, {
    root: `${webDist}/client`,
    start,
    service,
    publicUrl: profile.publicUrl,
    serverPaths: profile.http.map((surface) => surface.path),
  });
}

// PORT, as a host or CI sets it, wins over API_PORT, the checkout's slot in .env.
const port = Number(process.env.PORT || process.env.API_PORT || 3001);
const server = serve({ fetch: app.fetch, port }, () => {
  console.log(`ofrecord api listening on :${port} (profile ${profile.name})`);
});
// Node closes an idle socket after 5 s, racing a client or load balancer that reuses it (a reset
// request); outlast the common 60 s idle timeout instead.
if ("keepAliveTimeout" in server) {
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;
}

// One shutdown, however many signals arrive: a SIGINT after a SIGTERM finds it under way.
let stopping = false;
const shutdown = async () => {
  if (stopping) return;
  stopping = true;
  try {
    server.close();
    await worker.stop();
    await profile.ports.pdfRenderer.close();
    await close();
    await pool.end();
  } catch (error) {
    console.error("shutdown", error);
    process.exit(1);
  }
  process.exit(0);
};
for (const signal of ["SIGTERM", "SIGINT"]) process.once(signal, () => void shutdown());
