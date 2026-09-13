import { OpenAPIHono } from "@hono/zod-openapi";
import { listOperations } from "@ofrecord/service";
import { eventsStream } from "./events.ts";
import type { Profile } from "./profile.ts";

/** One lower-case segment; the API, health check, and web app own the rest. */
const surfacePath = /^\/[a-z][a-z0-9-]*$/;
const reservedPaths = new Set(["/api", "/healthz", "/auth", "/assets"]);

export function createApp(profile: Profile) {
  const app = new OpenAPIHono();

  // Surfaces an adapter serves itself, such as the local storage adapter's signed URLs. They sit
  // outside /api so every API route still comes from the registry, and never on a reserved path.
  for (const surface of profile.http) {
    if (!surfacePath.test(surface.path) || reservedPaths.has(surface.path)) {
      throw new Error(`Adapter surface path ${surface.path} is not allowed.`);
    }
    app.all(`${surface.path}/*`, (c) => surface.fetch(c.req.raw));
  }

  app.get("/healthz", (c) =>
    c.json({ ok: true, profile: profile.name, at: profile.ports.clock.now().toISOString() }),
  );
  app.get("/api/v1/events/stream", eventsStream);
  app.get("/api/v1/operations", (c) =>
    c.json(listOperations().map((o) => ({ name: o.name, tier: o.tier, phase: o.phase }))),
  );
  app.doc("/api/v1/openapi.json", {
    openapi: "3.1.0",
    info: { title: "OfRecord API", version: "1" },
  });

  return app;
}
