import { uuidv7 } from "@ofrecord/db/ids";
import { canonical, refusals } from "@ofrecord/engine";
import type { ProcessDefinition, ProjectDetail } from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/organization";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { notFound, refused } from "../errors.ts";
import { intakeRequires, lackedSlug, scheduleAuditWatch } from "../records/audit-watch.ts";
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
 * an Object without a fixed slug, the Subaward's too where it starts cases, or starts on a Process
 * whose intake Form has a `require` Check, since only a person submits past one.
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
         WHERE p.id = ${watch.process_id} AND p.project_id = ${projectId}`,
  );
  if (!process) throw notFound("That process was not found.");
  const lacked = await lackedSlug(ctx.tx, projectId, process, watch.starts_cases);
  if (lacked) throw refused({ code: "attribute-missing", message: lacked.said });
  if (watch.starts_cases && intakeRequires(process.definition))
    throw refused(refusals.intakeCheckRequired());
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
      // Each with its process's name, as the audit log says it (review S6).
      const named = async (w: Watch | null | undefined) => {
        if (!w) return null;
        const found = await one<{ name: string }>(
          ctx.tx,
          sql`SELECT name FROM processes WHERE id = ${w.process_id}`,
        );
        return { ...w, ...(found ? { process_name: found.name } : {}) };
      };
      await record(ctx, "settings.changed", "project", projectId, {
        setting: "audit_watch",
        from: await named(from),
        to: await named(to),
      });
    }
    // Saving starts the Organization's chain, keyed by the day, so a pending sweep is not doubled.
    if (to) await scheduleAuditWatch(ctx.tx, scopeOf(ctx));
    return projectDetail(ctx.tx, projectId);
  },
});

export const auditWatchOperations = [updateProjectAuditWatch];
