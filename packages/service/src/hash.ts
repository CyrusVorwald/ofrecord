import { createHash } from "node:crypto";

/**
 * The service's only hashing helpers: SHA-256 in lowercase hex, of bytes or a string's UTF-8
 * encoding, or of a stream read once through, with its length.
 */
export function sha256Hex(input: Uint8Array | string): string {
  return createHash("sha256").update(input).digest("hex");
}

export async function sha256Of(
  stream: ReadableStream<Uint8Array>,
): Promise<{ sha256: string; size: number }> {
  const hash = createHash("sha256");
  let size = 0;
  for await (const chunk of stream) {
    hash.update(chunk);
    size += chunk.byteLength;
  }
  return { sha256: hash.digest("hex"), size };
}
