import { OpenAPIHono } from "@hono/zod-openapi";
import type { Db } from "@ofrecord/db";
import { createService, type Service } from "@ofrecord/service";
import { csrf } from "hono/csrf";
import { requestId } from "hono/request-id";
import { bindAuth } from "./auth.ts";
import { apiErrorOf, errorResponse } from "./caller.ts";
import { bindEmail } from "./email.ts";
import { bindEventStream, createEventHub, type EventHub, type StreamTiming } from "./events.ts";
import { documentInfo, registerOperations } from "./openapi.ts";
import type { Profile } from "./profile.ts";
import { bindRegistry } from "./router.ts";

/** One lower-case segment; the API, health check, and web app own the rest. */
const surfacePath = /^\/[a-z][a-z0-9-]*$/;
const reservedPaths = new Set(["/api", "/healthz", "/auth", "/email", "/assets"]);

export interface AppOptions {
  profile: Profile;
  db: Db;
  /** Where the event stream listens; the profile's database URL unless a test says otherwise. */
  databaseUrl?: string;
  /** The stream's heartbeat and poll cadence; tests shorten them. */
  streamTiming?: Partial<StreamTiming>;
}

export interface App {
  app: OpenAPIHono;
  service: Service;
  hub: EventHub;
  /** Ends the notification listener; the caller ends the database pool. */
  close(): Promise<void>;
}

export function createApp({ profile, db, databaseUrl, streamTiming }: AppOptions): App {
  const app = new OpenAPIHono();
  const clock = profile.ports.clock;
  const service = createService({
    db,
    ports: profile.ports,
    clock,
    defaults: profile.defaults,
    publicUrl: profile.publicUrl,
  });
  const hub = createEventHub({
    databaseUrl: databaseUrl ?? profile.databaseUrl,
    onError: (error) => console.error("events: listener", error),
  });

  app.use(requestId());
  // Form posts from another site are refused on the API, the sign-in routes, and the emailed pages
  // (which apply the same rule in their own sub-app, so the refusal is a page); JSON calls cannot
  // be made cross-site without CORS, which this app does not grant (docs/api-surface.md, REST
  // conventions). The browser reaches the app at the public URL, so that origin is the one allowed.
  // Adapter surfaces are left out: a signed URL is its own authorization.
  const sameSite = csrf({ origin: new URL(profile.publicUrl).origin });
  app.use("/api/*", sameSite);
  app.use("/auth/*", sameSite);
  app.onError((error, c) => {
    const failure = apiErrorOf(error);
    if (failure.status >= 500) console.error(c.get("requestId"), error);
    return errorResponse(c, failure);
  });

  // Surfaces an adapter serves itself, such as the local storage adapter's signed URLs. They sit
  // outside /api so every API route still comes from the registry, and never on a reserved path.
  for (const surface of profile.http) {
    if (!surfacePath.test(surface.path) || reservedPaths.has(surface.path)) {
      throw new Error(`Adapter surface path ${surface.path} is not allowed.`);
    }
    app.all(`${surface.path}/*`, (c) => surface.fetch(c.req.raw));
  }

  app.get("/healthz", (c) =>
    c.json({ ok: true, profile: profile.name, at: clock.now().toISOString() }),
  );
  bindAuth(app, {
    db,
    clock,
    ports: profile.ports,
    publicUrl: profile.publicUrl,
    defaultOrganizationSlug: profile.defaultOrganizationSlug,
  });
  bindEmail(app, { db, clock, service, publicUrl: profile.publicUrl });
  bindEventStream(app, { db, clock, hub, ...(streamTiming ? { timing: streamTiming } : {}) });
  bindRegistry(app, service, { db, clock });
  registerOperations(app, service.registry.definitions());
  app.doc31("/api/v1/openapi.json", documentInfo);

  return { app, service, hub, close: () => hub.close() };
}
