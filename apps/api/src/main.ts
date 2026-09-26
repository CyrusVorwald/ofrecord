import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { createDb } from "@ofrecord/db";
import { createApp } from "./app.ts";
import { loadProfile } from "./profile.ts";

const profile = await loadProfile();
const { db, pool } = createDb(profile.databaseUrl);
const { app, service, close } = createApp({ profile, db });
// One production process (docs/client-architecture.md, Server): the API, the event stream, the
// jobs worker (whose built-in kinds include sending the emailed notices), the emailed pages, and
// the built web app.
const worker = service.worker();
worker.start();

// In production the same process serves the built web app: static assets first, then the Start server
// entry for every remaining request. In development the web app runs under Vite and proxies /api here.
if (process.env.NODE_ENV === "production") {
  const webDist = resolve(process.env.WEB_DIST ?? resolve(import.meta.dirname, "../../web/dist"));
  app.use("/*", serveStatic({ root: `${webDist}/client` }));
  const { default: start } = (await import(pathToFileURL(`${webDist}/server/server.js`).href)) as {
    default: { fetch: (request: Request) => Promise<Response> };
  };
  app.all("/*", (c) => start.fetch(c.req.raw));
}

const port = Number(process.env.PORT ?? 3001);
const server = serve({ fetch: app.fetch, port }, () => {
  console.log(`ofrecord api listening on :${port} (profile ${profile.name})`);
});

const shutdown = async () => {
  server.close();
  await worker.stop();
  await profile.ports.pdfRenderer.close();
  await close();
  await pool.end();
  process.exit(0);
};
process.on("SIGTERM", () => void shutdown());
process.on("SIGINT", () => void shutdown());
