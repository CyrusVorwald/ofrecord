import { randomBytes } from "node:crypto";
import { serveStatic } from "@hono/node-server/serve-static";
import { NONCE_HEADER } from "@ofrecord/schemas/http";
import type { Context, Env, Hono } from "hono";
import { safeReturnTo } from "./auth.ts";
import { type CallerDeps, callerFrom } from "./caller.ts";
import { type SignOutTarget, signOutFormAction } from "./sign-out.ts";
import { TEAMS_TAB_PATH } from "./teams-app.ts";

/** The Start server entry: `dist/server/server.js`'s default export, or a fake in a test. */
export interface StartEntry {
  fetch(request: Request): Response | Promise<Response>;
}

/** The paths the built web app serves its own files under, which no adapter surface may take. */
export const WEB_APP_PATHS: readonly string[] = ["/assets"];

interface WebAppOptions {
  /** The built client directory, `dist/client`. */
  root: string;
  start: StartEntry;
  service: CallerDeps["service"];
  publicUrl: string;
  /** The first segments of the paths the process serves itself, its routes and adapter surfaces. */
  serverPaths?: readonly string[];
  /**
   * The Teams clients that may frame OfRecord's tab page (`/teams`), where the profile selects
   * Teams (ADR 0014, Boundary installs); every other page is framed by no one.
   */
  teamsFrames?: readonly string[];
  /** Where the sign-out form's post ends (sign-out.ts), which a page's `form-action` allows. */
  signOutTarget?: SignOutTarget;
}

/** Where `@microsoft/teams-js` reads its valid domains (`validDomains.json`), in every cloud. */
const TEAMS_SDK_ORIGIN = "https://res.cdn.office.net";

/**
 * The web app's policy: everything from its own origin, inline styles (React and the component
 * library set style attributes; DECISIONS.md, "Inline styles"), WebAssembly compiled from its own
 * files, and workers from its own files or blobs. Forms post to the app, and to the identity
 * provider's origin, where sign-out ends (`signOutTarget`), or anywhere while that cannot be read.
 * Without a nonce it is the policy for a static file, which a worker takes as its own.
 */
export function webAppPolicy(
  nonce?: string,
  frameAncestors?: readonly string[],
  signOutTo?: string | null,
): string {
  const script = ["'self'", ...(nonce ? [`'nonce-${nonce}'`] : []), "'wasm-unsafe-eval'"];
  // Framed by Teams, the tab's SDK fetches its list of Teams origins from its own CDN, the one
  // address `@microsoft/teams-js` names for every cloud (exploratory X-S10); nowhere else may.
  const connect = ["'self'", ...(frameAncestors?.length ? [TEAMS_SDK_ORIGIN] : [])];
  const formAction = signOutFormAction(signOutTo);
  return [
    "default-src 'self'",
    `script-src ${script.join(" ")}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' blob: data:",
    "font-src 'self' data:",
    `connect-src ${connect.join(" ")}`,
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'none'",
    "frame-src 'none'",
    `frame-ancestors ${frameAncestors?.length ? frameAncestors.join(" ") : "'none'"}`,
    ...(formAction ? [formAction] : []),
  ].join("; ");
}

/**
 * What every web app response adds to every response's headers (app.ts): its policy, and a window
 * of its own that no page it opens can reach.
 */
function webHeaders(headers: Headers, policy: string): void {
  headers.set("Content-Security-Policy", policy);
  headers.set("Cross-Origin-Opener-Policy", "same-origin");
}

/** 128 random bits, base64, fresh for every response. */
const mintNonce = () => randomBytes(16).toString("base64");

/** Vite names every file under /assets by its content hash, so a cached copy is never stale. */
const IMMUTABLE = "public, max-age=31536000, immutable";

/**
 * The built web app as the production process serves it (docs/client-architecture.md, Server): its
 * static files, then the TanStack Start server entry for every other request, each sent with one
 * set of headers. HTML carries a Content Security Policy with a nonce minted per response; the
 * nonce reaches the renderer in `NONCE_HEADER` (`@ofrecord/schemas/http`), which Start puts on every
 * inline script it writes. A page request without a session goes to sign-in first, with its path to
 * come back to; a request to a path the server owns never does.
 */
export function mountWebApp(app: Hono<Env>, options: WebAppOptions): void {
  const staticPolicy = webAppPolicy();
  const serverPaths = [...WEB_APP_PATHS, ...(options.serverPaths ?? [])];
  // A built file with a Brotli or gzip copy beside it (tools/precompress.ts) goes out as that copy
  // to a browser that accepts it.
  const serveFile = serveStatic({ root: options.root, precompressed: true });

  app.use("/*", async (c, next) => {
    if (c.req.method !== "GET" && c.req.method !== "HEAD") return next();
    let missing = false;
    const found = await serveFile(c, async () => {
      missing = true;
    });
    if (missing || !(found instanceof Response)) return next();
    webHeaders(found.headers, staticPolicy);
    const asset = c.req.path.startsWith("/assets/");
    found.headers.set("Cache-Control", asset ? IMMUTABLE : "no-cache");
    if (asset) found.headers.set("Vary", "Accept-Encoding");
    return found;
  });

  app.all("/*", async (c) => {
    // The tab signs in through Teams itself, inside Teams' frame, so it never goes to sign-in.
    const tab = c.req.path === TEAMS_TAB_PATH;
    if (!tab && isPageRequest(c, serverPaths) && !(await callerFrom(c, options))) {
      const redirect = c.redirect(signInFor(c, options.publicUrl), 302);
      webHeaders(redirect.headers, staticPolicy);
      return redirect;
    }
    const nonce = mintNonce();
    // Set, not appended: a nonce the client sent is replaced, so only this process chooses it.
    const headers = new Headers(c.req.raw.headers);
    headers.set(NONCE_HEADER, nonce);
    const rendered = await options.start.fetch(new Request(c.req.raw, { headers }));
    const response = new Response(rendered.body, rendered);
    const signOutTo = options.signOutTarget?.current();
    const frames = tab ? options.teamsFrames : undefined;
    webHeaders(response.headers, webAppPolicy(nonce, frames, signOutTo));
    if (/^text\/html\b/i.test(response.headers.get("content-type") ?? "")) {
      response.headers.set("Cache-Control", "no-store");
    }
    return response;
  });
}

/** A browser opening a page of the app: a GET that accepts HTML, outside the paths the server owns. */
function isPageRequest(c: Context, serverPaths: readonly string[]): boolean {
  if (c.req.method !== "GET" || !(c.req.header("accept") ?? "").includes("text/html")) {
    return false;
  }
  const path = c.req.path;
  return !serverPaths.some((p) => path === p || path.startsWith(`${p}/`));
}

/** Sign-in with the page to come back to, and the Organization the page request named, if any. */
function signInFor(c: Context, publicUrl: string): string {
  const url = new URL(c.req.url);
  const query = new URLSearchParams({
    return_to: safeReturnTo(`${url.pathname}${url.search}`, publicUrl),
  });
  const organization = url.searchParams.get("organization");
  if (organization) query.set("organization", organization);
  return `/auth/sign-in?${query.toString()}`;
}
