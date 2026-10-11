/**
 * `pnpm api:compat`: the breaking-change check of ADR 0019. The committed OpenAPI document
 * (`apps/api/openapi.json`, which CI holds equal to what the registry emits) is compared against
 * the snapshot of every API version it serves (`apps/api/openapi/<version>.json`, the versions in
 * its `info.x-ofrecord-api-versions`); a breaking difference, or an addition that names no API
 * version later than the snapshot's, fails (tools/lib/openapi-diff.ts). A served API version with
 * no snapshot fails too.
 *
 * `node tools/api-compat.ts --update <version> "<reason>"` writes that API version's snapshot from
 * the current document, with the reason. A snapshot is the contract of a released API version: it
 * is rewritten only before the public API ships, or by a change module's release, never to let a
 * breaking change through.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { compareOpenApi } from "./lib/openapi-diff.ts";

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

const updateAt = process.argv.indexOf("--update");
if (updateAt !== -1) {
  const [version, reason] = process.argv.slice(updateAt + 1);
  if (!version || !reason || !served.includes(version)) {
    console.error(
      `--update needs a served API version and the reason: --update <${served.join("|")}> "<reason>"`,
    );
    process.exit(1);
  }
  const snapshot = {
    ...current,
    info: {
      ...current.info,
      "x-ofrecord-snapshot": { reason, date: new Date().toISOString().slice(0, 10) },
    },
  };
  writeFileSync(snapshotFile(version), `${JSON.stringify(snapshot, null, 2)}\n`);
  console.log(`api-compat: wrote ${snapshotFile(version)}.`);
  process.exit(0);
}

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
  const findings = compareOpenApi(read(file), current, version);
  for (const f of findings) console.error(`${version} ${f.kind}: ${f.where}: ${f.message}`);
  if (findings.length) failed = true;
}
if (failed) {
  console.error(
    "A breaking change ships only as a change module (ADR 0019); an addition names the API version it arrives in with `since`.",
  );
  process.exit(1);
}
console.log(`api-compat: ${CURRENT} keeps every served API version (${served.join(", ")}).`);
