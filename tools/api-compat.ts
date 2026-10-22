/**
 * `pnpm api:compat`: the API check of ADR 0015. The committed OpenAPI document
 * (`apps/api/openapi.json`, which CI holds equal to what the registry emits) is compared against
 * the snapshot of every API version it serves (`apps/api/openapi/<version>.json`, the versions in
 * its `info.x-ofrecord-api-versions`): a change oasdiff calls an error, one that breaks a client of
 * the snapshot, fails (tools/lib/oasdiff.ts), and its warnings are printed; a value added to a
 * response enum fails only when that enum is not open (`x-ofrecord-open-enum`, ADR 0015, section 7;
 * tools/lib/openapi-diff.ts); an addition that names
 * no API version later than the snapshot's fails too (tools/lib/openapi-diff.ts). A served API
 * version with no snapshot fails.
 *
 * `node tools/api-compat.ts --update <version> "<reason>"` writes that API version's snapshot from
 * the current document, with the reason, and prints what it absorbs. It refuses while the document
 * breaks the snapshot, unless `--allow-breaking "<reason>"` says why that break may be absorbed,
 * which only an API version not yet released may take; the reason is kept in the snapshot. A
 * snapshot is the contract of a released API version: it is rewritten only before the public API
 * ships, or by a change module's release.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { changeModules } from "../packages/schemas/src/api-changes.ts";
import { breakingChanges, type Change } from "./lib/oasdiff.ts";
import {
  absorbedByModules,
  closedEnumWidenings,
  unmarkedAdditions,
  withLaterFieldsOmitted,
  withOpenEnumsWidened,
} from "./lib/openapi-diff.ts";

const CURRENT = "apps/api/openapi.json";
const snapshotFile = (version: string) => `apps/api/openapi/${version}.json`;

interface Document {
  info?: { "x-ofrecord-api-versions"?: { version: string }[] };
}
const read = (file: string): Document => JSON.parse(readFileSync(file, "utf8")) as Document;

const current = read(CURRENT);
const served = (current.info?.["x-ofrecord-api-versions"] ?? []).map((v) => v.version);
if (!served.length) {
  console.error(`${CURRENT} names no API versions (info.x-ofrecord-api-versions).`);
  process.exit(1);
}

const argument = (flag: string) => {
  const at = process.argv.indexOf(flag);
  return at === -1 ? undefined : process.argv.slice(at + 1);
};
const say = (version: string, c: Change) =>
  `${version} ${c.level} [${c.id}] ${c.operation}: ${c.text}`;

/**
 * What breaks a client of the snapshot of `version`: oasdiff's breaking changes, and a value added
 * to a response enum that is not open (oasdiff takes a value added to an open one as the addition it
 * is only through our walker, tools/lib/oasdiff.ts).
 */
async function changesSince(file: string, version: string): Promise<Change[]> {
  const widened = closedEnumWidenings(read(file), current, version).map(
    (f): Change => ({
      level: "error",
      id: "response-closed-enum-value-added",
      operation: f.where,
      text: f.message,
    }),
  );
  // oasdiff reads the snapshot with its open enums widened, so a value added to one is the addition
  // it is wherever it sits, a branch of a `oneOf` included.
  const dir = mkdtempSync(join(tmpdir(), "api-compat-"));
  try {
    const base = join(dir, "snapshot.json");
    writeFileSync(base, JSON.stringify(withOpenEnumsWidened(read(file), current)));
    // Fields a later API version added are judged by `unmarkedAdditions`, not read as new branches.
    const revision = join(dir, "current.json");
    writeFileSync(revision, JSON.stringify(withLaterFieldsOmitted(read(file), current, version)));
    // A break a change module dated after this version converts back is absorbed (ADR 0015).
    return absorbedByModules(
      [...(await breakingChanges(base, revision)), ...widened],
      version,
      changeModules,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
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
  const allowing = argument("--allow-breaking")?.[0];
  const file = snapshotFile(version);
  const changes = existsSync(file) ? await changesSince(file, version) : [];
  const breaking = changes.filter((c) => c.level === "error");
  if (breaking.length > 0 && !allowing) {
    for (const c of changes) console.error(say(version, c));
    console.error(
      `api-compat: ${breaking.length} breaking change(s) against ${file}; nothing written. A break ships as a change module (ADR 0015); before release, say why it may be absorbed: --allow-breaking "<reason>".`,
    );
    process.exit(1);
  }
  for (const c of changes) console.log(`absorbs ${say(version, c)}`);
  const snapshot = {
    ...current,
    info: {
      ...current.info,
      "x-ofrecord-snapshot": {
        reason,
        date: new Date().toISOString().slice(0, 10),
        ...(breaking.length > 0
          ? { allowed_breaking: { reason: allowing, changes: breaking.map((c) => c.id) } }
          : {}),
      },
    },
  };
  writeFileSync(file, `${JSON.stringify(snapshot, null, 2)}\n`);
  console.log(`api-compat: wrote ${file}.`);
}

/** Every served API version against its snapshot; true when one breaks or names no version. */
async function check(): Promise<boolean> {
  let failed = false;
  for (const version of served) {
    const file = snapshotFile(version);
    if (!existsSync(file)) {
      console.error(
        `API version ${version} has no snapshot. Write it: node tools/api-compat.ts --update ${version} "<reason>"`,
      );
      failed = true;
      continue;
    }
    const changes = await changesSince(file, version);
    for (const c of changes) (c.level === "error" ? console.error : console.log)(say(version, c));
    const unmarked = unmarkedAdditions(read(file), current, version);
    for (const f of unmarked) console.error(`${version} ${f.kind}: ${f.where}: ${f.message}`);
    if (unmarked.length > 0 || changes.some((c) => c.level === "error")) failed = true;
  }
  return failed;
}

const updating = argument("--update");
if (updating) {
  await update(updating[0], updating[1]);
} else if (await check()) {
  console.error(
    "A breaking change ships only as a change module (ADR 0015); an addition names the API version it arrives in with `since`.",
  );
  process.exit(1);
} else {
  console.log(`api-compat: ${CURRENT} keeps every served API version (${served.join(", ")}).`);
}
