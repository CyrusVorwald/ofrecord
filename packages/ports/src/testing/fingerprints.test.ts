import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { expectFingerprint, fingerprintOf } from "./fingerprints.ts";

const fileOf = (digests: Record<string, string>) => {
  const path = join(mkdtempSync(join(tmpdir(), "fingerprints-")), "fingerprints.json");
  writeFileSync(path, JSON.stringify(digests));
  return pathToFileURL(path);
};
const sent = { system: "Answer.", limits: { max: 1 } };

describe("a model adapter's fingerprints", () => {
  it("is the same for a reorder that keeps the meaning, and not for a changed word", () => {
    expect(fingerprintOf({ limits: { max: 1 }, system: "Answer." })).toBe(fingerprintOf(sent));
    expect(fingerprintOf({ ...sent, system: "Answer!" })).not.toBe(fingerprintOf(sent));
  });

  it("passes the digest its version was measured with, and says to raise the version for any other", () => {
    const file = fileOf({ a1: "old", a2: fingerprintOf(sent) });
    expectFingerprint({ file, adapter: "x", version: "a2", sent });
    expect(() =>
      expectFingerprint({ file, adapter: "x", version: "a2", sent: { ...sent, system: "?" } }),
    ).toThrow(/Raise its ADAPTER_VERSION .* Never edit a2's digest/);
  });

  it("says to add a new version newest, and refuses a missing older one or versions out of order", () => {
    const file = fileOf({ a1: "old", a2: "older" });
    expect(() => expectFingerprint({ file, adapter: "x", version: "a10", sent })).toThrow(
      `Add "a10": "${fingerprintOf(sent)}"`,
    );
    expect(() =>
      expectFingerprint({ file: fileOf({ a2: "x" }), adapter: "x", version: "a1", sent }),
    ).toThrow("older than a2");
    expect(() =>
      expectFingerprint({ file: fileOf({ a2: "x", a1: "y" }), adapter: "x", version: "a2", sent }),
    ).toThrow("oldest first");
  });
});
