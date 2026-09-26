import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { envSchema, repoRoot } from "./env.ts";

/**
 * `.env.example` holds every variable the environment schema reads, so the two cannot drift.
 * `OFRECORD_SECRET_<NAME>` values are secrets the local key adapter reads by prefix, not settings
 * the schema knows by name, so the example's one secret is left out of the comparison.
 */
describe(".env.example", () => {
  it("names exactly the variables the environment schema reads", () => {
    const example = readFileSync(join(repoRoot, ".env.example"), "utf8");
    const names = example
      .split("\n")
      .map((line) => /^([A-Z][A-Z0-9_]*)=/.exec(line)?.[1])
      .filter((name): name is string => name !== undefined)
      .filter((name) => !name.startsWith("OFRECORD_SECRET_"));
    expect([...names].sort()).toEqual(Object.keys(envSchema.shape).sort());
  });
});
