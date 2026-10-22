import { existsSync, readFileSync, statSync } from "node:fs";
import { brotliCompressSync, constants } from "node:zlib";

/**
 * The built files the browser fetches that are worth reading and compressing: code, styles, data,
 * images as text, and WebAssembly. tools/check-client.ts reads each, and tools/precompress.ts
 * writes a compressed copy beside each, so a file one checks the other compresses.
 */
export const builtAssets = /\.(css|js|json|mjs|svg|wasm)$/;

/** Brotli at its highest quality, as the server sends each file: it runs once per build. */
export const brotliOptions = (bytes: number) => ({
  params: {
    [constants.BROTLI_PARAM_QUALITY]: constants.BROTLI_MAX_QUALITY,
    [constants.BROTLI_PARAM_SIZE_HINT]: bytes,
  },
});

/** A built file's size as the browser downloads it: its `.br` copy's, compressed here if none. */
export function compressedSize(path: string): number {
  if (existsSync(`${path}.br`)) return statSync(`${path}.br`).size;
  const bytes = readFileSync(path);
  return brotliCompressSync(bytes, brotliOptions(bytes.length)).length;
}
