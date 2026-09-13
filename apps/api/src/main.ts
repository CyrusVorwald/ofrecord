import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { createApp } from "./app.ts";
import { loadProfile } from "./profile.ts";

const profile = await loadProfile();
const app = createApp(profile);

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
serve({ fetch: app.fetch, port }, () => {
  console.log(`ofrecord api listening on :${port} (profile ${profile.name})`);
});
