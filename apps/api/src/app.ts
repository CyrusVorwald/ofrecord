import { OpenAPIHono } from "@hono/zod-openapi";
import { listOperations } from "@ofrecord/service";
import { eventsStream } from "./events.ts";
import type { Profile } from "./profile.ts";

export function createApp(profile: Profile) {
  const app = new OpenAPIHono();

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
