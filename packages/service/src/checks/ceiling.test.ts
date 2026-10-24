import { randomUUID } from "node:crypto";
import { scriptedModel } from "@ofrecord/ports/testing";
import { type CheckRunView, type ChecksCeiling, checksCeilings } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ServiceDefaults } from "../registry/definition.ts";
import { rows } from "../session/index.ts";
import { bindQuote, purchaseWithChecks, quoteTotal, yesNoCheck } from "../testing/checks.ts";
import {
  createHarness,
  fails,
  type Harness,
  hasDatabase,
  type StartedCase,
} from "../testing/harness.ts";
import { checksCeilingInForce } from "./ceiling.ts";

describe.skipIf(!hasDatabase())("the check ceiling in force", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(async () => {
    await h?.close();
  });

  const models = {
    decide: scriptedModel(),
    advise: scriptedModel({ describe: { reportsConfidence: false } }),
    off: undefined,
  } as const;

  /** The harness's ports with `model`, or with none. */
  const withModel = (model: (typeof models)[keyof typeof models]) => {
    const { model: _held, ...ports } = h.deps.ports;
    return model ? { ...ports, model } : ports;
  };
  const inForce = (defaults: Partial<ServiceDefaults>, model: keyof typeof models = "decide") =>
    h.sql("admin", (tx) =>
      checksCeilingInForce(
        tx,
        {
          defaults: { ...h.deps.defaults, ...defaults },
          ports: withModel(models[model]),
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

describe.skipIf(!hasDatabase())("the ceiling on each run (A7)", () => {
  let h: Harness;
  let draft: (reason?: string) => Promise<{ items: CheckRunView[] }>;
  beforeAll(async () => {
    h = await createHarness();
    const { projectId, processId } = await purchaseWithChecks(h, {
      form: [yesNoCheck("held", [{ field: "reason" }], { setting: "require" })],
      documents: [{ ...quoteTotal, setting: "decide", threshold: 0.9 }],
    });
    draft = (reason = `Reason ${randomUUID()}`) =>
      h.run("run-checks", "requester", {
        project_id: projectId,
        process_id: processId,
        form: "purchase-request",
        values: { reason },
      });
  });
  afterAll(async () => {
    await h?.close();
  });
  const setting = (checks_ceiling: ChecksCeiling | null) =>
    h.run("update-organization-settings", "admin", { checks_ceiling });
  const stored = async () =>
    (await h.sql("requester", (tx) => rows(tx, sql`SELECT id FROM check_runs`))).length;

  it("runs nothing and stores nothing at off or with no adapter, and a case starts as before", async () => {
    const counting = scriptedModel();
    h.useModel(counting);
    await setting("off");
    await fails(draft(), "checks-unavailable", "Checks are unavailable in this deployment.");
    await setting(null);
    h.useModel(undefined);
    await fails(draft(), "checks-unavailable");
    expect(counting.calls).toHaveLength(0);
    expect(await stored()).toBe(0);
    expect((await h.startPurchase<StartedCase>({ amount: "100" })).case.final_state).toBeNull();
  });

  it("holds each run's setting in force at the ceiling, beside the setting as authored", async () => {
    h.useModel(scriptedModel());
    await setting("advise");
    expect((await draft()).items[0]).toMatchObject({
      setting_authored: "require",
      setting_in_force: "advise",
    });
    await setting("require");
    const started = await h.startPurchase<StartedCase>({ amount: "1250.00" });
    await bindQuote(h, started.case.id, "Total 1,250.00");
    const ran = await h.run<{ items: CheckRunView[] }>("run-checks", "requester", {
      project_id: h.organization.projectId,
      case_id: started.case.id,
      requirement_id: "documents",
    });
    expect(ran.items[0]).toMatchObject({ setting_authored: "decide", setting_in_force: "require" });
    // A model that reports no confidence is capped at advise and read as it answers.
    h.useModel(scriptedModel({ describe: { reportsConfidence: false } }));
    expect((await draft()).items[0]).toMatchObject({
      setting_in_force: "advise",
      confidence: null,
      result: "clear",
    });
  });

  it("asks again over the same inputs once the ceiling in force changes", async () => {
    const m = scriptedModel();
    h.useModel(m);
    await setting("require");
    const first = (await draft("Same reason")).items[0];
    expect(first).toMatchObject({ setting_in_force: "require" });
    expect((await draft("Same reason")).items[0]?.id).toBe(first?.id);
    await setting("advise");
    const lowered = (await draft("Same reason")).items[0];
    expect(lowered).toMatchObject({ setting_in_force: "advise" });
    expect(lowered?.id).not.toBe(first?.id);
    expect(m.calls).toHaveLength(2);
    await setting(null);
  });
});
