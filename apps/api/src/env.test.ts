import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { describe, expect, it } from "vitest";
import { envSchema, parseEnv as parseSettings, repoRoot } from "./env.ts";

/**
 * `.env.example` holds every variable the environment schema reads, so the two cannot drift.
 * `OFRECORD_SECRET_<NAME>` values are secrets the local key adapter reads by prefix, not settings
 * the schema knows by name, so the example's one secret is left out of the comparison.
 */
describe(".env.example", () => {
  it("names exactly the variables the environment schema reads", () => {
    const names = Object.keys(
      parseEnv(readFileSync(join(repoRoot, ".env.example"), "utf8")),
    ).filter((name) => !name.startsWith("OFRECORD_SECRET_"));
    expect(names.sort()).toEqual(Object.keys(envSchema.shape).sort());
  });
});

describe("the ANTHROPIC_ settings", () => {
  it("parse when set, and are left out when unset or empty", () => {
    const set = {
      ANTHROPIC_FEDERATION_RULE_ID: "fdrl_01",
      ANTHROPIC_ORGANIZATION_ID: "00000000-0000-4000-8000-000000000001",
      ANTHROPIC_SERVICE_ACCOUNT_ID: "svac_01",
      ANTHROPIC_WORKSPACE_ID: "wrkspc_01",
      ANTHROPIC_IDENTITY_AUDIENCE: "https://api.anthropic.com",
    };
    expect(parseSettings(set, { dev: true })).toMatchObject(set);
    const empty = Object.fromEntries(Object.keys(set).map((name) => [name, ""]));
    const parsed = parseSettings(empty, { dev: true });
    for (const name of Object.keys(set)) expect(parsed).not.toHaveProperty(name);
  });
});
