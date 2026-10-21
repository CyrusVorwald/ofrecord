/**
 * oasdiff, the breaking-change checker of OpenAPI documents (DECISIONS.md, API compatibility by
 * oasdiff), run at a pinned release. It is a Go binary, not a package: the release's archive for
 * this platform is fetched from GitHub once into the user's cache, and its SHA-256 is checked
 * against the one pinned here, from the release's `checksums.txt`, every time before the binary
 * inside it is run, so a cached archive that changed is refused rather than run.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

const OASDIFF_VERSION = "1.32.1";

/** Each platform's archive in the release, and its SHA-256 from the release's `checksums.txt`. */
const ARCHIVES: Record<string, { file: string; sha256: string }> = {
  darwin: {
    file: `oasdiff_${OASDIFF_VERSION}_darwin_all.tar.gz`,
    sha256: "e4d74b7e2dfb9d4819e7fc720c905ec86547e4637ac270a2b0187c0f1fb7187e",
  },
  "linux-x64": {
    file: `oasdiff_${OASDIFF_VERSION}_linux_amd64.tar.gz`,
    sha256: "7c8939fc49b75ee11fec66a5b83b37a2fca6aee109fed85013b1ba2ac2a1ee7f",
  },
  "linux-arm64": {
    file: `oasdiff_${OASDIFF_VERSION}_linux_arm64.tar.gz`,
    sha256: "32fff58a120f75a723d6c2422444691c37fa6813fed61d23f53dbcb604b30f6d",
  },
};

/** One change oasdiff found, at its level: an error breaks a client, a warning may. */
export interface Change {
  level: "error" | "warning" | "info";
  id: string;
  operation: string;
  text: string;
}

const archiveOf = (platform = process.platform, arch = process.arch) => {
  const archive = ARCHIVES[platform === "darwin" ? "darwin" : `${platform}-${arch}`];
  if (!archive)
    throw new Error(`oasdiff ${OASDIFF_VERSION} has no archive pinned for ${platform} ${arch}.`);
  return archive;
};

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** The archive's bytes, from the cache or fetched into it, refused unless they are the pinned ones. */
async function verifiedArchive(cache: string): Promise<Uint8Array> {
  const { file, sha256: pinned } = archiveOf();
  const cached = join(cache, file);
  if (!existsSync(cached)) {
    const url = `https://github.com/oasdiff/oasdiff/releases/download/v${OASDIFF_VERSION}/${file}`;
    const response = await fetch(url, { signal: AbortSignal.timeout(120_000) });
    if (!response.ok) throw new Error(`Fetching ${url} answered ${response.status}.`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (sha256(bytes) !== pinned) throw new Error(`${url} is not the archive pinned for oasdiff.`);
    mkdirSync(cache, { recursive: true });
    writeFileSync(cached, bytes);
  }
  const bytes = readFileSync(cached);
  if (sha256(bytes) !== pinned) {
    throw new Error(
      `${cached} is not the archive pinned for oasdiff: delete it to fetch it again.`,
    );
  }
  return bytes;
}

const defaultCache = () =>
  join(process.env.XDG_CACHE_HOME || join(homedir(), ".cache"), "ofrecord-tools");

const levels: Record<number, Change["level"]> = { 3: "error", 2: "warning", 1: "info" };

/**
 * oasdiff calls any value added to a response enum an error, but OfRecord's response enums are open
 * (ADR 0015, section 7: each lists `unknown` and says `x-ofrecord-open-enum`), so an added value is
 * an addition, as Stripe and GitHub treat one. oasdiff reads no such mark, so its rule is lowered to
 * information here and OfRecord's own walker judges it (openapi-diff.ts, `closedEnumWidenings`): a
 * value added to an enum that is not open still fails. Request enums keep oasdiff's rules: a value
 * removed, or a field newly restricted to an enum, breaks a client.
 */
const SEVERITY_LEVELS = "response-property-enum-value-added info\n";

/** oasdiff's JSON answer as changes. */
export function changesOf(json: string): Change[] {
  const parsed = JSON.parse(json || "[]") as {
    id: string;
    level: number;
    operationId?: string;
    operation?: string;
    path?: string;
    text: string;
  }[];
  return parsed.map((c) => ({
    level: levels[c.level] ?? "info",
    id: c.id,
    operation: c.operationId ?? `${c.operation ?? ""} ${c.path ?? ""}`.trim(),
    text: c.text,
  }));
}

/**
 * What breaks a client of `base` in `revision`, two OpenAPI files, by oasdiff's rules: `allOf`
 * merged first, since every response is the output and its `meta` in one; no `$ref` outside the
 * documents followed.
 */
export async function breakingChanges(
  base: string,
  revision: string,
  cache = defaultCache(),
): Promise<Change[]> {
  const archive = await verifiedArchive(cache);
  const dir = mkdtempSync(join(tmpdir(), "oasdiff-"));
  try {
    writeFileSync(join(dir, "archive.tar.gz"), archive);
    const untar = spawnSync("tar", ["-xzf", "archive.tar.gz", "oasdiff"], { cwd: dir });
    if (untar.status !== 0) throw new Error(`Unpacking oasdiff failed: ${untar.stderr}`);
    writeFileSync(join(dir, "severity-levels.txt"), SEVERITY_LEVELS);
    const args = [
      "breaking",
      base,
      revision,
      "--format",
      "json",
      "--flatten-allof",
      "--severity-levels",
      join(dir, "severity-levels.txt"),
      // The open mark and the API version marks are ours to read (openapi-diff.ts); to oasdiff a
      // mark added within a branch of a `oneOf` would make it a new branch.
      "--exclude-extensions",
      "x-ofrecord-open-enum,x-ofrecord-enum-since,x-ofrecord-since",
    ];
    const run = spawnSync(join(dir, "oasdiff"), [...args, "--allow-external-refs=false"], {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    });
    if (run.status !== 0) throw new Error(`oasdiff failed: ${run.stderr.trim()}`);
    return changesOf(run.stdout);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
