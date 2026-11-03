import { uuidv7 } from "@ofrecord/db/ids";
import type { ChecksCeiling } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { checksCeilingInForce, offeredCeiling, storedSettings } from "../checks/ceiling.ts";
import { createWorker } from "../jobs/worker.ts";
import { asSystem } from "../permissions.ts";
import type { ServiceDefaults, ServiceDeps } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { rows, withSession } from "../session/index.ts";
import { createHarness, type Harness, hasDatabase } from "../testing/harness.ts";
import { noticeCeilingChange } from "./ceiling-seen.ts";
import { addGrants } from "./writes.ts";

/**
 * The notice as a profile raises its check ceiling (docs/assisted-submission.md, Privacy and data
 * handling): a raise of what the profile and the adapter offer reaches an Organization only as its
 * active administrators are told, once, of what it allowed and allows now; a lowering is audited
 * alone; a first sighting is silent and a new Organization is seeded; an Organization at off, or
 * whose own setting is lower, is not told; and one Organization's failure leaves the maintenance
 * and the others done. Each case sets the Organization's starting values itself.
 */
describe.skipIf(!hasDatabase())("the notice as a profile raises its ceiling", () => {
  let h: Harness;
  let organizationId: string;
  beforeAll(async () => {
    h = await createHarness();
    organizationId = h.organization.organizationId;
    // These tests read each notice as sent at once, not held for the daily summary.
    await h.noticesAtOnce();
  });
  afterAll(async () => {
    await h?.close();
  });

  const at = (
    checks_ceiling: ChecksCeiling,
    extra: Partial<ServiceDefaults> = {},
  ): ServiceDeps => ({
    ...h.deps,
    defaults: { ...h.deps.defaults, checks_ceiling, ...extra },
  });
  const tell = (deps: ServiceDeps) => noticeCeilingChange(deps, organizationId);
  const inForce = (deps: ServiceDeps) =>
    h.sql("system", (tx) => checksCeilingInForce(tx, deps, organizationId));
  const notices = (id = organizationId, actorId = h.people.admin.id) =>
    withSession(h.db, { organizationId: id, actorId }, (tx) =>
      // As the System Actor, which reads every notice (ADR 0012).
      asSystem(tx, { organizationId: id }, (inner) =>
        rows<{ actor_id: string; detail: unknown; project_id: string | null }>(
          inner,
          sql`SELECT actor_id, detail, project_id FROM notifications
               WHERE kind = 'checks_ceiling_raised' AND organization_id = ${id} ORDER BY created_at, id`,
        ),
      ),
    );
  /** The Organization last told of `seen`, with its own setting `own`: what `fn` then audits and notices. */
  const from = async (
    seen: ChecksCeiling | null,
    own: ChecksCeiling | null,
    fn: () => Promise<unknown>,
  ) => {
    await h.sql("admin", (tx) =>
      tx.execute(
        sql`UPDATE organization_settings SET profile_ceiling_seen = ${seen}, checks_ceiling = ${own}
             WHERE organization_id = ${organizationId}`,
      ),
    );
    const audited = (await h.auditDetails("settings.changed", organizationId)).length;
    const told = (await notices()).length;
    await fn();
    return {
      audited: (await h.auditDetails("settings.changed", organizationId)).slice(audited),
      notices: (await notices()).slice(told),
    };
  };
  const raise = { setting: "checks_ceiling_profile", from: "require", to: "decide" };

  it("seeds a new Organization with what is offered, so it never sees a raise silently", async () => {
    const created = await h.service.createOrganization({
      name: "Seeded",
      slug: `seeded-${h.slug}`,
      admin: { email: "seeded@example.com", displayName: "Sam Seeded" },
    });
    const session = { organizationId: created.organizationId, actorId: created.systemActorId };
    const seen = await withSession(h.db, session, (tx) =>
      storedSettings(tx, created.organizationId),
    );
    expect(seen?.profile_ceiling_seen).toBe(offeredCeiling(h.deps));
  });

  it("records a first sighting silently", async () => {
    expect(await from(null, null, () => tell(at("decide")))).toEqual({ audited: [], notices: [] });
    expect(await inForce(at("decide"))).toMatchObject({ ceiling: "decide" });
  });

  it("keeps the ceiling in force at the value told until the pass, then tells and audits once", async () => {
    const seen = await from("require", null, async () => {
      // The operator raised the profile; the settings show it, and nothing runs above what was told.
      expect(await inForce(at("decide"))).toMatchObject({ profile: "decide", ceiling: "require" });
      await tell(at("decide"));
      expect(await inForce(at("decide"))).toMatchObject({ ceiling: "decide" });
      await tell(at("decide"));
    });
    expect(seen).toEqual({
      audited: [raise],
      notices: [
        {
          actor_id: h.people.admin.id,
          detail: { from: "require", to: "decide" },
          project_id: null,
        },
      ],
    });
    await h.drain();
    const [mail] = (await h.mailTo("admin")).filter((m) => m.subject.startsWith("Checks can"));
    expect(mail?.subject).toBe(`Checks can do more in Org ${h.slug}`);
    expect(mail?.text).toContain(
      `This deployment now allows checks up to decide in Org ${h.slug}; before, require.`,
    );
    expect(mail?.text).toContain("return_to=%2Fsettings%2Forganization");
  });

  it("gates and tells a model newly configured as a raise of the profile", async () => {
    const seen = await from("off", null, async () => {
      // Told when no model answered: nothing runs until the Organization is told of the model.
      expect(await inForce(at("decide"))).toMatchObject({ ceiling: "off" });
      await tell(at("decide"));
    });
    expect(seen.audited).toEqual([{ ...raise, from: "off" }]);
    expect(seen.notices.map((n) => n.detail)).toEqual([{ from: "off", to: "decide" }]);
  });

  it("audits a lowering and tells no one", async () => {
    const seen = await from("decide", null, async () => {
      await tell(at("advise"));
      expect(await inForce(at("advise"))).toMatchObject({ ceiling: "advise" });
    });
    expect(seen).toEqual({ audited: [{ ...raise, from: "decide", to: "advise" }], notices: [] });
  });

  it("audits and does not tell an Organization still at off, or one whose own setting is lower", async () => {
    const customerRun = at("decide", { checks_organization_default: "off" });
    expect(await from("require", null, () => tell(customerRun))).toEqual({
      audited: [raise],
      notices: [],
    });
    expect(await inForce(customerRun)).toMatchObject({ ceiling: "off" });
    expect(await from("require", "advise", () => tell(at("decide")))).toEqual({
      audited: [raise],
      notices: [],
    });
  });

  it("tells what the Organization allowed and allows, not the profile's values", async () => {
    const seen = await from("advise", "require", () => tell(at("decide")));
    expect(seen.notices.map((n) => n.detail)).toEqual([{ from: "advise", to: "require" }]);
  });

  it("tells only active administrators of the whole Organization, and drops a notice once its recipient no longer is one", async () => {
    // Admin over one Project, which the operations refuse, as a grant written before that rule.
    const roleId = await h.roleId("Admin");
    await h.inContext("admin", (ctx) =>
      addGrants(ctx.tx, scopeOf(ctx), h.people.reviewer.memberId, [
        { roleId, projectId: h.organization.projectId },
      ]),
    );
    await h.grantRole("approver", "Admin", null);
    const restore = await h.removeMember("approver");
    await h.grantRole("requester", "Admin", null);
    try {
      const seen = await from("require", null, () => tell(at("decide")));
      expect(seen.notices.map((n) => n.actor_id).sort()).toEqual(
        [h.people.admin.id, h.people.requester.id].sort(),
      );
      await h.revokeGrants("requester", { role: "Admin", projectId: null });
      await h.drain();
      const dropped = await h.sql("system", (tx) =>
        rows<{ drop_reason: string | null }>(
          tx,
          sql`SELECT drop_reason FROM notifications WHERE kind = 'checks_ceiling_raised' AND actor_id = ${h.people.requester.id}`,
        ),
      );
      expect(dropped.map((d) => d.drop_reason)).toEqual(["not_eligible"]);
    } finally {
      await restore();
      await h.revokeGrants("approver", { role: "Admin", projectId: null });
      await h.revokeGrants("reviewer", { role: "Admin" });
    }
  });

  it("audits and tells once when two passes run at once", async () => {
    const seen = await from("require", null, () =>
      Promise.all([tell(at("decide")), tell(at("decide"))]),
    );
    expect(seen.audited).toEqual([raise]);
    expect(seen.notices).toHaveLength(1);
  });

  it("leaves the purges and the other Organizations done when one Organization fails", async () => {
    const other = await h.service.createOrganization({
      name: "Other",
      slug: `other-${h.slug}`,
      admin: {
        email: "other@example.com",
        displayName: "Oli Other",
        issuer: "https://idp.test",
        subject: `other-${h.slug}`,
      },
    });
    const key = `purge-ceiling-${h.slug}`;
    const fail = `fail_${h.slug.replaceAll("-", "_")}`;
    await h.sql("admin", (tx) =>
      tx.execute(
        sql`INSERT INTO idempotency_keys (id, organization_id, actor_id, key, operation, request_hash, started_at, expires_at, created_by_actor_id)
            VALUES (${uuidv7()}, ${organizationId}, ${h.people.admin.id}, ${key}, 'create-document', encode(sha256(convert_to(gen_random_uuid()::text, 'UTF8')), 'hex'), now() - interval '1 day', now() - interval '1 hour', ${h.people.admin.id})`,
      ),
    );
    for (const [id, actorId] of [
      [organizationId, h.people.admin.id],
      [other.organizationId, other.systemActorId],
    ] as const)
      await withSession(h.db, { organizationId: id, actorId }, (tx) =>
        tx.execute(
          sql`UPDATE organization_settings SET profile_ceiling_seen = 'require', checks_ceiling = NULL WHERE organization_id = ${id}`,
        ),
      );
    // This Organization's audit entry fails, as a broken row would.
    await h.db.transaction(async (tx) => {
      await tx.execute(
        sql.raw(`CREATE FUNCTION ${fail}() RETURNS trigger LANGUAGE plpgsql AS $$
                 BEGIN RAISE EXCEPTION 'broken'; END $$`),
      );
      await tx.execute(
        sql.raw(`CREATE TRIGGER ${fail} BEFORE INSERT ON audit_events FOR EACH ROW
                 WHEN (NEW.organization_id = '${organizationId}' AND NEW.kind = 'settings.changed')
                 EXECUTE FUNCTION ${fail}()`),
      );
    });
    const errors: unknown[] = [];
    try {
      const worker = createWorker({
        ...h.deps,
        kinds: {},
        id: `ceiling-${h.slug}`,
        onError: (_where, error) => errors.push(error),
      });
      expect((await worker.maintenance())?.keys).toBeGreaterThanOrEqual(1);
      expect(errors.map((e) => String((e as Error).cause)).join()).toContain("broken");
      expect(
        (await notices(other.organizationId, other.systemActorId)).map((n) => n.detail),
      ).toEqual([{ from: "require", to: "decide" }]);
      expect(
        await h.sql("admin", (tx) =>
          rows(tx, sql`SELECT id FROM idempotency_keys WHERE key = ${key}`),
        ),
      ).toEqual([]);
    } finally {
      await h.db.transaction(async (tx) => {
        await tx.execute(sql.raw(`DROP TRIGGER ${fail} ON audit_events`));
        await tx.execute(sql.raw(`DROP FUNCTION ${fail}()`));
      });
    }
  });
});
