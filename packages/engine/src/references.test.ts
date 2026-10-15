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

describe("reference resolution, at its edges", () => {
  const hashOf = (text: string) => `h:${text}`;

  it("answers the label and the span's hash of a resolved citation, and none for a whole one", () => {
    expect(resolutionOf(cite(0, 3), policy, hashOf)).toEqual({
      resolves: true,
      label: policy.label,
      spanHash: "h:Two",
    });
    expect(resolutionOf(cite(null, null), policy, hashOf)).toEqual({
      resolves: true,
      label: policy.label,
      spanHash: null,
    });
    expect(resolutionOf(cite(0, 3, 2), policy, hashOf)).toEqual({ resolves: false, label: null });
  });

  it("reads a span to the very end of the text, and none past its edges", () => {
    const end = policy.text.length;
    expect(spanOf(policy, cite(end - 1, end))).toBe(".");
    expect(spanOf(policy, cite(-1, 3))).toBeNull();
    expect(spanOf(policy, cite(null, 3))).toBeNull();
    expect(spanOf(policy, cite(0, null))).toBeNull();
    expect(spanOf(policy, cite(4, 3))).toBeNull();
  });

  it("holds a quote only when it resolves and its hash is the span's", () => {
    const resolved = resolutionOf(cite(0, 3), policy, hashOf);
    expect(quoteHolds("h:Two", resolved)).toBe(true);
    expect(quoteHolds("h:One", resolved)).toBe(false);
    expect(quoteHolds(null, resolved)).toBe(false);
    expect(quoteHolds(null, resolutionOf(cite(null, null), policy, hashOf))).toBe(false);
    expect(quoteHolds("h:Two", { resolves: false, label: null })).toBe(false);
  });
});
