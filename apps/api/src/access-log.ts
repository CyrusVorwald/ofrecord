import type { MiddlewareHandler } from "hono";
import { matchedRoutes } from "hono/route";

declare module "hono" {
  interface ContextVariableMap {
    /** Why a request was refused, for its access log line: "sign_in.failed: invalid_token". */
    accessNote: string;
  }
}

/** Paths a load balancer polls every few seconds, which would bury every other line. */
const QUIET = new Set(["/healthz", "/readyz"]);

/**
 * One JSON line per request when it ends (docs/deployment-profiles.md, Logs), as a load balancer's
 * access log has: the request id the response carries, the method, the route as registered, never
 * the path, which can hold an emailed link's token, nor the query, which can hold a code; the
 * status; the milliseconds; and a note a handler set on a refusal. Wave 5 quality found only 5xx
 * were written, so slow requests and refusals were invisible from the server (X-N3).
 */
export function accessLog(write: (line: string) => void): MiddlewareHandler {
  return async (c, next) => {
    const started = performance.now();
    await next();
    if (QUIET.has(c.req.path)) return;
    const route = matchedRoutes(c)[c.req.routeIndex]?.path ?? "*";
    const note = c.get("accessNote");
    write(
      JSON.stringify({
        at: new Date().toISOString(),
        request_id: c.get("requestId"),
        method: c.req.method,
        route,
        status: c.res.status,
        ms: Math.round(performance.now() - started),
        ...(note ? { note } : {}),
      }),
    );
  };
}
