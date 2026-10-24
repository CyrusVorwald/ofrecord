import { Duplex } from "node:stream";
import { constants, createBrotliCompress, createGzip } from "node:zlib";
import type { MiddlewareHandler } from "hono";
import { COMPRESSIBLE_CONTENT_TYPE_REGEX } from "hono/compress";

/** A body whose Content-Length is below this is sent as it is, as Hono's compress leaves it. */
const THRESHOLD = 1024;
const NO_TRANSFORM = /(?:^|,)\s*no-transform\s*(?:,|$)/i;
const VARIES_ON_ENCODING = /(?:^|,)\s*accept-encoding\s*(?:,|$)/i;

type Encoding = "br" | "gzip";

/**
 * The encoding a request accepts, Brotli before gzip, by `Accept-Encoding` with its q-values (RFC
 * 9110, 12.5.3): a coding named with q=0, or not named where `*` is absent, is not accepted.
 */
function chosenEncoding(header: string | undefined): Encoding | undefined {
  if (!header) return undefined;
  const q = new Map<string, number>();
  for (const part of header.split(",")) {
    const [name = "", ...params] = part.trim().toLowerCase().split(";");
    const weight = params.map((p) => p.trim()).find((p) => p.startsWith("q="));
    q.set(name.trim(), weight ? Number(weight.slice(2)) || 0 : 1);
  }
  const of = (coding: Encoding) => q.get(coding) ?? q.get("*") ?? 0;
  return (["br", "gzip"] as const).reduce<Encoding | undefined>(
    (found, coding) => (of(coding) > (found ? of(found) : 0) ? coding : found),
    undefined,
  );
}

/** A compressor for one body: Brotli at quality 4, sized to the body when its length is known. */
function compressor(encoding: Encoding, length: number | undefined) {
  if (encoding === "gzip") return createGzip({ level: 6 });
  return createBrotliCompress({
    params: {
      [constants.BROTLI_PARAM_QUALITY]: 4,
      [constants.BROTLI_PARAM_MODE]: constants.BROTLI_MODE_TEXT,
      ...(length ? { [constants.BROTLI_PARAM_SIZE_HINT]: length } : {}),
    },
  });
}

/**
 * Compresses a response with Brotli or gzip, as the request accepts (runtime audit R4-1). Hono's
 * `compress()` offers gzip alone, and `CompressionStream("brotli")` runs at quality 11, which the
 * zlib docs keep for offline work: a large body would hold the event loop for most of a second.
 * Quality 4 is the on-the-fly choice, about gzip-6's cost and smaller. Hono's rules are kept: no
 * HEAD, partial, already encoded, chunked, `no-transform`, small, or incompressible answer (its list
 * leaves out `text/event-stream`), `Vary: Accept-Encoding` on every answer it could compress, and a
 * strong ETag weakened. zstd waits until Node marks it stable.
 */
export const compress = (): MiddlewareHandler => async (c, next) => {
  await next();
  const res = c.res;
  const length = res.headers.get("Content-Length");
  const type = res.headers.get("Content-Type");
  if (
    res.status === 206 ||
    res.headers.has("Content-Encoding") ||
    res.headers.has("Transfer-Encoding") ||
    c.req.method === "HEAD" ||
    (length !== null && Number(length) < THRESHOLD) ||
    !type ||
    !COMPRESSIBLE_CONTENT_TYPE_REGEX.test(type) ||
    NO_TRANSFORM.test(res.headers.get("Cache-Control") ?? "")
  )
    return;
  const vary = res.headers.get("Vary");
  if (vary !== "*" && !(vary && VARIES_ON_ENCODING.test(vary)))
    res.headers.set("Vary", vary ? `${vary}, Accept-Encoding` : "Accept-Encoding");
  const encoding = chosenEncoding(c.req.header("Accept-Encoding"));
  if (!encoding || !res.body) return;
  const zip = Duplex.toWeb(compressor(encoding, length ? Number(length) : undefined));
  c.res = new Response(res.body.pipeThrough(zip as TransformStream<Uint8Array, Uint8Array>), res);
  c.res.headers.delete("Content-Length");
  c.res.headers.set("Content-Encoding", encoding);
  const etag = c.res.headers.get("ETag");
  if (etag && !etag.startsWith("W/")) c.res.headers.set("ETag", `W/${etag}`);
};
