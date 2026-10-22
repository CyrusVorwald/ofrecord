/**
 * Writes a Brotli and a gzip copy beside every compressible file in a built client directory, so
 * the server sends each as it is (`precompressed` in apps/api/src/web-app.ts) instead of
 * compressing it on every request. Brotli at its highest quality (tools/lib/assets.ts), since this
 * runs once per build and every browser that has not cached a file downloads it.
 *
 *   node tools/precompress.ts apps/web/dist/client
 */
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { brotliCompress, constants, gzip } from "node:zlib";
import { brotliOptions, builtAssets } from "./lib/assets.ts";

const dir = process.argv[2];
if (!dir) throw new Error("Name the built client directory to compress.");
const brotli = promisify(brotliCompress);
const gzipped = promisify(gzip);

const names = (await readdir(dir, { recursive: true })).filter(
  (name) => builtAssets.test(name) && !name.startsWith(".vite"),
);
await Promise.all(
  names.map(async (name) => {
    const path = join(dir, name);
    const bytes = await readFile(path);
    const [br, gz] = await Promise.all([
      brotli(bytes, brotliOptions(bytes.length)),
      gzipped(bytes, { level: constants.Z_BEST_COMPRESSION }),
    ]);
    await Promise.all([writeFile(`${path}.br`, br), writeFile(`${path}.gz`, gz)]);
  }),
);
console.log(`Compressed ${names.length} files in ${dir}.`);
