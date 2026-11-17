/**
 * `pnpm api:compat`: the API check of ADR 0015. The committed OpenAPI document
 * (`apps/api/openapi.json`, which CI holds equal to what the registry emits) is compared against
 * the snapshot of every API version it serves (`apps/api/openapi/<version>.json`, the versions in
 * its `info.x-ofrecord-api-versions`): a change oasdiff calls an error, one that breaks a client of
 * the snapshot, fails (tools/lib/oasdiff.ts), and its warnings are printed. oasdiff reads the
 * snapshot with its open response enums (`x-ofrecord-open-enum`, ADR 0015, section 7) widened to
 * the current values, so a value added to an open enum is the addition it is, and one added to an
 * enum that is not open is oasdiff's own error. An addition that names no API version later than
 * the snapshot's fails too (tools/lib/openapi-diff.ts). A served API version with no snapshot fails,
 * and so does a snapshot whose API version the document no longer serves: dropping a served version
 * is the largest break a pinned client sees, so retiring one deletes its snapshot in the commit
 * that stops serving it, with the reason there (ADR 0015, section 5).
 *
 * `node tools/api-compat.ts --update <version> "<reason>"` writes that API version's snapshot from
 * the current document, with the reason, and prints what it absorbs. It refuses while the document
 * breaks the snapshot, unless `--allow-breaking "<reason>"` says why that break may be absorbed,
 * which only an API version not yet released may take; the reason is kept in the snapshot, and each
 * rewrite is appended to the snapshot's `history` with the commit on main it was made from. Until
 * the public API ships there is one API version, and a contract change rewrites its snapshot this
 * way; once released, a snapshot is that API version's contract and is never rewritten.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { breakingChanges, type Change } from "./lib/oasdiff.ts";
import {
  unmarkedAdditions,
  withLaterFieldsOmitted,
  withOpenEnumsWidened,
} from "./lib/openapi-diff.ts";
import { rewritten } from "./lib/snapshot-history.ts";

const CURRENT = "apps/api/openapi.json";
const SNAPSHOTS = "apps/api/openapi";
const snapshotFile = (version: string) => `${SNAPSHOTS}/${version}.json`;

interface Document {
  info?: { "x-ofrecord-api-versions"?: { version: string }[]; "x-ofrecord-snapshot"?: unknown };
}
const read = (file: string): Document => JSON.parse(readFileSync(file, "utf8")) as Document;

const current = read(CURRENT);
const served = (current.info?.["x-ofrecord-api-versions"] ?? []).map((v) => v.version);
if (!served.length) {
  console.error(`${CURRENT} names no API versions (info.x-ofrecord-api-versions).`);
  process.exit(1);
}

/** The flags, strictly: an unknown flag, or a flag where a value belongs, is refused, not read. */
function argumentsOf() {
  try {
    return parseArgs({
      options: { update: { type: "string" }, "allow-breaking": { type: "string" } },
      allowPositionals: true,
    });
  } catch (e) {
    console.error(`api-compat: ${(e as Error).message}`);
    process.exit(1);
  }
}
const { values: flags, positionals } = argumentsOf();
const say = (version: string, c: Change) =>
  `${version} ${c.level} [${c.id}] ${c.operation}: ${c.text}`;

/** What breaks a client of the snapshot of `version`, by oasdiff. */
async function changesSince(file: string, version: string): Promise<Change[]> {
  // oasdiff reads the snapshot with its open enums widened, so a value added to one is the addition
  // it is wherever it sits, a branch of a `oneOf` included.
  const dir = mkdtempSync(join(tmpdir(), "api-compat-"));
  try {
    const base = join(dir, "snapshot.json");
    writeFileSync(base, JSON.stringify(withOpenEnumsWidened(read(file), current)));
    // Fields a later API version added are judged by `unmarkedAdditions`, not read as new branches.
    const revision = join(dir, "current.json");
    writeFileSync(revision, JSON.stringify(withLaterFieldsOmitted(read(file), current, version)));
    return await breakingChanges(base, revision);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * The commit on main a rewrite was made from, `git merge-base HEAD origin/main`: main is merged by
 * rebase, which gives a branch's own commits new ids, but main only grows, so this one resolves for
 * good. Without an `origin/main`, `HEAD`, with a warning.
 */
function writtenOn(): string {
  const git = (...args: string[]) =>
    execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  try {
    return git("rev-parse", "--short=9", git("merge-base", "HEAD", "origin/main"));
  } catch {
    console.warn("api-compat: no origin/main to name the rewrite's base; naming HEAD.");
    return git("rev-parse", "--short=9", "HEAD");
  }
}

/** Writes the snapshot of `version` from the current document, if no break stands unexplained. */
async function update(version: string | undefined, reason: string | undefined) {
  if (!version || !reason || !served.includes(version)) {
    console.error(
      `--update needs a served API version and the reason: --update <${served.join("|")}> "<reason>" [--allow-breaking "<reason>"]`,
    );
    process.exit(1);
  }
  const allowing = flags["allow-breaking"];
  const file = snapshotFile(version);
  const changes = existsSync(file) ? await changesSince(file, version) : [];
  const breaking = changes.filter((c) => c.level === "error");
  if (breaking.length > 0 && !allowing) {
    for (const c of changes) console.error(say(version, c));
    console.error(
      `api-compat: ${breaking.length} breaking change(s) against ${file}; nothing written. Before the public API ships, say why it may be absorbed: --allow-breaking "<reason>".`,
    );
    process.exit(1);
  }
  for (const c of changes) console.log(`absorbs ${say(version, c)}`);
  // The rewrite is appended to the snapshot's history, so an earlier one's reason and absorbed
  // breaks stay beside it (tools/lib/snapshot-history.ts).
  const previous = existsSync(file) ? read(file).info?.["x-ofrecord-snapshot"] : undefined;
  const snapshot = {
    ...current,
    info: {
      ...current.info,
      "x-ofrecord-snapshot": rewritten(previous, {
        reason,
        date: new Date().toISOString().slice(0, 10),
        ...(breaking.length > 0
          ? { allowed_breaking: { reason: allowing, changes: breaking.map((c) => c.id) } }
          : {}),
        commit: writtenOn(),
      }),
    },
  };
  writeFileSync(file, `${JSON.stringify(snapshot, null, 2)}\n`);
  console.log(`api-compat: wrote ${file}.`);
}

/**
 * Every served API version against its snapshot, and every snapshot's API version served; true
 * when one breaks, an addition names no version, or a version was dropped.
 */
async function check(): Promise<boolean> {
  let failed = false;
  for (const version of served.filter((v) => !existsSync(snapshotFile(v)))) {
    console.error(
      `API version ${version} has no snapshot. Write it: node tools/api-compat.ts --update ${version} "<reason>"`,
    );
    failed = true;
  }
  const snapshots = readdirSync(SNAPSHOTS)
    .filter((f) => f.endsWith(".json"))
    .map((f) => f.slice(0, -".json".length));
  for (const version of snapshots.filter((v) => !served.includes(v))) {
    console.error(
      `API version ${version} has a snapshot but the document no longer serves it, which breaks every client pinned to it. Serve it again, or retire it by deleting ${snapshotFile(version)} in the change that stops serving it, with the reason there (ADR 0015, section 5).`,
    );
    failed = true;
  }
  for (const version of served.filter((v) => existsSync(snapshotFile(v)))) {
    const file = snapshotFile(version);
    const changes = await changesSince(file, version);
    for (const c of changes) (c.level === "error" ? console.error : console.log)(say(version, c));
    const unmarked = unmarkedAdditions(read(file), current, version);
    for (const f of unmarked) console.error(`${version} ${f.kind}: ${f.where}: ${f.message}`);
    if (unmarked.length > 0 || changes.some((c) => c.level === "error")) failed = true;
  }
  return failed;
}

if (flags.update !== undefined) {
  await update(flags.update, positionals[0]);
} else if (await check()) {
  console.error(
    `Before the public API ships, rewrite the snapshot: node tools/api-compat.ts --update ${served.at(-1)} "<reason>" (with --allow-breaking "<reason>" for a break). After, an addition names the API version it arrives in with \`since\` (ADR 0015).`,
  );
  process.exit(1);
} else {
  console.log(`api-compat: ${CURRENT} keeps every served API version (${served.join(", ")}).`);
}
