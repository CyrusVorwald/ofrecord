/**
 * A development tool that is a binary, not a package (oasdiff, zizmor), run at a pinned release:
 * the release's archive for this platform is fetched from GitHub once into the user's cache, and
 * its SHA-256 is checked against the one pinned beside it every time before the binary inside it
 * is run, so a cached archive that changed is refused rather than run. The binary is unpacked into
 * a temporary directory for each run and removed after it.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

/** One platform's archive in a release, and its SHA-256. */
export interface Archive {
  file: string;
  sha256: string;
}

export interface PinnedBinary {
  name: string;
  version: string;
  /** The release's download folder, ending in the tag. */
  releaseUrl: string;
  /** Archives by `darwin-arm64`, `linux-x64` and so on, or `darwin` for a universal one. */
  archives: Record<string, Archive>;
  /** The binary's path inside the archive. */
  binary: string;
}

/** The archive for this machine: its own platform and architecture, or the platform's universal one. */
export function archiveFor(
  tool: PinnedBinary,
  platform: string = process.platform,
  arch: string = process.arch,
): Archive {
  const archive = tool.archives[`${platform}-${arch}`] ?? tool.archives[platform];
  if (!archive)
    throw new Error(`${tool.name} ${tool.version} has no archive pinned for ${platform} ${arch}.`);
  return archive;
}

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** The archive's bytes, from the cache or fetched into it, refused unless they are the pinned ones. */
async function verifiedArchive(tool: PinnedBinary, cache: string): Promise<Uint8Array> {
  const { file, sha256: pinned } = archiveFor(tool);
  const cached = join(cache, file);
  if (!existsSync(cached)) {
    const url = `${tool.releaseUrl}/${file}`;
    const response = await fetch(url, { signal: AbortSignal.timeout(120_000) });
    if (!response.ok) throw new Error(`Fetching ${url} answered ${response.status}.`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (sha256(bytes) !== pinned)
      throw new Error(`${url} is not the archive pinned for ${tool.name}.`);
    mkdirSync(cache, { recursive: true });
    writeFileSync(cached, bytes);
  }
  const bytes = readFileSync(cached);
  if (sha256(bytes) !== pinned) {
    throw new Error(
      `${cached} is not the archive pinned for ${tool.name}: delete it to fetch it again.`,
    );
  }
  return bytes;
}

/** `~/.cache/ofrecord-tools`, or under `XDG_CACHE_HOME`. */
export const defaultCache = () =>
  join(process.env.XDG_CACHE_HOME || join(homedir(), ".cache"), "ofrecord-tools");

/**
 * Runs `fn` with the path of the verified binary, unpacked into a temporary directory that is
 * removed afterwards; `dir` is that directory, for any file the run needs beside it.
 */
export async function withBinary<T>(
  tool: PinnedBinary,
  fn: (binary: string, dir: string) => T | Promise<T>,
  cache = defaultCache(),
): Promise<T> {
  const archive = await verifiedArchive(tool, cache);
  const dir = mkdtempSync(join(tmpdir(), `${tool.name}-`));
  try {
    writeFileSync(join(dir, "archive.tar.gz"), archive);
    const untar = spawnSync("tar", ["-xzf", "archive.tar.gz", tool.binary], { cwd: dir });
    if (untar.status !== 0) throw new Error(`Unpacking ${tool.name} failed: ${untar.stderr}`);
    return await fn(join(dir, tool.binary), dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
