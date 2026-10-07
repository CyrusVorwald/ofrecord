/**
 * The built files the browser fetches that are worth reading and compressing: code, styles, data,
 * images as text, and WebAssembly. tools/check-client.ts reads each, and tools/precompress.ts
 * writes a compressed copy beside each, so a file one checks the other compresses.
 */
export const builtAssets = /\.(css|js|json|mjs|svg|wasm)$/;
