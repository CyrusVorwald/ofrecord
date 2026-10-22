import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect } from "vitest";

/** `v` with every object's keys sorted, at any depth, so a reorder that keeps the meaning is the same. */
function canonical(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canonical);
  if (typeof v !== "object" || v === null) return v;
  return Object.fromEntries(
    Object.keys(v)
      .sort()
      .map((k) => [k, canonical((v as Record<string, unknown>)[k])]),
  );
}

/** The SHA-256 of `sent` in its canonical form. */
export const fingerprintOf = (sent: unknown) =>
  createHash("sha256")
    .update(JSON.stringify(canonical(sent)))
    .digest("hex");

const byVersion = (a: string, b: string) => a.localeCompare(b, "en", { numeric: true });

/**
 * That what a model adapter sends but the state, `sent`, is the digest its version was measured
 * with (ADR 0009, section 3; `fingerprints.json` beside the adapter). The file lists versions in
 * order, and only a version newer than every one listed may be missing from it, so an edited
 * digest shows in review as a changed line. Each failure says what to do, and never to edit a
 * measured digest.
 */
export function expectFingerprint(input: {
  file: URL;
  adapter: string;
  version: string;
  sent: unknown;
}) {
  const { adapter, version } = input;
  const digests: Record<string, string> = JSON.parse(readFileSync(input.file, "utf8"));
  const versions = Object.keys(digests);
  expect(versions, "fingerprints.json lists its versions oldest first.").toEqual(
    [...versions].sort(byVersion),
  );
  const digest = fingerprintOf(input.sent);
  const measured = digests[version];
  if (measured === undefined) {
    const newest = versions.at(-1);
    expect(
      newest === undefined || byVersion(version, newest) > 0,
      `${adapter} is at ${version}, older than ${newest}, the newest in fingerprints.json.`,
    ).toBe(true);
    expect.fail(`Add "${version}": "${digest}" to ${adapter}'s fingerprints.json.`);
  }
  expect(
    digest,
    `What ${adapter} sends changed under ${version}. Raise its ADAPTER_VERSION and add the new version's digest ${digest} to fingerprints.json. Never edit ${version}'s digest: DECISIONS.md measured it.`,
  ).toBe(measured);
}
