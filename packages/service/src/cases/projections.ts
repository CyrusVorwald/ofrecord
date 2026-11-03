import { uuidv7 } from "@ofrecord/db/ids";
import {
  activeStages,
  type ClosedReason,
  closedReason,
  type Assignment as DesiredAssignment,
  desiredAssignments,
  evaluate,
} from "@ofrecord/engine";
import type { Evaluation } from "@ofrecord/schemas";
import { byCodeUnit } from "@ofrecord/schemas/order";
import { sql } from "drizzle-orm";
import { revokeLinksForAssignments } from "../auth/magic-links.ts";
import { queueRewritesOnClose } from "../chat/queue.ts";
import type { OutboundEvent } from "../events.ts";
import { scheduleReminders } from "../jobs/kinds/reminder.ts";
import {
  noticeKey,
  noticeOpenedAssignments,
  type OpenedAssignment,
  replaceableDrops,
} from "../notifications/index.ts";
import { activeGrants, asSystem } from "../permissions.ts";
import { caseUpdated, retitleCases } from "../records/display-name.ts";
import type { OperationContext } from "../registry/definition.ts";
import type { Scope } from "../scope.ts";
import { exactlyOne, rows, type Tx } from "../session/index.ts";
import { jsonb, textArray, uuidArray } from "../sql.ts";
import { RequirementCatalog } from "./catalog.ts";
import { repairInstant } from "./instant.ts";
import { type LoadedCase, loadCase } from "./load-state.ts";
import {
  differingColumns,
  type RequirementRow,
  requirementDiffers,
  requirementRecordset,
  requirementRows,
  updateRequirementRows,
} from "./requirement-rows.ts";
import { writeUnattended } from "./unattended.ts";

/**
 * The projections (docs/data-model.md, Projections): `case_requirements.status`, open
 * `assignments`, and the `cases` columns are derived from history and Decisions. A command writes
 * them as it runs; `projectionReport` recomputes them from the state and reports every difference;
 * `repairProjections` locks the Case and applies the report. Open Assignment rows are brought to
 * the desired set by one reconcile, which the command and the repair both run.
 */
export interface ProjectionReport {
  /**
   * Rows that differ from the evaluation in a column it decides (requirement-rows.ts), or are
   * missing (`row_id` null): the stored and expected status, the columns that differ, and the row
   * the repair writes.
   */
  requirements: {
    requirement_id: string;
    row_id: string | null;
    stored: string | null;
    expected: string;
    columns: string[];
    row: RequirementRow;
  }[];
  /** What reconciling the open Assignment rows would do. */
  assignments: Reconciled;
  case: {
    final_state: { stored: string | null; expected: string | null; endedAt: Date | null } | null;
    /** The active Stages stored on the row against the evaluation's, when they differ. */
    stage_ids: { stored: string[]; expected: string[] } | null;
  };
}

/** What reconciling a Case's open Assignment rows with the desired set did, or would do. */
export interface Reconciled {
  /** Rows opened, one per desired Assignment without an open row. */
  opened: (OpenedAssignment & Omit<DesiredAssignment, "via">)[];
  /** Open rows kept whose barred Actors the desired set changes, with the Actors they take. */
  updated: { id: string; barred: string[] }[];
  /**
   * Rows closed: not wanted, a duplicate of a kept row, or moved by a reassignment or to another
   * Role.
   */
  closed: {
    id: string;
    requirementId: string;
    assigneeActorId: string | null;
    reason: ClosedReason;
  }[];
}

export interface ReconcileInput {
  caseId: string;
  projectId: string;
  rowIdOf(requirementId: string): string | null;
  desired: DesiredAssignment[];
  /** The evaluation the desired set came from: why a row it no longer wants closes. */
  evaluation: Evaluation;
  /** The Requirements a `reassign` moved: their rows close as cancelled and open as reassigned. */
  reassigned: readonly string[];
  /** Actors whose rows close as cancelled: an uninstalled App's (ADR 0014, section 1). */
  cancelledActors?: readonly string[];
  /**
   * The entry a command records: its rows open with its transaction and close naming it. Null for
   * a repair, whose rows open and close at its own instant and name no entry, so a read as of an
   * earlier instant is unchanged.
   */
  historyId: string | null;
}

const assigneeKey = (requirementId: string, assignee: string | null, role: string | null) =>
  `${requirementId}:${assignee ?? "*"}:${role ?? ""}`;

const sameIds = (a: readonly string[], b: readonly string[]) =>
  [...a].sort(byCodeUnit).join() === [...b].sort(byCodeUnit).join();

/**
 * What bringing the Case's open Assignment rows to the desired set takes; reads only. A row is
 * matched by its Requirement, assignee, and Role, so a pool that now waits on another Role closes
 * and a new one opens. One open row per match is kept: one an emailed link still opens, so the
 * person keeps their way in, else the first by id. A kept row takes the desired barred Actors; every
 * other open row closes; a desired Assignment without a row opens one.
 */
async function planAssignments(tx: Tx, input: ReconcileInput, now: Date): Promise<Reconciled> {
  const open = await rows<{
    id: string;
    requirement_id: string;
    assignee_actor_id: string | null;
    assignee_role: string | null;
    barred_actor_ids: string[];
    linked: boolean;
  }>(
    tx,
    sql`SELECT a.id, cr.requirement_id, a.assignee_actor_id, a.assignee_role, a.barred_actor_ids,
               EXISTS (SELECT 1 FROM magic_links l WHERE l.assignment_id = a.id AND l.used_at IS NULL
                          AND l.revoked_at IS NULL AND l.expires_at > ${now}) AS linked
          FROM assignments a JOIN case_requirements cr ON cr.id = a.case_requirement_id
         WHERE a.case_id = ${input.caseId} AND a.status = 'open'`,
  );
  const wanted = new Map(
    input.desired.map((a) => [
      assigneeKey(a.requirementId, a.assigneeActorId, a.assigneeRole ?? null),
      a,
    ]),
  );
  const moved = new Set(input.reassigned);
  const plan: Reconciled = { opened: [], updated: [], closed: [] };
  const kept = new Set<string>();
  const byLinkThenId = [...open].sort(
    (x, y) => Number(y.linked) - Number(x.linked) || byCodeUnit(x.id, y.id),
  );
  for (const row of byLinkThenId) {
    const key = assigneeKey(row.requirement_id, row.assignee_actor_id, row.assignee_role);
    const want = wanted.get(key);
    if (want && !kept.has(key)) {
      kept.add(key);
      const barred = want.barredActorIds ?? [];
      if (!sameIds(row.barred_actor_ids, barred)) plan.updated.push({ id: row.id, barred });
      continue;
    }
    const { requirement_id: requirementId, assignee_actor_id: assigneeActorId } = row;
    // A duplicate of a kept row, or a reassignment's, is cancelled; else the evaluation says why.
    const reason: ClosedReason =
      want ||
      moved.has(requirementId) ||
      (assigneeActorId !== null && input.cancelledActors?.includes(assigneeActorId))
        ? "cancelled"
        : closedReason(input.evaluation, { requirementId, assigneeActorId });
    plan.closed.push({ id: row.id, requirementId, assigneeActorId, reason });
  }
  plan.opened = [...wanted]
    .filter(([key]) => !kept.has(key))
    .map(([, { via, ...a }]) => ({
      ...a,
      id: uuidv7(),
      via: moved.has(a.requirementId) ? "reassigned" : (via ?? "created"),
    }));
  return plan;
}

/** Writes a plan: opens, updates, and closes the rows, and revokes the emailed links of those that closed. */
async function applyAssignments(
  tx: Tx,
  scope: Scope,
  input: ReconcileInput,
  plan: Reconciled,
): Promise<void> {
  const { historyId } = input;
  // Every row opens at its operation's instant, from the clock, as its history entry and a Role
  // grant are stamped: a read as of an instant compares them, and a repair compares a grant with
  // the Assignment it may tell of (`openPoolAssignments`), so all are on one clock.
  const openedAt = sql`${scope.now}::timestamptz`;
  if (plan.opened.length) {
    const opened = plan.opened.map((a) => ({ ...a, row: input.rowIdOf(a.requirementId) }));
    await tx.execute(
      sql`INSERT INTO assignments (id, organization_id, project_id, case_id, case_requirement_id, assignee_actor_id, assignee_role, barred_actor_ids, due_at, status, created_at, updated_at, created_by_actor_id)
          SELECT o.id, ${scope.organizationId}::uuid, ${input.projectId}::uuid, ${input.caseId}::uuid, o."row", o."assigneeActorId", o."assigneeRole",
                 COALESCE(o."barredActorIds", '{}'), o."dueAt", 'open', ${openedAt}, ${openedAt}, ${scope.actorId}::uuid
            FROM jsonb_to_recordset(${jsonb(opened)}) AS o(id uuid, "row" uuid, "assigneeActorId" uuid, "assigneeRole" text, "barredActorIds" uuid[], "dueAt" timestamptz)`,
    );
  }
  if (plan.updated.length) {
    await tx.execute(
      sql`UPDATE assignments a SET barred_actor_ids = u.barred
            FROM jsonb_to_recordset(${jsonb(plan.updated)}) AS u(id uuid, barred uuid[])
           WHERE a.id = u.id`,
    );
  }
  if (plan.closed.length) {
    const closed = plan.closed.map((c) => ({ id: c.id, reason: c.reason }));
    await tx.execute(
      sql`UPDATE assignments a SET status = c.reason, completed_by_history_id = ${historyId}::uuid, closed_at = ${scope.now}::timestamptz
            FROM jsonb_to_recordset(${jsonb(closed)}) AS c(id uuid, reason text)
           WHERE a.id = c.id`,
    );
  }
  await revokeLinksForAssignments(
    tx,
    scope.now,
    plan.closed.map((c) => c.id),
  );
  await queueRewritesOnClose(
    tx,
    scope,
    input.caseId,
    plan.closed.map((c) => c.id),
  );
}

/**
 * Brings the Case's open Assignment rows to the desired set and answers what it did. `scope` is
 * who writes and the instant a close records.
 */
export async function reconcileAssignments(
  tx: Tx,
  scope: Scope,
  input: ReconcileInput,
): Promise<Reconciled> {
  const plan = await planAssignments(tx, input, scope.now);
  await applyAssignments(tx, scope, input, plan);
  return plan;
}

/**
 * The Assignment events of what a reconcile did (docs/api-surface.md, Events), each naming the row
 * it is about: `assignment.created` for a row opened, `assignment.closed` for a row closed, and
 * one `assignment.reassigned`, naming the Requirement row, for each Requirement a reassignment moved
 * or whose pool closed and opened again, now waiting on another Role.
 */
export function assignmentEvents(
  done: Reconciled,
  input: Pick<ReconcileInput, "caseId" | "projectId" | "rowIdOf" | "reassigned">,
): OutboundEvent[] {
  const pools = (list: { requirementId: string; assigneeActorId: string | null }[]) =>
    list.filter((a) => a.assigneeActorId === null).map((a) => a.requirementId);
  const closedPools = new Set(pools(done.closed));
  const moved = new Set([
    ...input.reassigned,
    ...pools(done.opened).filter((id) => closedPools.has(id)),
  ]);
  const event = (
    type: OutboundEvent["type"],
    subjectId: string,
    payload: Record<string, unknown>,
  ) => ({ type, subjectId, projectId: input.projectId, caseId: input.caseId, payload }) as const;
  const reassigned = new Set(
    [...done.opened, ...done.closed].map((a) => a.requirementId).filter((id) => moved.has(id)),
  );
  return [
    ...done.opened
      .filter((a) => !moved.has(a.requirementId))
      .map((a) =>
        event("assignment.created", a.id, {
          requirement_id: a.requirementId,
          assignee_actor_id: a.assigneeActorId,
        }),
      ),
    ...done.closed
      .filter((a) => !moved.has(a.requirementId))
      .map((a) =>
        event("assignment.closed", a.id, {
          requirement_id: a.requirementId,
          assignee_actor_id: a.assigneeActorId,
          reason: a.reason,
        }),
      ),
    // Its subject is the Requirement's row; `assignment_ids` names the rows that closed and opened,
    // so the delta can read each (ADR 0011).
    ...[...reassigned].map((id) =>
      event("assignment.reassigned", input.rowIdOf(id) ?? input.caseId, {
        requirement_id: id,
        assignment_ids: [...done.closed, ...done.opened]
          .filter((a) => a.requirementId === id)
          .map((a) => a.id),
      }),
    ),
  ];
}

/** What the projections should be against what they are; reads only. */
export async function projectionReport(
  tx: Tx,
  input: { caseId: string; now: Date },
): Promise<ProjectionReport> {
  const loaded = await loadCase({ tx, now: input.now }, { caseId: input.caseId });
  return (await reportFor(tx, loaded, input.now)).report;
}

/** The report, and the reconcile input and evaluation the repair applies it with. */
async function reportFor(
  tx: Tx,
  loaded: LoadedCase,
  now: Date,
): Promise<{ report: ProjectionReport; reconcile: ReconcileInput; evaluation: Evaluation }> {
  const evaluation = evaluate(loaded.state, now);
  const wanted = requirementRows(
    loaded.state,
    evaluation,
    (id) => loaded.requirementRowIds.get(id) ?? null,
  );
  const found = await rows<{
    requirement_id: string;
    row_id: string | null;
    stored: string | null;
    columns: string[];
  }>(
    tx,
    sql`SELECT u.requirement_id, cr.id AS row_id, cr.status AS stored,
               CASE WHEN cr.id IS NULL THEN '{}'::text[] ELSE ${differingColumns} END AS columns
          FROM ${requirementRecordset(wanted)} LEFT JOIN case_requirements cr ON cr.id = u.id
         WHERE cr.id IS NULL OR ${requirementDiffers}
         ORDER BY u.requirement_id`,
  );
  const byId = new Map(wanted.map((r) => [r.requirement_id, r]));
  const requirements = found.map((f) => {
    const row = byId.get(f.requirement_id) as RequirementRow;
    return { ...f, expected: row.status, row };
  });
  const reconcile: ReconcileInput = {
    caseId: loaded.row.id,
    projectId: loaded.row.project_id,
    rowIdOf: (id) => loaded.requirementRowIds.get(id) ?? null,
    desired: desiredAssignments(loaded.state, now),
    evaluation,
    reassigned: [],
    historyId: null,
  };
  const expectedFinal = evaluation.ended?.state ?? null;
  const expectedStages = activeStages(evaluation);
  const { stage_ids: storedStages } = await exactlyOne<{ stage_ids: string[] }>(
    tx,
    sql`SELECT stage_ids FROM cases WHERE id = ${loaded.row.id}`,
    "case",
  );
  const report: ProjectionReport = {
    requirements,
    assignments: await planAssignments(tx, reconcile, now),
    case: {
      final_state:
        loaded.row.final_state === expectedFinal
          ? null
          : {
              stored: loaded.row.final_state,
              expected: expectedFinal,
              endedAt: expectedFinal
                ? evaluation.ended?.at
                  ? new Date(evaluation.ended.at)
                  : now
                : null,
            },
      stage_ids:
        storedStages.join("\n") === expectedStages.join("\n")
          ? null
          : { stored: storedStages, expected: expectedStages },
    },
  };
  return { report, reconcile, evaluation };
}

/**
 * Locks the Case, computes the report, and writes every difference it names, then tells people
 * about open work (DECISIONS.md, notifications). Assignments it creates are announced to everyone
 * they ask. Open pool Assignments are announced too, since someone may have become eligible since
 * they opened (a Member who signed in for the first time, a new Role grant); noticeRepaired's check
 * for an earlier notice of the Assignment means people already told get nothing new, while a person
 * whose only notice was dropped for a lost grant or an inactive membership is told again, under a
 * key that counts their earlier notices. The Actor whose own command opened a pool Assignment is
 * still not told about it, unless granted since a Role over its Project that the Requirement asks
 * for, and `skipActorId`, the Actor whose command runs the repair, is not told of any. The rows
 * record the clock's instant, or just after the Case's latest entry when the clock is not later (a
 * clock that stepped back, or hosts whose clocks disagree), so a read as of that entry or earlier
 * is unchanged; notices are due by the clock. The Assignment events of what it did are queued, and
 * the transaction writes them last.
 */
export async function repairProjections(
  ctx: Pick<OperationContext, "tx" | "emit" | "defaults" | "clock">,
  scope: Scope,
  caseId: string,
  options: { skipActorId?: string } = {},
): Promise<ProjectionReport> {
  const { tx } = ctx;
  const loaded = await loadCase({ ...ctx, now: scope.now }, { caseId, forUpdate: true });
  // The stored title is a projection too: an Attribute archived since no longer titles the case.
  const retitled = await retitleCases(tx, loaded.row.record_id, sql`id = ${caseId}`);
  const rowsAt = { ...scope, now: await repairInstant(tx, caseId, ctx.clock.now()) };
  const { report, reconcile, evaluation } = await reportFor(tx, loaded, rowsAt.now);
  // Only rows that exist: a row is inserted by a command's entry, which a repair has none of.
  await updateRequirementRows(
    tx,
    report.requirements.filter((r) => r.row_id).map((r) => r.row),
    null,
  );
  await applyAssignments(tx, rowsAt, reconcile, report.assignments);
  // Whether no one can act on each requirement now: a grant or a member changed may have moved it.
  await writeUnattended(ctx, scope, {
    caseId: loaded.row.id,
    projectId: loaded.row.project_id,
    evaluation,
    at: rowsAt.now,
  });
  if (report.case.final_state) {
    await tx.execute(
      sql`UPDATE cases SET final_state = ${report.case.final_state.expected}, ended_at = ${report.case.final_state.endedAt} WHERE id = ${loaded.row.id}`,
    );
  }
  // The Stages active now: a move to a version without an entry may enter or leave one.
  if (report.case.stage_ids) {
    await tx.execute(
      sql`UPDATE cases SET stage_ids = ${textArray(report.case.stage_ids.expected)} WHERE id = ${loaded.row.id}`,
    );
  }
  const opened = report.assignments.opened;
  await noticeRepaired(tx, scope, { loaded, reconcile, evaluation, opened }, options.skipActorId);
  await scheduleReminders(ctx, rowsAt, {
    caseId: loaded.row.id,
    projectId: loaded.row.project_id,
    state: loaded.state,
    evaluation,
    opened,
  });
  ctx.emit(assignmentEvents(report.assignments, reconcile).map((e) => ({ ...e, at: scope.now })));
  // What the repair changed on the case's own row, so a client reads it again (ADR 0011).
  const changed = [
    ...(retitled.length ? (["title"] as const) : []),
    ...(report.requirements.some((r) => r.row_id) ? (["requirements"] as const) : []),
    ...(report.case.final_state ? (["final_state"] as const) : []),
    ...(report.case.stage_ids ? (["stages"] as const) : []),
  ];
  if (changed.length) {
    ctx.emit(
      caseUpdated([{ id: loaded.row.id, project_id: loaded.row.project_id }], changed).map((e) => ({
        ...e,
        at: scope.now,
      })),
    );
  }
  return report;
}

/**
 * Tells people about the open work a repair leaves: every Assignment it created, and every open
 * pool, as `repairProjections` says. A pool's `via` is the engine's, from the desired Assignment
 * the row matches, so an escalation naming its policy's Role is still an escalation.
 */
async function noticeRepaired(
  tx: Tx,
  scope: Scope,
  repaired: {
    loaded: LoadedCase;
    reconcile: ReconcileInput;
    evaluation: Evaluation;
    opened: OpenedAssignment[];
  },
  skipActorId: string | undefined,
) {
  const { loaded, reconcile, evaluation, opened } = repaired;
  const created = new Set(opened.map((o) => o.id));
  const pool = (await openPoolAssignments(tx, loaded.row.id)).filter((a) => !created.has(a.id));
  const earlier = await earlierNotices(tx, scope, [...created, ...pool.map((a) => a.id)]);
  const roleOf = assignedRoles(loaded);
  const viaOf = new Map<string, OpenedAssignment["via"]>(
    reconcile.desired.map((a) => [
      assigneeKey(a.requirementId, a.assigneeActorId, a.assigneeRole ?? null),
      a.via ?? "created",
    ]),
  );
  // The Actor who opened a pool Assignment stays unnamed unless granted, since it opened, a Role
  // that covers this Project and, when the Requirement names a Role, is that Role.
  const quiet = new Map(
    pool
      .filter((a) => {
        const role = roleOf.get(a.requirement_id);
        return role ? !a.creator_roles_since.includes(role) : a.creator_roles_since.length === 0;
      })
      .map((a) => [a.id, a.created_by_actor_id]),
  );
  await noticeOpenedAssignments(tx, scope, {
    projectId: loaded.row.project_id,
    caseId: loaded.row.id,
    opened: [
      ...opened,
      ...pool.map(
        (a): OpenedAssignment => ({
          id: a.id,
          requirementId: a.requirement_id,
          assigneeActorId: null,
          via: viaOf.get(assigneeKey(a.requirement_id, null, a.assignee_role)) ?? "created",
        }),
      ),
    ],
    state: loaded.state,
    after: evaluation,
    skipActorId,
    skipRecipient: (assignmentId, actorId) =>
      earlier.get(`${assignmentId}:${actorId}`)?.told === true ||
      quiet.get(assignmentId) === actorId,
    keyOf: (kind, assignmentId, actorId) =>
      noticeKey.repaired(
        kind,
        assignmentId,
        actorId,
        earlier.get(`${assignmentId}:${actorId}`)?.count ?? 0,
      ),
  });
}

/** The Role each Requirement's assignment policy names, where it names one. */
function assignedRoles(loaded: LoadedCase): Map<string, string> {
  const roles = new Map<string, string>();
  for (const r of RequirementCatalog.of(loaded.definition, loaded.state.changes).all()) {
    const policy = r.assignment;
    if (policy && "role" in policy) roles.set(r.id, policy.role);
  }
  return roles;
}

/**
 * A Case's open pool Assignments, with the names of the Roles granted since it opened to whoever
 * opened it, counting only grants that cover the Assignment's Project. Both rows take their
 * operation's instant from the clock, which a test holds still, so two operations may share one:
 * then the later id is the later write. That holds within one process, whose ids are monotonic
 * (`@ofrecord/db/ids`), which is where a tie happens: a test's still clock. In production a tie
 * needs two operations in one millisecond, and between the API's process and the worker's the ids
 * then order by their random bits, so a repair may misjudge that one pair and send, or skip, one
 * notice.
 */
function openPoolAssignments(tx: Tx, caseId: string) {
  return rows<{
    id: string;
    requirement_id: string;
    assignee_role: string | null;
    created_by_actor_id: string;
    creator_roles_since: string[];
  }>(
    tx,
    sql`SELECT a.id, cr.requirement_id, a.assignee_role, a.created_by_actor_id,
               ARRAY(SELECT g.role FROM ${activeGrants}
                      WHERE g.actor_id = a.created_by_actor_id AND (g.created_at, g.id) > (a.created_at, a.id)
                        AND (g.project_id IS NULL OR g.project_id = a.project_id)) AS creator_roles_since
          FROM assignments a JOIN case_requirements cr ON cr.id = a.case_requirement_id
         WHERE a.case_id = ${caseId} AND a.status = 'open' AND a.assignee_actor_id IS NULL
         ORDER BY a.id`,
  );
}

/**
 * For each `<assignment>:<actor>` with notices about these Assignments: how many, and whether any
 * told the person. A notice dropped because the person had lost their grant or was not an active
 * Member told them nothing, so a repair may tell them again. Read as the System Actor, since a notice
 * is its recipient's alone (ADR 0012).
 */
async function earlierNotices(
  tx: Tx,
  scope: Scope,
  assignmentIds: string[],
): Promise<Map<string, { count: number; told: boolean }>> {
  if (assignmentIds.length === 0) return new Map();
  const found = await asSystem(tx, scope, (inner) =>
    rows<{ assignment_id: string; actor_id: string; count: number; told: boolean }>(
      inner,
      sql`SELECT assignment_id, actor_id, count(*)::int AS count,
                 bool_or(drop_reason IS NULL OR drop_reason <> ALL(${textArray([...replaceableDrops])})) AS told
            FROM notifications WHERE assignment_id = ANY(${uuidArray(assignmentIds)})
           GROUP BY assignment_id, actor_id`,
    ),
  );
  return new Map(
    found.map((n) => [`${n.assignment_id}:${n.actor_id}`, { count: n.count, told: n.told }]),
  );
}
