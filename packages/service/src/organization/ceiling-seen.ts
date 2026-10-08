import { uuidv7 } from "@ofrecord/db/ids";
import { sql } from "drizzle-orm";
import { above, checksCeilingInForce, offeredCeiling, storedSettings } from "../checks/ceiling.ts";
import { createNotice, noticeKey } from "../notifications/index.ts";
import { activeGrants, systemActorOf } from "../permissions.ts";
import { runInContext } from "../registry/context.ts";
import type { ServiceDeps } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { rows, withSession } from "../session/index.ts";
import { lockTx } from "../sql.ts";
import { record } from "./admin.ts";

/**
 * The notice as a profile raises its check ceiling (docs/assisted-submission.md, Privacy and data
 * handling; docs/deployment-profiles.md, Checks per shape). An Organization's ceiling in force
 * counts what the profile and the adapter offer at the value it was last told of
 * (`profile_ceiling_seen`), so a raise reaches it only in the transaction that records the notice,
 * as its System Actor: each active Member with `org.manage` is told when what the Organization
 * allows rises, and the change is audited as a settings change. A lowering is audited and tells no
 * one; a first sighting, an Organization from before the notice, is recorded silently. Run from the
 * worker's maintenance after it commits, each Organization on its own, a failure going to `onError`.
 */
export async function noticeCeilingChanges(
  deps: ServiceDeps,
  onError: (error: unknown) => void,
): Promise<number> {
  const unseen = await withSession(deps.db, { worker: true }, (tx) =>
    rows<{ id: string }>(
      tx,
      sql`SELECT o.id FROM organizations o LEFT JOIN organization_settings s ON s.organization_id = o.id
           WHERE s.profile_ceiling_seen IS DISTINCT FROM ${offeredCeiling(deps)} ORDER BY o.id`,
    ),
  );
  for (const { id } of unseen) await noticeCeilingChange(deps, id).catch(onError);
  return unseen.length;
}

/** Records the offered ceiling as seen by one Organization, as its System, telling it of a raise. */
export async function noticeCeilingChange(deps: ServiceDeps, organizationId: string) {
  const system = await withSession(deps.db, { organizationId }, (tx) =>
    systemActorOf(tx, organizationId),
  );
  if (!system) return;
  const actor = { id: system.id, kind: "system" as const, displayName: system.displayName };
  await runInContext(
    deps,
    { session: { organizationId, actorId: system.id }, actor, channel: "system" },
    { auditSubject: { kind: "operation", detail: { operation: "notice-ceiling-changes" } } },
    async (ctx) => {
      // Serializes with a change of the Organization's own setting, then checks again.
      await lockTx(ctx.tx, "organization_settings", organizationId);
      const from = (await storedSettings(ctx.tx, organizationId))?.profile_ceiling_seen ?? null;
      const to = offeredCeiling(ctx);
      if (from === to) return;
      const before = await checksCeilingInForce(ctx.tx, ctx, organizationId);
      await ctx.tx.execute(
        sql`INSERT INTO organization_settings (id, organization_id, profile_ceiling_seen, created_by_actor_id)
            VALUES (${uuidv7()}, ${organizationId}, ${to}, ${system.id})
            ON CONFLICT (organization_id) DO UPDATE SET profile_ceiling_seen = EXCLUDED.profile_ceiling_seen`,
      );
      if (from === null) return;
      const detail = { setting: "checks_ceiling_profile", from, to };
      const entry = await record(ctx, "settings.changed", "organization", organizationId, detail);
      const after = await checksCeilingInForce(ctx.tx, ctx, organizationId);
      if (!above(after.allowed, before.allowed)) return;
      // Each active Member who manages the whole Organization, told once of the raise the entry records.
      const managers = await rows<{ actor_id: string }>(
        ctx.tx,
        sql`SELECT DISTINCT g.actor_id FROM ${activeGrants} WHERE g.project_id IS NULL
             AND g.member_status = 'active' AND 'org.manage' = ANY(g.permissions) ORDER BY g.actor_id`,
      );
      for (const { actor_id } of managers)
        await createNotice(ctx.tx, scopeOf(ctx), {
          kind: "checks_ceiling_raised",
          key: noticeKey.ceilingRaised(entry, actor_id),
          actorId: actor_id,
          projectId: null,
          caseId: null,
          assignmentId: null,
          detail: { from: before.allowed, to: after.allowed },
        });
    },
  );
}
