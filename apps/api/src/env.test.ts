import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { describe, expect, it } from "vitest";
import { envSchema, parseEmailAddress, parseEnv as parseSettings, repoRoot } from "./env.ts";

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
    // Set by the host or the image (PORT, NODE_ENV), or by the checkout's slot (API_PORT,
    // tools/dev-slot.ts), never by a line copied from the example.
    const outside = ["API_PORT", "NODE_ENV", "PORT"];
    expect(names.sort()).toEqual(
      Object.keys(envSchema.shape)
        .filter((name) => !outside.includes(name))
        .sort(),
    );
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

describe("the server's own settings (A-23)", () => {
  it("reads PORT as a number, and refuses a word naming PORT", () => {
    expect(parseSettings({ PORT: "8080", API_PORT: "3081" }, { dev: true })).toMatchObject({
      PORT: 8080,
      API_PORT: 3081,
    });
    expect(() => parseSettings({ PORT: "eighty" }, { dev: true })).toThrow(/PORT/);
    expect(() => parseSettings({ API_PORT: "70000" }, { dev: true })).toThrow(/API_PORT/);
  });

  it("takes NODE_ENV as one of three", () => {
    for (const NODE_ENV of ["development", "production", "test"])
      expect(parseSettings({ NODE_ENV }, { dev: true }).NODE_ENV).toBe(NODE_ENV);
    expect(() => parseSettings({ NODE_ENV: "prod" }, { dev: true })).toThrow(/NODE_ENV/);
  });
});

/**
 * Runtime R3-3: the jobs worker runs its slots on the request pool, so a pool of 2 to 5 let jobs
 * hold every client while requests and lease renewals waited.
 */
describe("DATABASE_POOL_MAX", () => {
  it("refuses a pool too small for the worker's slots and requests, saying why", () => {
    expect(() => parseSettings({ DATABASE_POOL_MAX: "7" }, { dev: true })).toThrow(
      /DATABASE_POOL_MAX must be at least 8: the jobs worker's 4 slots/,
    );
    expect(parseSettings({ DATABASE_POOL_MAX: "8" }, { dev: true }).DATABASE_POOL_MAX).toBe(8);
    expect(parseSettings({}, { dev: true }).DATABASE_POOL_MAX).toBe(10);
  });
});

describe("the settings every profile reads (C-21)", () => {
  it("gives defaults to the dev profile only and resolves directories from the repository root", () => {
    const dev = parseSettings({ OFRECORD_DATA_DIR: "tmp/data" }, { dev: true });
    expect(dev.OFRECORD_DATA_DIR).toBe(join(repoRoot, "tmp/data"));
    expect(dev.OFRECORD_DOCUMENTS_DIR).toBe(join(repoRoot, "dev/documents"));
    expect(() => parseSettings({}, { dev: false })).toThrow(/OIDC_ISSUER/);
    expect(() => parseSettings({}, { dev: false })).toThrow(/MAILPIT_URL/);
  });

  it("takes an empty public address as unset", () => {
    expect(parseSettings({ OFRECORD_PUBLIC_URL: "" }, { dev: true }).OFRECORD_PUBLIC_URL).toBe(
      "http://localhost:3000",
    );
  });

  it("parses the sender address", () => {
    expect(parseEmailAddress("OfRecord <no-reply@ofrecord.local>")).toEqual({
      address: "no-reply@ofrecord.local",
      name: "OfRecord",
    });
    expect(parseEmailAddress("no-reply@ofrecord.local")).toEqual({
      address: "no-reply@ofrecord.local",
    });
    expect(parseEmailAddress("<a@b>")).toEqual({ address: "a@b" });
  });
});
