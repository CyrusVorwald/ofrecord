import { createHash } from "node:crypto";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { quoteHolds, resolutionOf, resolvesAt, spanOf } from "./references.ts";

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const policy = {
  label: "Procurement policy, version 3",
  version: 3,
  text: "Two written quotes are required.",
};
const cite = (start: number | null, end: number | null, version: number | null = 3) => ({
  target_version: version,
  target_start: start,
  target_end: end,
});

describe("reference resolution", () => {
  it("resolves at the version cited, and an unversioned target at any", () => {
    expect(resolvesAt(policy, 3)).toBe(true);
    expect(resolvesAt(policy, 2)).toBe(false);
    expect(resolvesAt({ ...policy, version: null }, null)).toBe(true);
    expect(resolvesAt(undefined, 3)).toBe(false);
  });

  it("reads a span only within the target's text", () => {
    expect(spanOf(policy, cite(0, 18))).toBe("Two written quotes");
    expect(spanOf(policy, cite(0, 999))).toBeNull();
    expect(spanOf(policy, cite(5, 5))).toBeNull();
    expect(spanOf({ text: null }, cite(0, 3))).toBeNull();
  });

  it("names nothing of a target the reader cannot read", () => {
    expect(resolutionOf(cite(0, 3), undefined, sha)).toEqual({ resolves: false, label: null });
  });

  it("holds a quote exactly when it equals the span (property)", () => {
    const run = fc.check(
      fc.property(
        fc.string({ maxLength: 40 }),
        fc.nat(40),
        fc.nat(40),
        fc.string(),
        (text, a, b, typed) => {
          const [start, end] = [Math.min(a, b), Math.max(a, b)];
          const resolution = resolutionOf(cite(start, end), { ...policy, text }, sha);
          const span = spanOf({ text }, cite(start, end));
          const holds = quoteHolds(sha(typed), resolution);
          return holds === (span !== null && typed === span);
        },
      ),
      { numRuns: 3_000 },
    );
    expect(run.failed, fc.defaultReportMessage(run) ?? "").toBe(false);
  });
});
