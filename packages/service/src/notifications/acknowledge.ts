import type { Requirement } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { caseCommands, runCaseCommand } from "../cases/command.ts";
import { starterIdOf } from "../cases/starter.ts";
import { isServiceError } from "../errors.ts";
import { activeMembers, type Recipient } from "../members.ts";
import { activeGrants, asSystem, systemPermissions } from "../permissions.ts";
import { refuseArchived } from "../projects.ts";
import { inSavepoint, recorded } from "../registry/context.ts";
import type { OperationContext } from "../registry/definition.ts";
import { one, rows } from "../session/index.ts";
import { caseRecipients } from "./raise.ts";

/**
 * Acknowledgements OfRecord raises on a case to tell someone at once (wave 7): an access code
 * locked or still to set, each a task setting the code completes (`completedBy`), and a person who
 * cannot do what they were asked. Each is added through
 * `add-requirement` as the System, a nudge that holds nothing, as a delivery failure's is, so its
 * notice is sent at once and it waits in My work until ticked; a task to set a code is completed
 * by the System once the code is set (`completeTask`). In a savepoint, so an ended or archived case, a requirement already
 * there, or no one to ask leaves the caller's work standing.
 */

/** The Outcome by which the System records a task to set an access code done. */
const CODE_SET = "Code set";

/** A case as an acknowledgement on it reads it: its Project, who it is for, and whether it ended. */
export interface AckCase {
  id: string;
  project_id: string;
  created_by_actor_id: string;
  requested_for_actor_id: string | null;
  final_state: string | null;
}

export const ackCase = (ctx: OperationContext, caseId: string) =>
  one<AckCase>(
    ctx.tx,
    sql`SELECT id, project_id, created_by_actor_id, requested_for_actor_id, final_state FROM cases WHERE id = ${caseId}`,
  );

/** Whether an active Member may complete an assignment in the Project, so a notice reaches them. */
async function completes(ctx: OperationContext, actorId: string, projectId: string) {
  const found = await one<{ ok: boolean }>(
    ctx.tx,
    sql`SELECT bool_or('project.assignments.complete' = ANY(g.permissions)) AS ok FROM ${activeGrants}
         WHERE g.actor_id = ${actorId} AND (g.project_id IS NULL OR g.project_id = ${projectId})`,
  );
  return found?.ok === true;
}

/**
 * Who an acknowledgement asks, each able to complete it, since the send job drops a notice to anyone
 * who cannot: `first` when they are an active Member who can, else the case's starter
 * (`starterIdOf`) who can, else whoever manages the Project's assignments and can; `skip` is never
 * asked.
 */
export async function ackAssignees(
  ctx: OperationContext,
  c: AckCase,
  options: { first?: string; skip?: string } = {},
): Promise<Recipient[]> {
  const { first, skip } = options;
  if (first && first !== skip && (await completes(ctx, first, c.project_id))) {
    const found = await activeMembers(ctx.tx, [first]);
    if (found.length) return found;
  }
  const { assignees } = await caseRecipients(ctx, c, skip);
  if (assignees.length) return assignees;
  // The starter cannot complete it: those who manage the Project's assignments are asked.
  return (await caseRecipients(ctx, c, starterIdOf(c))).assignees.filter(
    (r) => r.actor_id !== skip,
  );
}

/** `fn` as the Organization's System inside the caller's transaction, as raised work runs. */
const asTheSystem = <T>(ctx: OperationContext, fn: (system: OperationContext) => Promise<T>) =>
  asSystem(ctx.tx, ctx.session, (tx, system) =>
    fn({
      ...ctx,
      tx,
      actor: { id: system.id, kind: "system", displayName: system.displayName },
      permissions: recorded(systemPermissions(), system.id),
      channel: "system",
    }),
  );

/** A refusal that means the acknowledgement cannot be added or withdrawn now, which the caller survives. */
const passes = (error: unknown) =>
  isServiceError(error, "refused") || isServiceError(error, "not_found");

/**
 * Adds an acknowledgement to the case for `to`; false when none was added: the case ended, no one is
 * asked, or one with the same id is there.
 */
export async function raiseAcknowledgement(
  ctx: OperationContext,
  c: AckCase,
  ack: {
    id: string;
    name: string;
    description: string;
    reason: string;
    to: Recipient[];
    /** A task an operation completes, which no one can acknowledge away (wave 7). */
    completedBy?: Requirement["completedBy"];
  },
): Promise<boolean> {
  if (c.final_state || !ack.to.length) return false;
  const requirement: Requirement = {
    id: ack.id,
    name: ack.name,
    kind: "acknowledgement",
    description: ack.description,
    satisfiedBy: { any: true },
    assignment: { members: ack.to.map((r) => r.email) },
    enforcement: "standard",
    nudge: true,
    // A task an operation completes ends as the System records it done, by this Outcome alone.
    ...(ack.completedBy
      ? { completedBy: ack.completedBy, outcomes: [{ name: CODE_SET, effect: "satisfies" }] }
      : {}),
  };
  try {
    await asTheSystem(ctx, (system) =>
      inSavepoint(system, async (inner) => {
        await refuseArchived(inner.tx, c.project_id);
        await runCaseCommand(inner, caseCommands["add-requirement"], {
          projectId: c.project_id,
          caseId: c.id,
          body: { requirement, reason: ack.reason },
        });
      }),
    );
    return true;
  } catch (error) {
    if (passes(error)) return false;
    throw error;
  }
}

/**
 * Records a task an operation completes as done, as the System, once the operation is done: the
 * history says it was completed, with `reason`, not withdrawn; nothing if it is not open.
 */
export async function completeTask(
  ctx: OperationContext,
  c: AckCase,
  task: { id: string; reason: string },
): Promise<void> {
  const open = await rows<{ id: string }>(
    ctx.tx,
    sql`SELECT id FROM case_requirements WHERE case_id = ${c.id} AND requirement_id = ${task.id}
          AND status IN ('open', 'blocked')`,
  );
  if (!open.length || c.final_state) return;
  try {
    await asTheSystem(ctx, (system) =>
      inSavepoint(system, (inner) =>
        runCaseCommand(inner, caseCommands.decide, {
          projectId: c.project_id,
          caseId: c.id,
          body: { requirement_id: task.id, outcome: CODE_SET, rationale: task.reason },
        }),
      ),
    );
  } catch (error) {
    if (!passes(error)) throw error;
  }
}
