import { templateUrl } from "@ofrecord/db/testing";
import { contracts } from "@ofrecord/schemas";
import { afterAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { operations } from "./index.ts";
import { Registry, reservedOutputKeys } from "./registry/index.ts";
import { clearCoverage, coveredOperations, coveredRuns } from "./testing/coverage.ts";

/**
 * Runs last, as its own project in a later group (vitest.config.ts): every registered operation
 * answered a success in some test of this run (CLAUDE.md, Tests).
 */
describe.skipIf(!templateUrl())("registry coverage", () => {
  afterAll(clearCoverage);

  it("every operation has a test that ran it to a success", () => {
    const covered = coveredOperations();
    const missing = operations.map((o) => o.name).filter((n) => !covered.has(n));
    expect(missing).toEqual([]);
  });

  it("every refusal an operation answered is one it lists", () => {
    const runs = coveredRuns();
    const unlisted: string[] = [];
    for (const run of runs) {
      const [op, , code] = run.split(":");
      if (!code) continue;
      const entry = operations.find((o) => o.name === op);
      if (entry && !(entry.errors ?? []).some((listed) => listed === code)) unlisted.push(run);
    }
    expect(unlisted.sort()).toEqual([]);
  });
});

describe("registry shape", () => {
  it("names are unique kebab-case, paths name only input fields, and every read or write says where it checks permission", () => {
    const names = operations.map((o) => o.name);
    expect(new Set(names).size).toBe(names.length);
    for (const op of operations) {
      expect(op.name).toMatch(/^[a-z]+(-[a-z]+)*$/);
      expect(op.path.startsWith("/")).toBe(true);
      if (op.kind !== "command") expect(op.scope, op.name).toBeTruthy();
      if (op.tier >= 2) expect(op.confirmation, op.name).toBeTruthy();
    }
    const [first] = operations;
    if (!first) throw new Error("no operations");
    expect(() => new Registry([first, first])).toThrow(/registered twice/);
    expect(
      () => new Registry([{ ...first, name: "bad-path", path: "/projects/{nope}/x" }]),
    ).toThrow(/names nope/);
    expect(() => new Registry([{ ...first, name: "not-flat", input: z.string() }])).toThrow(
      /flat object/,
    );
    expect(
      () =>
        new Registry([
          { ...first, name: "no-project", path: "/x", scope: "project", input: z.object({}) },
        ]),
    ).toThrow(/does not name/);
    for (const overdue of [
      z.coerce.boolean().optional(),
      z.boolean().default(false),
      z.boolean().nullable(),
    ]) {
      expect(
        () =>
          new Registry([
            { ...first, name: "coerced", method: "GET", path: "/x", input: z.object({ overdue }) },
          ]),
      ).toThrow(/use queryBoolean/);
    }
    for (const key of reservedOutputKeys) {
      expect(
        () =>
          new Registry([{ ...first, name: "reserved", output: z.object({ [key]: z.string() }) }]),
      ).toThrow(/reserves/);
    }
  });
});

describe("contracts", () => {
  it("every contract has exactly one implementation and every implementation has a contract", () => {
    const contractNames = contracts.map((c) => c.name);
    expect(new Set(contractNames).size).toBe(contractNames.length);
    expect(operations.map((o) => o.name)).toEqual(contractNames);
    for (const op of operations) {
      const declared = contracts.find((c) => c.name === op.name);
      if (!declared) throw new Error(`${op.name} has no contract`);
      // The entry is the contract as declared, the same schemas included, plus scope and handler.
      const { handler: _h, scope: _s, prepare: _p, ...definition } = op;
      expect(Object.keys(definition).sort(), op.name).toEqual(Object.keys(declared).sort());
      for (const [key, value] of Object.entries(declared)) {
        expect((definition as Record<string, unknown>)[key], `${op.name} ${key}`).toBe(value);
      }
    }
  });
});
