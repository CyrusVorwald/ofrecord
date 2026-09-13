import { sql } from "drizzle-orm";
import { rebuildCaseProjections } from "../../cases/projections.ts";
import { PROCESS_VERSION_JOB, processDocumentVersion } from "../../documents/index.ts";
import { emitEvents } from "../../events.ts";
import { one, rows } from "../../session/index.ts";
import type { JobKind } from "../worker.ts";

/**
 * The Phase 1 job kinds. A deadline re-checks at fire time (docs/case-model.md: deadlines are
 * durable jobs; docs/product-principles.md: nothing is silently overdue); projections rebuild on
 * request; a document version is processed after its bytes are confirmed.
 */
export const deadline: JobKind = {
  maxAttempts: 3,
  leaseSeconds: 60,
  async handler(ctx, job) {
    const requirementRowId = job.payload.case_requirement_id as string;
    const dueAt = new Date(job.payload.due_at as string);
    const requirement = await one<{
      id: string;
      case_id: string;
      requirement_id: string;
      status: string;
      due_at: Date | null;
    }>(
      ctx.tx,
      sql`SELECT id, case_id, requirement_id, status, due_at FROM case_requirements WHERE id = ${requirementRowId}`,
    );
    // Reopened, satisfied, withdrawn, or rescheduled since: nothing to say.
    if (
      requirement?.status !== "open" ||
      !requirement.due_at ||
      requirement.due_at.getTime() !== dueAt.getTime()
    )
      return;
    if (requirement.due_at > ctx.now) return;
    const ended = await one<{ final_state: string | null }>(
      ctx.tx,
      sql`SELECT final_state FROM cases WHERE id = ${requirement.case_id}`,
    );
    if (!ended || ended.final_state) return;
    const open = await rows<{ id: string; assignee_actor_id: string | null }>(
      ctx.tx,
      sql`SELECT id, assignee_actor_id FROM assignments WHERE case_requirement_id = ${requirement.id} AND status = 'open'`,
    );
    await emitEvents(
      ctx.tx,
      { organizationId: ctx.session.organizationId, actorId: ctx.actor.id, now: ctx.now },
      [
        {
          type: "assignment.overdue",
          subjectId: requirement.id,
          caseId: requirement.case_id,
          payload: {
            case_id: requirement.case_id,
            requirement_id: requirement.requirement_id,
            due_at: requirement.due_at.toISOString(),
            assignment_ids: open.map((a) => a.id),
            assignee_actor_ids: open.map((a) => a.assignee_actor_id),
          },
        },
      ],
    );
  },
};

export const rebuildProjections: JobKind = {
  maxAttempts: 3,
  leaseSeconds: 300,
  async handler(ctx, job) {
    await rebuildCaseProjections(ctx.tx, {
      caseId: job.payload.case_id as string,
      now: ctx.now,
      repair: true,
      by: ctx.actor.id,
    });
  },
};

export const processVersion: JobKind = {
  maxAttempts: 5,
  leaseSeconds: 600,
  async handler(ctx, job) {
    await processDocumentVersion(ctx, job.payload.document_version_id as string);
  },
};

export const jobKinds: Record<string, JobKind> = {
  deadline,
  "rebuild-projections": rebuildProjections,
  [PROCESS_VERSION_JOB]: processVersion,
};
