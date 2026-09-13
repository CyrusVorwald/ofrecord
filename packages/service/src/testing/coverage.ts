import { createHash } from "node:crypto";
import { appendFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Every registry operation has a test (CLAUDE.md). The harness records each operation it runs in a
 * file keyed by the test database, and the coverage test, which runs last, compares the set with
 * the registry.
 */
export const coverageFile = (databaseUrl: string) =>
  join(
    tmpdir(),
    `ofrecord-covered-${createHash("sha256").update(databaseUrl).digest("hex").slice(0, 12)}.txt`,
  );

export function recordCovered(databaseUrl: string, operation: string): void {
  appendFileSync(coverageFile(databaseUrl), `${operation}\n`);
}

/** Every recorded `<operation>:<status or refusal code>` line. */
export function coveredRuns(databaseUrl: string): Set<string> {
  try {
    return new Set(readFileSync(coverageFile(databaseUrl), "utf8").split("\n").filter(Boolean));
  } catch {
    return new Set();
  }
}

/** Operations that answered a success at least once. */
export function coveredOperations(databaseUrl: string): Set<string> {
  const out = new Set<string>();
  for (const line of coveredRuns(databaseUrl)) {
    const [op, status] = line.split(":");
    if (op && status && /^2\d\d$/.test(status)) out.add(op);
  }
  return out;
}

export function clearCoverage(databaseUrl: string): void {
  rmSync(coverageFile(databaseUrl), { force: true });
}
