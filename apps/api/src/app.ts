import { type Db, poolReadiness } from "@ofrecord/db";
import { API_BODY_LIMIT, FORM_BODY_LIMIT } from "@ofrecord/schemas/limits";
import { fileSizeText, type Service } from "@ofrecord/service";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { except } from "hono/combine";
import { csrf } from "hono/csrf";
import { requestId } from "hono/request-id";
import { accessLog } from "./access-log.ts";
import { apiVersion } from "./api-version.ts";
import { appTokenOf } from "./app-caller.ts";
import { bindAssistantStream } from "./assistant-stream.ts";
import { bindAuth } from "./auth.ts";
import { apiErrorOf, errorResponse, logFailure } from "./caller.ts";
import { bindChat } from "./chat.ts";
import type { ClockState } from "./clock.ts";
import { compress } from "./compress.ts";
import { bindDeliveryReports, DELIVERY_REPORTS_PATH } from "./delivery-reports.ts";
import { bindDevClock } from "./dev-clock.ts";
import { bindEmail } from "./email.ts";
import {
  bindEventStream,
  createEventHub,
  type EventHub,
  type EventHubOptions,
  type StreamTiming,
  spareClients,
  streamReadsAtOnce,
} from "./events.ts";
import { bindMcp } from "./mcp/http.ts";
import { bindMeetingPlatforms } from "./meeting-platforms.ts";
import { bindOAuth } from "./oauth.ts";
import { openApiDocument } from "./openapi.ts";
import { servedDocument } from "./openapi-served.ts";
import { pageHeaders } from "./pages.ts";
import {
  type Profile,
  SLACK_ACTIONS_PATH,
  SLACK_EVENTS_PATH,
  serviceFor,
  TEAMS_MESSAGES_PATH,
} from "./profile.ts";
import { API_BASE, bindRegistry } from "./router.ts";
import { type SignOutTarget, signOutTarget } from "./sign-out.ts";
import { bindSignUp } from "./sign-up.ts";
import { TEAMS_TAB_PATH } from "./teams-app.ts";
import { bindVerify, VERIFY_PATH } from "./verify.ts";
import { WEB_APP_PATHS } from "./web-app.ts";

/** One lower-case segment; the paths the app binds and the web app's own files are refused. */
const surfacePath = /^\/[a-z][a-z0-9-]*$/;

export interface AppOptions {
  profile: Profile;
  db: Db;
  /** Where the event stream listens; the profile's database URL unless a test says otherwise. */
  databaseUrl?: string;
  /** The stream's heartbeat and poll cadence; tests shorten them. */
  streamTiming?: Partial<StreamTiming>;
  /**
   * The streams' share of the pool and whether they may borrow its idle clients; from the pool
   * unless a test says otherwise.
   */
  streamShare?: { readsAtOnce: number; spare?: () => number };
  /** How often the event listener checks its connection; tests shorten it. */
  listen?: EventHubOptions["listen"];
  /** Where each request's access log line goes (access-log.ts); none writes none, as tests. */
  accessLog?: (line: string) => void;
  /** The pool `/readyz` asks, and how the server's clock last compared with the database's. */
  readiness?: { pool: Parameters<typeof poolReadiness>[0]; clock: () => ClockState };
}

/** The browser features every response grants: none of the device, payment, or tracking ones. */
export const PERMISSIONS_POLICY = [
  "accelerometer",
  "browsing-topics",
  "camera",
  "display-capture",
  "geolocation",
  "gyroscope",
  "hid",
  "magnetometer",
  "microphone",
  "midi",
  "payment",
  "serial",
  "usb",
]
  .map((feature) => `${feature}=()`)
  .join(", ");

/** How long `/readyz` waits for the database before it calls the process not ready. */
const READY_DEADLINE_MS = 2_000;

export interface App {
  app: Hono;
  service: Service;
  hub: EventHub;
  /**
   * The first path segment of everything the process serves itself, routes and adapter surfaces,
   * which the web app never sends to sign-in.
   */
  serverPaths: readonly string[];
  /**
   * Where a sign-out form's post may end, read once from the identity provider: the emailed pages
   * use it, and the web app's pages are given the same one rather than read it a second time.
   */
  signOutTarget: SignOutTarget;
  /**
   * The process has begun to stop: `/readyz` answers 503 `draining` from now on, for a load
   * balancer that health-checks it to stop sending new requests (quality api A-5).
   */
  drain(): void;
  /**
   * Ends the long-lived responses: the assistant's running turns (each heard ending with the
   * restarting error, and kept as stopped), MCP's sessions, and the event streams with their
   * notification listener. The caller ends the database pool.
   */
  close(): Promise<void>;
}

export function createApp(options: AppOptions): App {
  const { profile, db, databaseUrl, streamTiming, readiness } = options;
  const app = new Hono();
  const clock = profile.ports.clock;
  const service = serviceFor(profile, db);
  const hub = createEventHub({
    databaseUrl: databaseUrl ?? profile.databaseUrl,
    onError: (error) => console.error("events: listener", error),
    listen: options.listen,
  });
  let draining = false;

  // A request id of this process's own making: one a client sends is never adopted, so log lines
  // keyed on it cannot collide.
  app.use(requestId({ headerName: "" }));
  if (options.accessLog) app.use(accessLog(options.accessLog));
  // Every response carries these, the surfaces' own headers on top (pages.ts, web-app.ts).
  // `same-origin` keeps a secret path out of other sites' logs and still lets a browser without
  // Fetch Metadata send the Origin a same-origin form post needs to pass the origin check.
  // No page uses a device or payment feature, so none is granted to it or to anything it frames,
  // and no other site may load a response as its own image, script, or frame source (OWASP's
  // secure headers; docs/security.md).
  app.use(async (c, next) => {
    await next();
    c.header("X-Request-Id", c.get("requestId"));
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Referrer-Policy", "same-origin");
    c.header("Permissions-Policy", PERMISSIONS_POLICY);
    c.header("Cross-Origin-Resource-Policy", "same-origin");
    // A stream tells every proxy between not to compress or buffer it, as the MCP SDK's streams do:
    // a CDN's dynamic compression or nginx's proxy buffering would hold its events back (runtime R4-2).
    if (c.res.headers.get("content-type")?.startsWith("text/event-stream")) {
      c.header("Cache-Control", "no-cache, no-transform");
      c.header("X-Accel-Buffering", "no");
    }
  });
  // A browser's request another site started is refused before anything reads who sent it
  // (Fetch Metadata, web.dev's resource isolation policy; runtime audit R4-4): the web session's Lax
  // cookie rides a cross-site navigation, and the Teams tab's partitioned cookie any request another
  // frame in Teams makes, so a search's answer size or timing would otherwise leak to that site.
  // `/api` is never a navigation target from elsewhere and no sibling host calls it, so navigations
  // and same-site requests are refused too. A request with no Sec-Fetch-Site (a program, a server,
  // an old browser) and one the person typed (`none`) pass.
  app.use("/api/*", async (c, next) => {
    const site = c.req.header("sec-fetch-site");
    if (site === undefined || site === "same-origin" || site === "none") return next();
    return errorResponse(c, {
      status: 403,
      code: "forbidden",
      message: "Requests from other sites are refused.",
    });
  });
  app.use(
    "/api/*",
    apiVersion(profile.release, async (c) => (await appTokenOf(c, service))?.app.apiVersion),
  );
  // Compressed for a browser that accepts it: the API and the sign-in and emailed pages. Not the web
  // app's built files, which the build compresses once (web-app.ts), nor its rendered pages, whose
  // streamed chunks a compressor would hold back, nor an adapter's surface, whose downloads go out
  // as stored. Hono's list of compressible types leaves out `text/event-stream`, so this process
  // never compresses a stream, and the stream's own headers tell intermediaries not to either.
  for (const path of ["/api/*", "/auth/*", "/email/*", "/chat/connect/*", VERIFY_PATH])
    app.use(path, compress());
  for (const path of ["/auth/*", "/email/*", "/chat/connect/*", "/oauth/authorize", VERIFY_PATH])
    app.use(path, pageHeaders);
  // The emailed pages may carry the sign-out form, whose post ends at the identity provider.
  const signingOutTo = signOutTarget(profile.ports.identity, profile.publicUrl);
  app.use("/email/*", async (c, next) => {
    c.set("signOutTarget", signingOutTo.current());
    await next();
  });
  // Form posts from another site are refused, and bodies limited, on every path but these: an
  // adapter's surface, where a signed URL is its own authorization, and the emailed pages, which
  // apply the same origin check and their own limits in their sub-app so a refusal is a page. JSON
  // calls cannot be made cross-site without CORS, which this app does not grant
  // (docs/api-surface.md, REST conventions). The browser reaches the app at the public URL, so
  // that origin is the one allowed.
  // The mail provider's reports are proven by the adapter, not by an origin, and limit their own size.
  // An MCP client and the OAuth endpoints it calls are programs, not pages: they answer to a
  // bearer token, a code bound to PKCE, or nothing they could forge, never to a cookie, so no origin
  // check applies; MCP refuses another site's page by its own Origin check (mcp/http.ts).
  const programs = ["/mcp", "/mcp/*", "/oauth/token", "/oauth/register", "/oauth/revoke"];
  // A chat platform's endpoint is proven by the adapter's signature or token check, and limits its own size.
  const own = [
    ...profile.http.map((surface) => `${surface.path}/*`),
    // Graph's notifications are proven by the secret each carries back, and limit their own size.
    "/platforms/teams/*",
    "/email/*",
    DELIVERY_REPORTS_PATH,
    SLACK_ACTIONS_PATH,
    SLACK_EVENTS_PATH,
    TEAMS_MESSAGES_PATH,
    // A package.json posted to be checked is hashed and forgotten, changing nothing, and the check
    // limits its own size (verify.ts, CMP-10).
    VERIFY_PATH,
    ...programs,
  ];
  const sameSite = csrf({ origin: new URL(profile.publicUrl).origin });
  app.use(except(own, sameSite));
  // After the origin check, so a cross-site post is refused as that whatever its size.
  const limit = (maxSize: number) =>
    bodyLimit({
      maxSize,
      onError: (c) =>
        errorResponse(c, {
          status: 413,
          code: "too_large",
          message: `The request is larger than ${fileSizeText(maxSize)}.`,
        }),
    });
  for (const path of ["/api/*", ...programs]) app.use(path, limit(API_BODY_LIMIT));
  app.use(except([...own, "/api/*"], limit(FORM_BODY_LIMIT)));
  app.onError((error, c) => {
    const failure = apiErrorOf(error);
    logFailure(String(c.get("requestId")), error);
    // A wait the service knows (a limit's window, a busy database, a provider's own Retry-After)
    // is sent as Retry-After by errorResponse (RFC 9110, 10.2.3); a wait it does not know is not guessed.
    return errorResponse(c, failure);
  });

  // Liveness: the process answers. The web app's online probe asks it, so it touches nothing else.
  app.get("/healthz", (c) =>
    c.json({ ok: true, profile: profile.name, at: clock.now().toISOString() }),
  );
  // Readiness (docs/deployment-profiles.md, Database pool): whether the database answers within
  // the deadline through this process's own pool, so a load balancer stops sending to a process
  // whose every client waits behind one lock, which /healthz alone never noticed (X-S3).
  if (readiness)
    app.get("/readyz", async (c) => {
      // A stopping process says so before anything else: it is not to be sent new work.
      if (draining) return c.json({ ready: false, draining: true }, 503);
      const pool = await poolReadiness(readiness.pool, READY_DEADLINE_MS);
      const ready = pool.database === "ok";
      const clockNow = readiness.clock();
      return c.json(
        {
          ready,
          database: pool.database,
          database_ms: pool.ms,
          waiting: pool.waiting,
          clock_offset_ms: clockNow.offsetMs,
        },
        ready ? 200 : 503,
      );
    });
  if (profile.devClock) bindDevClock(app, profile.clock);
  const signedUp = bindSignUp(app, {
    service,
    clock,
    ports: profile.ports,
    publicUrl: profile.publicUrl,
    signUp: profile.signUp,
  });
  bindAuth(app, {
    service,
    clock,
    ports: profile.ports,
    publicUrl: profile.publicUrl,
    defaultOrganizationSlug: profile.defaultOrganizationSlug,
    ...(profile.signUp.offered ? { signedUp } : {}),
  });
  bindEmail(app, {
    service,
    sameSite,
    kms: profile.ports.kms,
    publicUrl: profile.publicUrl,
  });
  bindChat(app, {
    service,
    chat: profile.ports.chat,
    defaultOrganizationSlug: profile.defaultOrganizationSlug,
    teamsApp: profile.teamsApp,
    publicUrl: profile.publicUrl,
  });
  bindDeliveryReports(app, { service, email: profile.ports.email });
  bindMeetingPlatforms(app, { service, publicUrl: profile.publicUrl });
  bindVerify(app, { service });
  bindEventStream(app, {
    service,
    publicUrl: profile.publicUrl,
    clock,
    hub,
    ...(streamTiming ? { timing: streamTiming } : {}),
    share: options.streamShare ?? {
      readsAtOnce: streamReadsAtOnce(profile.databasePoolMax),
      spare: () => spareClients(db.$client),
    },
  });
  const turns = bindAssistantStream(app, service, profile.publicUrl);
  bindOAuth(app, {
    service,
    publicUrl: profile.publicUrl,
    metadataDocuments: profile.defaults.oauth_metadata_documents,
  });
  const mcp = bindMcp(app, {
    service,
    publicUrl: profile.publicUrl,
    release: profile.release,
    enabled: profile.defaults.mcp_enabled,
    judgements: profile.defaults.mcp_tier4_enabled,
  });
  bindRegistry(app, service, profile.publicUrl);
  app.get(
    `${API_BASE}/openapi.json`,
    servedDocument(() => openApiDocument(service.registry.definitions())),
  );
  // Anything else under /api answers the error shape; it never falls through to the web app's HTML
  // (docs/api-surface.md): a method no route binds on a known path is 405 with the methods it takes
  // in `Allow` (RFC 9110, 15.5.6), and an unknown path 404.
  const allowedOn = methodsByPath(app.routes);
  app.all("/api/*", (c) => {
    const allow = allowedOn(c.req.path);
    if (allow.length) {
      c.header("Allow", allow.join(", "));
      return errorResponse(c, {
        status: 405,
        code: "method_not_allowed",
        message: `This address takes ${listed(allow)}.`,
      });
    }
    return errorResponse(c, {
      status: 404,
      code: "not_found",
      message: "There is nothing at this address.",
    });
  });

  // Surfaces an adapter serves itself, such as the local storage adapter's signed URLs, outside
  // /api, on no path the app binds: read from the routes bound above, so the list never drifts from
  // them (quality api A-18), and on none of the web app's own.
  const bound = firstSegments(app.routes);
  for (const surface of profile.http) {
    // The Teams tab's page is the web app's too, though it goes to no sign-in from there.
    const webApp = [...WEB_APP_PATHS, TEAMS_TAB_PATH];
    const taken = bound.includes(surface.path) || webApp.includes(surface.path);
    if (!surfacePath.test(surface.path) || taken) {
      throw new Error(`Adapter surface path ${surface.path} is not allowed.`);
    }
    app.all(`${surface.path}/*`, (c) => surface.fetch(c.req.raw));
  }

  return {
    app,
    service,
    hub,
    serverPaths: [...bound, ...profile.http.map((surface) => surface.path)],
    signOutTarget: signingOutTo,
    drain: () => {
      draining = true;
    },
    close: async () => {
      await turns.close();
      await mcp.close();
      await hub.close();
    },
  };
}

/** The first segment of each path a route or middleware binds, such as `/api` or `/platforms`. */
function firstSegments(routes: readonly { path: string }[]): string[] {
  const segments = routes.map((r) => /^\/[^/*:]+/.exec(r.path)?.[0]).filter((s) => s !== undefined);
  return [...new Set(segments)];
}

/**
 * The methods each path under `/api` takes, from the routes bound so far, HEAD beside GET as Hono
 * answers it; a path parameter matches one segment.
 */
function methodsByPath(routes: readonly { method: string; path: string }[]) {
  const bound = routes
    .filter((r) => r.path.startsWith("/api/") && r.method !== "ALL" && !r.path.includes("*"))
    .map((r) => ({
      method: r.method,
      pattern: new RegExp(`^${r.path.replace(/:[^/]+/g, "[^/]+")}$`),
    }));
  return (path: string): string[] => {
    const methods = new Set(bound.filter((r) => r.pattern.test(path)).map((r) => r.method));
    if (methods.has("GET")) methods.add("HEAD");
    return [...methods].sort();
  };
}

/** "GET or HEAD", "GET, HEAD, or POST". */
const listed = (methods: readonly string[]) =>
  methods.length > 2
    ? `${methods.slice(0, -1).join(", ")}, or ${methods.at(-1)}`
    : methods.join(" or ");
