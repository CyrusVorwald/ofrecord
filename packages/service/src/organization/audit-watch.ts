import { uuidv7 } from "@ofrecord/db/ids";
import { canonical } from "@ofrecord/engine";
import type { ProcessDefinition, ProjectDetail } from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/organization";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { notFound, refused } from "../errors.ts";
import { missingSlug, scheduleAuditWatch } from "../records/audit-watch.ts";
import { attributesOfObject } from "../records/values.ts";
import { implement, type OperationContext } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { one, type Tx } from "../session/index.ts";
import { lockTx } from "../sql.ts";
import { projectColumns, record } from "./admin.ts";

/** A Project's single audit watch (docs/public-records-plan.md, The setting and the watch). */
type Watch = { process_id: string; starts_cases: boolean };

/** One Project with its single audit watch, null when off, as `get-project` answers it. */
export async function projectDetail(
  tx: Tx,
  projectId: string,
): Promise<z.input<typeof ProjectDetail>> {
  const project = await one<z.input<typeof ProjectDetail>>(
    tx,
    sql`SELECT ${projectColumns}, (SELECT json_build_object('process_id', w.process_id, 'starts_cases', w.starts_cases)
          FROM project_audit_watches w WHERE w.project_id = projects.id) AS audit_watch FROM projects WHERE id = ${projectId}`,
  );
  if (!project) throw notFound("That project was not found.");
  return project;
}

/**
 * Refuses a watch the deployment or the Process cannot keep: no registry while it starts no cases,
 * an Object without a fixed slug, or starts on a Process whose intake Form has a `require` Check,
 * since only a person submits past one.
 */
async function refuseWatch(ctx: OperationContext, projectId: string, watch: Watch) {
  if (!ctx.ports.auditFilings && !watch.starts_cases)
    throw refused({
      code: "registry-unavailable",
      message: "This deployment does not read the FAC.",
    });
  const process = await one<{ object_id: string; name: string; definition: ProcessDefinition }>(
    ctx.tx,
    sql`SELECT p.object_id, o.name, v.definition FROM processes p
          JOIN objects o ON o.id = p.object_id JOIN process_versions v ON v.id = p.current_version_id
         WHERE p.id = ${watch.process_id} AND p.project_id = ${projectId} AND p.archived_at IS NULL`,
  );
  if (!process) throw notFound("That process was not found.");
  const missing = missingSlug(await attributesOfObject(ctx.tx, process.object_id));
  if (missing)
    throw refused({
      code: "attribute-missing",
      message: `${process.name} needs an attribute with the slug ${missing}.`,
    });
  const { forms, intake } = process.definition;
  const held = forms?.find((f) => f.form === intake)?.checks.some((c) => c.setting === "require");
  if (watch.starts_cases && held)
    throw refused({
      code: "intake-check-required",
      message:
        "Only a person can start a case of this process, since its intake form has a check set to require.",
    });
}

const updateProjectAuditWatch = implement(contracts.updateProjectAuditWatch, {
  scope: "project",
  async handler(ctx, input) {
    const { project_id: projectId, audit_watch: to } = input;
    if (to) await refuseWatch(ctx, projectId, to);
    // Serializes changes, so each audit entry names the watch it replaced.
    await lockTx(ctx.tx, "project_audit_watches", projectId);
    const { audit_watch: from } = await projectDetail(ctx.tx, projectId);
    if (canonical(from) !== canonical(to)) {
      await ctx.tx.execute(
        to
          ? sql`INSERT INTO project_audit_watches (id, organization_id, project_id, process_id, starts_cases, created_by_actor_id)
                VALUES (${uuidv7()}, ${ctx.session.organizationId}, ${projectId}, ${to.process_id}, ${to.starts_cases}, ${ctx.actor.id})
                ON CONFLICT (project_id) DO UPDATE SET process_id = EXCLUDED.process_id, starts_cases = EXCLUDED.starts_cases`
          : sql`DELETE FROM project_audit_watches WHERE project_id = ${projectId}`,
      );
      await record(ctx, "settings.changed", "project", projectId, {
        setting: "audit_watch",
        from,
        to,
      });
    }
    // Saving starts the Organization's chain, keyed by the day, so a pending sweep is not doubled.
    if (to) await scheduleAuditWatch(ctx.tx, scopeOf(ctx));
    return projectDetail(ctx.tx, projectId);
  },
});

export const auditWatchOperations = [updateProjectAuditWatch];
