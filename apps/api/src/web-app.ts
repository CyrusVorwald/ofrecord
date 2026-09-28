import { randomBytes } from "node:crypto";
import { serveStatic } from "@hono/node-server/serve-static";
import { NONCE_HEADER } from "@ofrecord/schemas/http";
import type { Service } from "@ofrecord/service";
import type { Context, Env, Hono } from "hono";
import { safeReturnTo } from "./auth.ts";
import { callerFrom } from "./caller.ts";

/**
 * The built web app as the production process serves it (docs/client-architecture.md, Server): its
 * static files, then the TanStack Start server entry for every other request, each sent with one
 * set of headers. HTML carries a Content Security Policy with a nonce minted per response; the
 * nonce reaches the renderer in `NONCE_HEADER` (`@ofrecord/schemas/http`), which Start puts on every
 * inline script it writes. A page request without a session goes to sign-in first, with its path to
 * come back to.
 */
/** The Start server entry: `dist/server/server.js`'s default export, or a fake in a test. */
export interface StartEntry {
  fetch(request: Request): Response | Promise<Response>;
}

export interface WebAppOptions {
  /** The built client directory, `dist/client`. */
  root: string;
  start: StartEntry;
  service: Pick<Service, "sessions">;
  publicUrl: string;
  /**
   * Origins besides the app's own the browser may fetch from, such as an object store that serves
   * signed URLs from its own host. The profile names none today, since the local storage adapter
   * serves its URLs on the app's origin.
   */
  connectOrigins?: readonly string[];
  /** Paths the process serves itself beside the fixed ones, such as adapter surfaces. */
  serverPaths?: readonly string[];
}

/** Paths that are never a page of the web app, so a request to them is never sent to sign-in. */
const ownPaths = ["/api", "/auth", "/email", "/storage", "/assets", "/healthz"];

/**
 * The web app's policy: everything from its own origin, inline styles (React and the component
 * library set style attributes), WebAssembly compiled from its own files, and workers from its own
 * files or blobs. No form-action, since sign-out posts to /auth/sign-out and ends at the identity
 * provider. Without a nonce it is the policy for a static file, which a worker takes as its own.
 */
export function webAppPolicy(
  nonce?: string,
  options: { connectOrigins?: readonly string[] } = {},
): string {
  const script = ["'self'", ...(nonce ? [`'nonce-${nonce}'`] : []), "'wasm-unsafe-eval'"];
  const connect = ["'self'", ...(options.connectOrigins ?? [])];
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
    "frame-ancestors 'none'",
  ].join("; ");
}

/** 128 random bits, base64, fresh for every response. */
const mintNonce = () => randomBytes(16).toString("base64");

/** Vite names every file under /assets by its content hash, so a cached copy is never stale. */
const IMMUTABLE = "public, max-age=31536000, immutable";

export function mountWebApp(app: Hono<Env>, options: WebAppOptions): void {
  const connect = { connectOrigins: options.connectOrigins ?? [] };
  const staticPolicy = webAppPolicy(undefined, connect);
  const serverPaths = [...ownPaths, ...(options.serverPaths ?? [])];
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
    found.headers.set("Content-Security-Policy", staticPolicy);
    found.headers.set("X-Content-Type-Options", "nosniff");
    const asset = c.req.path.startsWith("/assets/");
    found.headers.set("Cache-Control", asset ? IMMUTABLE : "no-cache");
    if (asset) found.headers.set("Vary", "Accept-Encoding");
    return found;
  });

  app.all("/*", async (c) => {
    if (isPageRequest(c, serverPaths) && !(await callerFrom(c, options))) {
      return c.redirect(signInFor(c, options.publicUrl), 302);
    }
    const nonce = mintNonce();
    // Set, not appended: a nonce the client sent is replaced, so only this process chooses it.
    const headers = new Headers(c.req.raw.headers);
    headers.set(NONCE_HEADER, nonce);
    const rendered = await options.start.fetch(new Request(c.req.raw, { headers }));
    const response = new Response(rendered.body, rendered);
    response.headers.set("Content-Security-Policy", webAppPolicy(nonce, connect));
    response.headers.set("X-Content-Type-Options", "nosniff");
    response.headers.set("Referrer-Policy", "same-origin");
    response.headers.set("Cross-Origin-Opener-Policy", "same-origin");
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
