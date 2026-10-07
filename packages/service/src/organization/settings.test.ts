import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from "vitest";
import { rows } from "../session/index.ts";
import { createHarness, fails, type Harness, hasDatabase } from "../testing/harness.ts";

describe.skipIf(!hasDatabase())("organization settings", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness({ defaults: { checks_ceiling: "require" } });
  });
  afterAll(async () => {
    await h.close();
  });

  const update = (checks_ceiling: string | null, person: "admin" | "reviewer" = "admin") =>
    h.run("update-organization-settings", person, { checks_ceiling });
  const changes = () => h.auditDetails("settings.changed", h.organization.organizationId);
  const events = () =>
    h.sql("admin", (tx) =>
      rows<{ project_id: string | null; payload: Record<string, unknown> }>(
        tx,
        sql`SELECT project_id, payload FROM events
             WHERE type = 'organization.changed' AND subject_id = ${h.organization.organizationId}`,
      ),
    );

  it("reads the ceiling unset, with what unset means and the ceiling in force, to any member", async () => {
    expect(await h.run("get-organization-settings", "reviewer", {})).toEqual({
      checks_ceiling: null,
      checks_ceiling_default: "require",
      checks_ceiling_profile: "require",
      checks_ceiling_in_force: "require",
    });
  });

  it("serializes changes from the first, so each audit entry names the value it replaced", async () => {
    const values = ["off", "advise", "require"];
    await Promise.all(Array.from({ length: 9 }, (_, i) => update(values[i % 3] as string)));
    const entries = (await changes()) as { from: string | null; to: string }[];
    expect(entries[0]?.from).toBeNull();
    for (const [i, e] of entries.entries()) if (i) expect(e.from).toBe(entries[i - 1]?.to);
    await update(null);
  });

  it("needs org.manage to set the ceiling", async () => {
    await fails(update("off", "reviewer"), "not_permitted");
  });

  it("refuses a ceiling above the profile's", async () => {
    await fails(
      update("decide"),
      "checks-ceiling-above-profile",
      "This deployment allows check settings up to require.",
    );
  });

  it("keeps a stored value above a lowered profile, and refuses setting it again", async () => {
    await update("require");
    // The service reads the profile's defaults by reference.
    h.deps.defaults.checks_ceiling = "advise";
    onTestFinished(async () => {
      h.deps.defaults.checks_ceiling = "require";
      await update(null);
    });
    expect(await h.run("get-organization-settings", "admin", {})).toMatchObject({
      checks_ceiling: "require",
      checks_ceiling_in_force: "advise",
    });
    await fails(update("require"), "checks-ceiling-above-profile");
  });

  it("sets and unsets the ceiling, recording each change once, each with its event", async () => {
    const before = (await changes()).length;
    const announced = (await events()).length;
    expect(await update("advise")).toMatchObject({
      checks_ceiling: "advise",
      checks_ceiling_in_force: "advise",
    });
    expect(await update("advise")).toMatchObject({ checks_ceiling: "advise" });
    expect(await update(null)).toMatchObject({
      checks_ceiling: null,
      checks_ceiling_in_force: "require",
    });
    expect((await changes()).slice(before)).toEqual([
      { setting: "checks_ceiling", from: null, to: "advise" },
      { setting: "checks_ceiling", from: "advise", to: null },
    ]);
    // Organization-level, with no payload, as every administration event is.
    expect((await events()).slice(announced)).toEqual([
      { project_id: null, payload: {} },
      { project_id: null, payload: {} },
    ]);
  });

  it("replays a repeated idempotency key", async () => {
    const key = `settings-${Date.now()}`;
    const input = { checks_ceiling: "off" };
    const first = await h.runFull("update-organization-settings", "admin", input, {
      idempotencyKey: key,
    });
    const again = await h.runFull("update-organization-settings", "admin", input, {
      idempotencyKey: key,
    });
    expect(again).toEqual({ ...first, replayed: true });
    expect(first.body).toMatchObject({ checks_ceiling: "off", checks_ceiling_in_force: "off" });
  });
});
