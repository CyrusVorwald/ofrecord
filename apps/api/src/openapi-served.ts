import { createHash } from "node:crypto";
import type { Context } from "hono";

/** The document as served: its JSON text and the strong entity tag of those bytes. */
interface Built {
  text: string;
  etag: string;
}

/**
 * Serves the OpenAPI document (quality api A-1): built once per app, on the first request, since it
 * depends only on the registry the process started with, and rebuilding its 2.4 MB on every
 * anonymous GET held the event loop. Each answer carries a strong `ETag` (SHA-256 of the bytes) and
 * `Cache-Control: no-cache`, so a client asks again each time and a repeat costs a `304`.
 * `If-None-Match` is compared weakly (RFC 9110, 13.1.2): `compress()` sends the tag weakened, `W/`,
 * since its bytes are the compressed ones, and a client sends back what it was given.
 */
export function servedDocument(build: () => unknown): (c: Context) => Response {
  let built: Built | undefined;
  const document = (): Built => {
    if (built) return built;
    const text = JSON.stringify(build());
    const etag = `"${createHash("sha256").update(text).digest("base64url")}"`;
    built = { text, etag };
    return built;
  };
  return (c) => {
    const { text, etag } = document();
    c.header("ETag", etag);
    c.header("Cache-Control", "no-cache");
    if (matches(c.req.header("if-none-match"), etag)) return c.body(null, 304);
    return c.body(text, 200, { "Content-Type": "application/json" });
  };
}

/** Whether `If-None-Match` names the tag, `*` included, by weak comparison. */
function matches(header: string | undefined, etag: string): boolean {
  if (!header) return false;
  return header
    .split(",")
    .map((tag) => tag.trim().replace(/^W\//, ""))
    .some((tag) => tag === "*" || tag === etag);
}
