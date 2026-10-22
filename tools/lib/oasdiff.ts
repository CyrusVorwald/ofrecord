/**
 * oasdiff, the breaking-change checker of OpenAPI documents (DECISIONS.md, API compatibility by
 * oasdiff), run at a pinned release: a Go binary, not a package, fetched and checked by
 * tools/lib/pinned-binary.ts.
 */
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { defaultCache, type PinnedBinary, withBinary } from "./pinned-binary.ts";

const VERSION = "1.32.1";

/** The release's archives, each SHA-256 from its `checksums.txt` (tools/lib/pinned-binary.ts). */
const OASDIFF: PinnedBinary = {
  name: "oasdiff",
  version: VERSION,
  releaseUrl: `https://github.com/oasdiff/oasdiff/releases/download/v${VERSION}`,
  binary: "oasdiff",
  archives: {
    darwin: {
      file: `oasdiff_${VERSION}_darwin_all.tar.gz`,
      sha256: "e4d74b7e2dfb9d4819e7fc720c905ec86547e4637ac270a2b0187c0f1fb7187e",
    },
    "linux-x64": {
      file: `oasdiff_${VERSION}_linux_amd64.tar.gz`,
      sha256: "7c8939fc49b75ee11fec66a5b83b37a2fca6aee109fed85013b1ba2ac2a1ee7f",
    },
    "linux-arm64": {
      file: `oasdiff_${VERSION}_linux_arm64.tar.gz`,
      sha256: "32fff58a120f75a723d6c2422444691c37fa6813fed61d23f53dbcb604b30f6d",
    },
  },
};

/** One change oasdiff found, at its level: an error breaks a client, a warning may. */
export interface Change {
  level: "error" | "warning" | "info";
  id: string;
  operation: string;
  text: string;
}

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
export function breakingChanges(
  base: string,
  revision: string,
  cache = defaultCache(),
): Promise<Change[]> {
  return withBinary(
    OASDIFF,
    (oasdiff, dir) => {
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
      const run = spawnSync(oasdiff, [...args, "--allow-external-refs=false"], {
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
      });
      if (run.status !== 0) throw new Error(`oasdiff failed: ${run.stderr.trim()}`);
      return changesOf(run.stdout);
    },
    cache,
  );
}
