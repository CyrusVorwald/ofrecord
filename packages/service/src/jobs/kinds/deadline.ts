import { sql } from "drizzle-orm";
import { z } from "zod";
import { loadRequirementSpec } from "../../cases/sign-in.ts";
import { emitEvents } from "../../events.ts";
import { noticeOverdue } from "../../notifications/index.ts";
import { scopeOf } from "../../scope.ts";
import { one, rows } from "../../session/index.ts";
import { defineJobKind } from "../define.ts";

/**
 * A deadline re-checks at fire time (docs/case-model.md: deadlines are durable jobs;
 * docs/product-principles.md: nothing is silently overdue). Opening an Assignment whose due date
 * is still to come enqueues one, keyed by the Requirement row and the due date.
 */
export const deadline = defineJobKind({
  name: "deadline",
  payload: z.object({ case_id: z.string(), case_requirement_id: z.string(), due_at: z.string() }),
  key: (p) => `deadline:${p.case_requirement_id}:${p.due_at}`,
  maxAttempts: 3,
  leaseSeconds: 60,
  async handler(ctx, job) {
    const dueAt = new Date(job.payload.due_at);
    const requirement = await one<{
      id: string;
      case_id: string;
      requirement_id: string;
      status: string;
      due_at: Date | null;
    }>(
      ctx.tx,
      sql`SELECT id, case_id, requirement_id, status, due_at FROM case_requirements WHERE id = ${job.payload.case_requirement_id}`,
    );
    // Reopened, satisfied, withdrawn, or rescheduled since: nothing to say.
    if (
      requirement?.status !== "open" ||
      !requirement.due_at ||
      requirement.due_at.getTime() !== dueAt.getTime()
    )
      return;
    if (requirement.due_at > ctx.now) return;
    const ended = await one<{ final_state: string | null; project_id: string }>(
      ctx.tx,
      sql`SELECT final_state, project_id FROM cases WHERE id = ${requirement.case_id}`,
    );
    if (!ended || ended.final_state) return;
    const open = await rows<{ id: string; assignee_actor_id: string | null }>(
      ctx.tx,
      sql`SELECT id, assignee_actor_id FROM assignments WHERE case_requirement_id = ${requirement.id} AND status = 'open'`,
    );
    await emitEvents(ctx.tx, scopeOf(ctx), [
      {
        type: "assignment.overdue",
        subjectId: requirement.id,
        projectId: ended.project_id,
        caseId: requirement.case_id,
        payload: {
          case_id: requirement.case_id,
          requirement_id: requirement.requirement_id,
          due_at: requirement.due_at.toISOString(),
          assignment_ids: open.map((a) => a.id),
          assignee_actor_ids: open.map((a) => a.assignee_actor_id),
        },
      },
    ]);
    await noticeOverdue(ctx, {
      caseId: requirement.case_id,
      requirementId: requirement.requirement_id,
      assignments: open,
    });
  },
  async failure(ctx, job) {
    const spec = await loadRequirementSpec(ctx.tx, job.payload.case_requirement_id);
    const name = spec?.name ?? "a requirement";
    return {
      title: `Deadline tracking failed: ${name}`,
      what: `track the deadline for ${name}`,
      caseId: job.payload.case_id,
    };
  },
});
