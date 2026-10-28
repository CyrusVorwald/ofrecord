import {
  API_VERSION_HEADER,
  newestApiVersion,
  RELEASE_HEADER,
  resolveApiVersion,
} from "@ofrecord/schemas";
import type { Context, MiddlewareHandler } from "hono";

declare module "hono" {
  interface ContextVariableMap {
    /** The API version the request is served at, whose change modules shape its answer. */
    apiVersion: string;
  }
}

import { errorResponse } from "./caller.ts";

/**
 * The API version a request under `/api` is served at, and its echo (ADR 0015, section 4;
 * docs/api-surface.md, API versions). The `OfRecord-Api-Version` header names it; without one, the
 * credential's pin would, and a session cookie carries none, so the web app's session is served at
 * the newest, as the ADR has the web app ask. API tokens, OAuth clients, and Installations record
 * their pin when made; an Installation's token is resolved here for its pin (`pinOf`). An API version this
 * deployment does not serve is refused before anything else runs, never moved to another. Every
 * response, errors included, carries the API version served and the build; a refused one names the
 * newest, the shape its error is in.
 */
export const apiVersion =
  (
    release: string,
    /** The pin of the credential a request carries, when it carries one: an Installation's. */
    pinOf: (c: Context) => Promise<string | undefined> = async () => undefined,
  ): MiddlewareHandler =>
  async (c, next) => {
    const pinned = await pinOf(c);
    const resolved = resolveApiVersion({
      requested: c.req.header(API_VERSION_HEADER),
      ...(pinned ? { pinned } : {}),
    });
    c.header(RELEASE_HEADER, release);
    c.header(API_VERSION_HEADER, resolved.ok ? resolved.version : newestApiVersion);
    if (!resolved.ok) return errorResponse(c, resolved);
    c.set("apiVersion", resolved.version);
    // Hono keeps headers set before `next()` on every answer made through `c`, the one
    // `app.onError` answers included; a handler that returned a raw `Response` would lose them,
    // and none does.
    await next();
  };
