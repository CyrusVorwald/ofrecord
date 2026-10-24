import { appendFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { templateUrl, testRun } from "@ofrecord/db/testing";
import { sha256Hex } from "../hash.ts";

/**
 * Every registry operation has a test (CLAUDE.md). The harness records each operation it runs in a
 * file keyed by the run's template database, which every test file clones, and the run's own id,
 * since runs of the same migrations share the template, and the coverage test,
 * which runs last, compares the set with the registry. The run's teardown removes the file, whichever
 * files ran (`coverage-setup.ts`).
 */
export const coverageFileFor = (template: string | undefined, run: string | undefined) =>
  join(
    tmpdir(),
    `ofrecord-covered-${sha256Hex(`${template ?? ""}#${run ?? ""}`).slice(0, 12)}.txt`,
  );
const coverageFile = () => coverageFileFor(templateUrl(), testRun());

export function recordCovered(operation: string): void {
  appendFileSync(coverageFile(), `${operation}\n`);
}

/** Every recorded `<operation>:<status or refusal code>` line. */
export function coveredRuns(): Set<string> {
  try {
    return new Set(readFileSync(coverageFile(), "utf8").split("\n").filter(Boolean));
  } catch {
    return new Set();
  }
}

/** The prefix of a line that says an operation or a job wrote an event: `emitted:<kind>:<name>`. */
export const EMITTED = "emitted:";

/** The operations and jobs a committed transaction of which wrote at least one event, as `<kind>:<name>`. */
export function emitters(): Set<string> {
  const out = new Set<string>();
  for (const line of coveredRuns())
    if (line.startsWith(EMITTED)) out.add(line.slice(EMITTED.length));
  return out;
}

/** Operations that answered a success at least once. */
export function coveredOperations(): Set<string> {
  const out = new Set<string>();
  for (const line of coveredRuns()) {
    if (line.startsWith(EMITTED)) continue;
    const [op, status] = line.split(":");
    if (op && status && /^2\d\d$/.test(status)) out.add(op);
  }
  return out;
}
