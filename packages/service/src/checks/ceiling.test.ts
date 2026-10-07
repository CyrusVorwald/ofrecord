import { scriptedModel } from "@ofrecord/ports/testing";
import { type ChecksCeiling, checksCeilings } from "@ofrecord/schemas";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ServiceDefaults } from "../registry/definition.ts";
import { createHarness, type Harness, hasDatabase } from "../testing/harness.ts";
import { checksCeilingInForce } from "./ceiling.ts";

describe.skipIf(!hasDatabase())("the check ceiling in force", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(async () => {
    await h.close();
  });

  const models = {
    decide: scriptedModel(),
    advise: scriptedModel({ describe: { reportsConfidence: false } }),
    off: {},
  } as const;

  const inForce = (defaults: Partial<ServiceDefaults>, model: keyof typeof models = "decide") =>
    h.sql("admin", (tx) =>
      checksCeilingInForce(
        tx,
        {
          defaults: { ...h.deps.defaults, ...defaults },
          ports: { ...h.deps.ports, model: models[model] },
        },
        h.organization.organizationId,
      ),
    );
  const setting = (checks_ceiling: ChecksCeiling | null) =>
    h.run("update-organization-settings", "admin", { checks_ceiling });

  it("is the lowest of the Organization's setting, the profile's, and the adapter's", async () => {
    const rank = (c: ChecksCeiling) => checksCeilings.indexOf(c);
    for (const organization of checksCeilings) {
      await setting(organization);
      for (const profile of checksCeilings)
        for (const adapter of ["decide", "advise", "off"] as const) {
          const expected =
            checksCeilings[Math.min(rank(organization), rank(profile), rank(adapter))];
          const got = await inForce({ checks_ceiling: profile }, adapter);
          expect(got, `${organization} ${profile} ${adapter}`).toMatchObject({
            ceiling: expected,
            organizationSetting: organization,
            profile,
            adapter,
          });
        }
    }
  });

  it("follows the profile when unset in dev and SaaS, even after the profile is lowered", async () => {
    await setting(null);
    expect(await inForce({ checks_ceiling: "require" })).toMatchObject({
      ceiling: "require",
      organizationSetting: null,
      organizationDefault: "require",
    });
    expect(await inForce({ checks_ceiling: "advise" })).toMatchObject({ ceiling: "advise" });
  });

  it("is off when unset in a deployment the customer runs", async () => {
    await setting(null);
    const customerRun = { checks_ceiling: "require", checks_organization_default: "off" } as const;
    expect(await inForce(customerRun)).toMatchObject({
      ceiling: "off",
      organizationDefault: "off",
    });
    await setting("advise");
    expect(await inForce(customerRun)).toMatchObject({ ceiling: "advise" });
  });
});
