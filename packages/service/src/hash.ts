import { createHash, timingSafeEqual } from "node:crypto";

/**
 * The service's only hashing helpers: SHA-256 in lowercase hex or base64url, of bytes or a string's
 * UTF-8 encoding, or of a stream read once through on its way to a reader, with its length; and the
 * one constant-time comparison of two digests or secrets.
 */
export function sha256Hex(input: Uint8Array | string): string {
  return createHash("sha256").update(input).digest("hex");
}

/** SHA-256 of a string's UTF-8 encoding in base64url: a PKCE S256 challenge (RFC 7636), a code's hash. */
export function sha256Base64Url(input: string): string {
  return createHash("sha256").update(input).digest("base64url");
}

/** Whether two byte strings are equal, compared in constant time once their lengths agree. */
export function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && timingSafeEqual(a, b);
}

/** SHA-256 of the given parts in order, as bytes. */
export function sha256Bytes(...parts: (Uint8Array | string)[]): Uint8Array {
  const hash = createHash("sha256");
  for (const part of parts) hash.update(part);
  return new Uint8Array(hash.digest());
}

/**
 * A stream that hashes what passes through it to a reader that may stop early or cancel: `rest`
 * then reads what the reader left through the hash and answers the hash and length of the whole,
 * and `cancel` gives the source up instead, so a reader that failed leaves it open no longer.
 * The source is read once, and nothing is held beyond the chunk in hand.
 */
export function hashingStream(source: ReadableStream<Uint8Array>) {
  const reader = source.getReader();
  const hash = createHash("sha256");
  let size = 0;
  const next = async () => {
    const read = await reader.read();
    if (read.value) {
      hash.update(read.value);
      size += read.value.byteLength;
    }
    return read;
  };
  async function* chunks() {
    for (let read = await next(); !read.done; read = await next()) yield read.value;
  }
  // A stream from an iterator is pulled only while a read waits, so `rest` never races one.
  const rest = async () => {
    while (!(await next()).done);
    return { sha256: hash.digest("hex"), size };
  };
  const cancel = (reason?: unknown) => reader.cancel(reason);
  return { stream: ReadableStream.from(chunks()), rest, cancel };
}
