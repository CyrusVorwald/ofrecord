import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { serve } from "@hono/node-server";
import { createDb, databaseTime, searchScanNote } from "@ofrecord/db";
import { createApp } from "./app.ts";
import { logFailure } from "./caller.ts";
import { captureServer } from "./capture.ts";
import { watchClock } from "./clock.ts";
import { loadProfile } from "./profile.ts";
import { signOutTarget } from "./sign-out.ts";
import { mountWebApp, type StartEntry } from "./web-app.ts";

const profile = await loadProfile();
const { db, pool } = createDb(profile.databaseUrl, { max: profile.databasePoolMax });
// The record's times are the database's (clock.ts), checked before the first request is served.
const clockWatch = watchClock(profile.clock, () => databaseTime(pool));
await clockWatch.ready;
// Search scans rows under row security unless an administrator marked its text match leakproof.
const searchNote = await searchScanNote(pool).catch(() => null);
if (searchNote) console.log(searchNote);
const { app, service, close } = createApp({
  profile,
  db,
  accessLog: (line) => console.log(line),
  readiness: { pool, clock: clockWatch.state },
});
// One production process (docs/client-architecture.md, Server): the API, the event stream, the
// jobs worker (whose built-in kinds include sending the emailed notices), the emailed pages, and
// the built web app.
const worker = service.worker({ onError: (where, error) => logFailure(where, error) });
worker.start();

// In production the same process serves the built web app: static assets first, then the Start server
// entry for every remaining request, both with the web app's headers (web-app.ts). In development the
// web app runs under Vite and proxies the server's own paths here: /api, /auth, /email, and the
// adapters' surfaces.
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
    ...(profile.teamsApp ? { teamsFrames: profile.teamsApp.frameAncestors } : {}),
    signOutTarget: signOutTarget(profile.ports.identity, profile.publicUrl),
  });
}

// PORT, as a host or CI sets it, wins over API_PORT, the checkout's slot in .env.
const port = Number(process.env.PORT || process.env.API_PORT || 3001);
const server = serve({ fetch: app.fetch, port }, () => {
  console.log(`ofrecord api listening on :${port} (profile ${profile.name})`);
});
// Meeting capture streams over a WebSocket on the same port (capture.ts); any other upgrade is refused.
const capture = captureServer(service, new URL(profile.publicUrl).origin);
server.on("upgrade", (request, socket, head) => {
  if (!capture.upgrade(request, socket, head)) socket.destroy();
});
// Node closes an idle socket after 5 s, racing a client or load balancer that reuses it (a reset
// request); outlast the common 60 s idle timeout instead.
if ("keepAliveTimeout" in server) {
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;
}

// One shutdown, however many signals arrive: a SIGINT after a SIGTERM finds it under way. The
// event streams end first, so the server's close waits on no open stream, and a shutdown not done
// in ten seconds exits anyway.
let stopping = false;
const shutdown = async () => {
  if (stopping) return;
  stopping = true;
  setTimeout(() => process.exit(1), 10_000).unref();
  try {
    // Capture streams write what they hold and close first, so no final segment is lost.
    capture.close();
    await service.capture.close();
    await close();
    await new Promise<void>((done, failed) =>
      server.close((error) => (error ? failed(error) : done())),
    );
    await worker.stop();
    clockWatch.stop();
    await profile.ports.pdfRenderer.close();
    await pool.end();
  } catch (error) {
    console.error("shutdown", error);
    process.exit(1);
  }
  process.exit(0);
};
for (const signal of ["SIGTERM", "SIGINT"]) process.once(signal, () => void shutdown());
