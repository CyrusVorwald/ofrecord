import { evaluate, jobFailure } from "@ofrecord/engine";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { loadRequirementSpec } from "../../cases/catalog.ts";
import { loadCase } from "../../cases/load-state.ts";
import { repairProjections } from "../../cases/projections.ts";
import { noticeOverdue } from "../../notifications/index.ts";
import { scopeOf } from "../../scope.ts";
import { one, rows } from "../../session/index.ts";
import { defineJobKind } from "../define.ts";

/**
 * A wake-up call for a deadline (docs/case-model.md, Execution core), read against the engine's
 * evaluation when it fires, never a stored status. Jobs queued before `kind` existed are `due`.
 */
export const deadline = defineJobKind({
  name: "deadline",
  payload: z.object({
    case_id: z.string(),
    case_requirement_id: z.string(),
    kind: z.enum(["due", "escalate"]).default("due"),
    /** The instant it fires for: the deadline, or for `escalate` when the escalation is due. */
    due_at: z.string(),
  }),
  key: (p) => `deadline:${p.case_requirement_id}:${p.kind}:${p.due_at}`,
  maxAttempts: 3,
  leaseSeconds: 60,
  async handler(ctx, job) {
    const { case_id: caseId, case_requirement_id: rowId } = job.payload;
    // The repair opens the escalation's Assignments once it is in force, and nothing before or twice.
    if (job.payload.kind === "escalate") {
      await repairProjections(ctx, scopeOf(ctx), caseId);
      return;
    }
    const found = await one<{ requirement_id: string }>(
      ctx.tx,
      sql`SELECT requirement_id FROM case_requirements WHERE id = ${rowId}`,
    );
    if (!found) return;
    const loaded = await loadCase(ctx, { caseId });
    const id = found.requirement_id;
    const requirement = evaluate(loaded.state, ctx.now).requirements.find((r) => r.id === id);
    // Overdue under the deadline it was queued for; one that moved since has a job of its own.
    if (!requirement?.overdue || requirement.dueAt !== new Date(job.payload.due_at).toISOString())
      return;
    const open = await rows<{ id: string; assignee_actor_id: string | null }>(
      ctx.tx,
      sql`SELECT id, assignee_actor_id FROM assignments WHERE case_requirement_id = ${rowId} AND status = 'open' ORDER BY id`,
    );
    ctx.emit([
      {
        type: "assignment.overdue",
        subjectId: rowId,
        projectId: loaded.projectId,
        caseId,
        payload: {
          case_id: caseId,
          requirement_id: id,
          due_at: requirement.dueAt,
          assignment_ids: open.map((a) => a.id),
          assignee_actor_ids: open.map((a) => a.assignee_actor_id),
        },
      },
    ]);
    await noticeOverdue(ctx, { caseId, requirementId: id, assignments: open });
  },
  async failure(ctx, job) {
    const spec = await loadRequirementSpec(ctx.tx, job.payload.case_requirement_id);
    const name = spec?.name ?? "a requirement";
    return {
      title: jobFailure.name("Deadline tracking", name),
      what: `track the deadline for ${name}`,
      caseId: job.payload.case_id,
    };
  },
});
