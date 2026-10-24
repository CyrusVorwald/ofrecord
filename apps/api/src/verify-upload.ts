import { createHash } from "node:crypto";

/**
 * The SHA-256 of a package.json posted to `/verify` (wave 7, CMP-10; review S4), computed as the
 * bytes arrive: the multipart body is read chunk by chunk, the first part's headers are read, and
 * only that part's bytes go into the hash, so no copy of the file is ever held and nothing is kept.
 * Answers the hash, `empty` for a part with no bytes (no file chosen), `too_large` past `limit`
 * bytes of body, or `malformed` for a body that is not one multipart file part.
 */
export type Hashed =
  | { ok: true; hash: string }
  | { ok: false; reason: "empty" | "too_large" | "malformed" };

/** The longest a part's headers may run before the file's bytes begin. */
const HEADERS_MAX = 8 * 1024;
const CRLF2 = Buffer.from("\r\n\r\n");

/** The boundary a `multipart/form-data` content type names, or undefined. */
export function boundaryOf(contentType: string | undefined): string | undefined {
  const found = /^multipart\/form-data\s*;.*\bboundary=(?:"([^"]{1,70})"|([^\s;]{1,70}))/i.exec(
    contentType ?? "",
  );
  return found?.[1] ?? found?.[2];
}

/**
 * The first part's bytes, fed chunk by chunk: its headers skipped, then everything up to the
 * closing boundary hashed, the last few bytes held back in case they begin the boundary.
 */
function partHasher(boundary: string) {
  const opening = Buffer.from(`--${boundary}\r\n`);
  const closing = Buffer.from(`\r\n--${boundary}`);
  const hash = createHash("sha256");
  let held = Buffer.alloc(0);
  let inFile = false;
  let size = 0;

  /** Past the part's headers, or why not yet: `wait` for more bytes, or `malformed`. */
  const skipHeaders = (): "wait" | "malformed" | "in" => {
    const end = held.indexOf(CRLF2);
    if (end < 0) return held.length > HEADERS_MAX ? "malformed" : "wait";
    if (!held.subarray(0, opening.length).equals(opening)) return "malformed";
    held = held.subarray(end + CRLF2.length);
    inFile = true;
    return "in";
  };

  /** The answer once the part ends, else undefined while it runs on. */
  return (chunk: Uint8Array): Hashed | undefined => {
    held = Buffer.concat([held, chunk]);
    if (!inFile) {
      const state = skipHeaders();
      if (state === "malformed") return { ok: false, reason: "malformed" };
      if (state === "wait") return undefined;
    }
    const at = held.indexOf(closing);
    if (at >= 0) {
      hash.update(held.subarray(0, at));
      size += at;
      return size === 0 ? { ok: false, reason: "empty" } : { ok: true, hash: hash.digest("hex") };
    }
    const keep = Math.min(held.length, closing.length - 1);
    const sure = held.subarray(0, held.length - keep);
    hash.update(sure);
    size += sure.length;
    held = Buffer.from(held.subarray(held.length - keep));
    return undefined;
  };
}

/** Hashes the first part of a multipart `body`, as it arrives, up to `limit` bytes of body. */
export async function hashFirstPart(
  body: ReadableStream<Uint8Array> | null,
  boundary: string,
  limit: number,
): Promise<Hashed> {
  if (!body) return { ok: false, reason: "malformed" };
  const feed = partHasher(boundary);
  const reader = body.getReader();
  let read = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return { ok: false, reason: "malformed" };
      read += value.byteLength;
      if (read > limit) return { ok: false, reason: "too_large" };
      const answer = feed(value);
      if (answer) return answer;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

/** How many checks of an uploaded file run at once; past it, the next waits for a later try. */
export const VERIFY_UPLOADS_AT_ONCE = 4;
let running = 0;

/** Runs `check` if fewer than `VERIFY_UPLOADS_AT_ONCE` run now, else answers `busy`. */
export async function oneOfFew<T>(check: () => Promise<T>): Promise<T | "busy"> {
  if (running >= VERIFY_UPLOADS_AT_ONCE) return "busy";
  running += 1;
  try {
    return await check();
  } finally {
    running -= 1;
  }
}
