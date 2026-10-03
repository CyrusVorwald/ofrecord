import { uuidv7 } from "@ofrecord/db/ids";
import {
  byCodeUnit,
  type ClosedReason,
  closedReason,
  type Assignment as DesiredAssignment,
  assignments as desiredAssignments,
  evaluate,
  storedStatus,
} from "@ofrecord/engine";
import type { Evaluation } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { revokeLinksForAssignments } from "../auth/magic-links.ts";
import { emitEvents, type OutboundEvent } from "../events.ts";
import { deadline } from "../jobs/kinds/deadline.ts";
import {
  noticeKey,
  noticeOpenedAssignments,
  type OpenedAssignment,
  replaceableDrops,
} from "../notifications/index.ts";
import { activeGrants, asSystem } from "../permissions.ts";
import type { Scope } from "../scope.ts";
import { rows, type Tx } from "../session/index.ts";
import { textArray, uuidArray } from "../sql.ts";
import { RequirementCatalog } from "./catalog.ts";
import { repairInstant } from "./instant.ts";
import { type LoadedCase, loadCase } from "./load-state.ts";

/**
 * The projections (docs/data-model.md, Projections): `case_requirements.status`, open
 * `assignments`, and the `cases` columns are derived from history and Decisions. A command writes
 * them as it runs; `projectionReport` recomputes them from the state and reports every difference;
 * `repairProjections` locks the Case and applies the report. Open Assignment rows are brought to
 * the desired set by one reconcile, which the command and the repair both run.
 */
export interface ProjectionReport {
  /** Rows whose stored status, or whether they await reconfirmation, differs from the evaluation. */
  requirement_statuses: {
    requirement_id: string;
    row_id: string | null;
    stored: string | null;
    expected: string;
    stored_awaiting: boolean | null;
    expected_awaiting: boolean;
  }[];
  /** What reconciling the open Assignment rows would do. */
  assignments: Reconciled;
  case: {
    version: { stored: number; expected: number } | null;
    final_state: { stored: string | null; expected: string | null; endedAt: Date | null } | null;
  };
}

/** What reconciling a Case's open Assignment rows with the desired set did, or would do. */
export interface Reconciled {
  /** Rows opened, one per desired Assignment without an open row. */
  opened: (OpenedAssignment & DesiredAssignment)[];
  /**
   * Open rows kept whose barred Actors the desired set changes, or which were written before
   * Assignments named their Role, with the values they take.
   */
  updated: { id: string; role: string | null; barred: string[] }[];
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
  /**
   * The entry a command records: its rows open with its transaction and close naming it. Null for
   * a repair, whose rows open and close at its own instant and name no entry, so a read as of an
   * earlier instant is unchanged.
   */
  historyId: string | null;
}

const assigneeKey = (requirementId: string, assignee: string | null) =>
  `${requirementId}:${assignee ?? "*"}`;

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
    input.desired.map((a) => [assigneeKey(a.requirementId, a.assigneeActorId), a]),
  );
  const moved = new Set(input.reassigned);
  const plan: Reconciled = { opened: [], updated: [], closed: [] };
  const kept = new Set<string>();
  const byLinkThenId = [...open].sort(
    (x, y) => Number(y.linked) - Number(x.linked) || byCodeUnit(x.id, y.id),
  );
  for (const row of byLinkThenId) {
    const key = assigneeKey(row.requirement_id, row.assignee_actor_id);
    const want = wanted.get(key);
    const role = want?.assigneeRole ?? null;
    const close = (reason: ClosedReason) =>
      plan.closed.push({
        id: row.id,
        requirementId: row.requirement_id,
        assigneeActorId: row.assignee_actor_id,
        reason,
      });
    if (!want || (row.assignee_role !== null && row.assignee_role !== role)) {
      close(
        want || moved.has(row.requirement_id)
          ? "cancelled"
          : closedReason(input.evaluation, {
              requirementId: row.requirement_id,
              assigneeActorId: row.assignee_actor_id,
            }),
      );
      continue;
    }
    if (kept.has(key)) {
      close("cancelled");
      continue;
    }
    kept.add(key);
    const barred = want.barredActorIds ?? [];
    // A row written before Assignments named their Role takes it; that repairs a missing value.
    if (row.assignee_role !== role || !sameIds(row.barred_actor_ids, barred)) {
      plan.updated.push({ id: row.id, role, barred });
    }
  }
  for (const [key, a] of wanted) {
    if (kept.has(key)) continue;
    plan.opened.push({
      ...a,
      id: uuidv7(),
      via: moved.has(a.requirementId) ? "reassigned" : "created",
    });
  }
  return plan;
}

/**
 * Writes a plan: opens, updates, and closes the rows, revokes the emailed links of those that
 * closed, and schedules a deadline for each row opened with one still to come (a deadline job is
 * keyed by its Requirement row and due date, so a Requirement has one; one already past has fired
 * or is waiting to, and the evaluation shows it overdue).
 */
async function applyAssignments(
  tx: Tx,
  scope: Scope,
  input: ReconcileInput,
  plan: Reconciled,
): Promise<void> {
  const { historyId } = input;
  // A command's rows open with its transaction, whose entry gives them their instant; a repair's
  // record its own instant, from the clock, which a read as of an instant compares.
  const openedAt = historyId ? sql`DEFAULT` : sql`${scope.now}`;
  for (const a of plan.opened) {
    const requirementRowId = input.rowIdOf(a.requirementId);
    await tx.execute(
      sql`INSERT INTO assignments (id, organization_id, project_id, case_id, case_requirement_id, assignee_actor_id, assignee_role, barred_actor_ids, due_at, status, created_at, updated_at, created_by_actor_id)
          VALUES (${a.id}, ${scope.organizationId}, ${input.projectId}, ${input.caseId}, ${requirementRowId}, ${a.assigneeActorId}, ${a.assigneeRole ?? null},
                  ${uuidArray(a.barredActorIds ?? [])}, ${a.dueAt ?? null}, 'open', ${openedAt}, ${openedAt}, ${scope.actorId})`,
    );
    if (a.dueAt && a.dueAt > scope.now && requirementRowId) {
      await deadline.enqueue(
        tx,
        scope,
        {
          case_id: input.caseId,
          case_requirement_id: requirementRowId,
          due_at: a.dueAt.toISOString(),
        },
        { runAt: a.dueAt },
      );
    }
  }
  for (const u of plan.updated) {
    await tx.execute(
      sql`UPDATE assignments SET assignee_role = COALESCE(assignee_role, ${u.role}), barred_actor_ids = ${uuidArray(u.barred)} WHERE id = ${u.id}`,
    );
  }
  for (const c of plan.closed) {
    await tx.execute(
      sql`UPDATE assignments SET status = ${c.reason}, completed_by_history_id = ${historyId}, closed_at = ${scope.now} WHERE id = ${c.id}`,
    );
  }
  await revokeLinksForAssignments(
    tx,
    scope.now,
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
    ...[...reassigned].map((id) =>
      event("assignment.reassigned", input.rowIdOf(id) ?? input.caseId, { requirement_id: id }),
    ),
  ];
}

/** What the projections should be against what they are; reads only. */
export async function projectionReport(
  tx: Tx,
  input: { caseId: string; now: Date },
): Promise<ProjectionReport> {
  const loaded = await loadCase(tx, { caseId: input.caseId });
  return (await reportFor(tx, loaded, input.now)).report;
}

/** The report, and the reconcile input and evaluation the repair applies it with. */
async function reportFor(
  tx: Tx,
  loaded: LoadedCase,
  now: Date,
): Promise<{ report: ProjectionReport; reconcile: ReconcileInput; evaluation: Evaluation }> {
  const evaluation = evaluate(loaded.state, now);
  const stored = new Map(
    (
      await rows<{
        requirement_id: string;
        status: string;
        awaiting_reconfirmation: boolean;
        id: string;
      }>(
        tx,
        sql`SELECT id, requirement_id, status, awaiting_reconfirmation FROM case_requirements WHERE case_id = ${loaded.row.id}`,
      )
    ).map((r) => [r.requirement_id, r]),
  );
  const requirementStatuses: ProjectionReport["requirement_statuses"] = [];
  for (const r of evaluation.requirements) {
    const expected = storedStatus(r.status);
    const awaiting = r.status === "needs_reconfirmation";
    const row = stored.get(r.id);
    if (row?.status !== expected || row.awaiting_reconfirmation !== awaiting) {
      requirementStatuses.push({
        requirement_id: r.id,
        row_id: row?.id ?? null,
        stored: row?.status ?? null,
        expected,
        stored_awaiting: row?.awaiting_reconfirmation ?? null,
        expected_awaiting: awaiting,
      });
    }
  }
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
  const report: ProjectionReport = {
    requirement_statuses: requirementStatuses,
    assignments: await planAssignments(tx, reconcile, now),
    case: {
      version:
        loaded.row.version === loaded.state.lastSequence
          ? null
          : { stored: loaded.row.version, expected: loaded.state.lastSequence },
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
    },
  };
  return { report, reconcile, evaluation };
}

/**
 * Locks the Case, computes the report, and writes every difference it names, then tells people
 * about open work (DECISIONS.md, notifications). Assignments it creates are announced to everyone
 * they ask. Open pool Assignments are announced too, since someone may have become eligible since
 * they opened (a Member who signed in for the first time, a new Role grant); the check below for an
 * earlier notice of the Assignment means people already told get nothing new, while a person whose
 * only notice was dropped for a lost grant or an inactive membership is told again, under a key
 * that counts their earlier notices. The Actor whose own command opened a pool Assignment is still
 * not told about it, unless granted since a Role over its Project that the Requirement asks for,
 * and `skipActorId`, the Actor whose command runs the repair, is not told of any. The rows record
 * the clock's instant, or just after the Case's latest entry when the clock is not later (a clock
 * that stepped back, or hosts whose clocks disagree), so a read as of that entry or earlier is
 * unchanged; notices are due by the clock. `emit` writes the Assignment events of what it did; the
 * caller runs it last, as a command's (persist.ts).
 */
export async function repairProjections(
  tx: Tx,
  scope: Scope,
  caseId: string,
  options: { skipActorId?: string } = {},
): Promise<{ report: ProjectionReport; emit(): Promise<string[]> }> {
  const loaded = await loadCase(tx, { caseId, forUpdate: true });
  const rowsAt = { ...scope, now: await repairInstant(tx, caseId, scope.now) };
  const { report, reconcile, evaluation } = await reportFor(tx, loaded, rowsAt.now);
  for (const r of report.requirement_statuses) {
    if (r.row_id) {
      await tx.execute(
        sql`UPDATE case_requirements SET status = ${r.expected}, awaiting_reconfirmation = ${r.expected_awaiting} WHERE id = ${r.row_id}`,
      );
    }
  }
  await applyAssignments(tx, rowsAt, reconcile, report.assignments);
  if (report.case.final_state) {
    await tx.execute(
      sql`UPDATE cases SET final_state = ${report.case.final_state.expected}, ended_at = ${report.case.final_state.endedAt} WHERE id = ${loaded.row.id}`,
    );
  }
  const opened = report.assignments.opened;
  const created = new Set(opened.map((o) => o.id));
  const pool = (await openPoolAssignments(tx, loaded.row.id)).filter((a) => !created.has(a.id));
  const earlier = await earlierNotices(tx, [...created, ...pool.map((a) => a.id)]);
  const roleOf = assignedRoles(loaded);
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
      ...pool.map((a) => ({
        id: a.id,
        requirementId: a.requirement_id,
        assigneeActorId: null,
        via: "created" as const,
      })),
    ],
    after: evaluation,
    skipActorId: options.skipActorId,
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
  return {
    report,
    emit: () => emitEvents(tx, scope, assignmentEvents(report.assignments, reconcile)),
  };
}

/** The Role each Requirement's assignment policy names, where it names one. */
function assignedRoles(loaded: LoadedCase): Map<string, string> {
  const roles = new Map<string, string>();
  for (const r of RequirementCatalog.of(loaded.definition, loaded.state.changes).all()) {
    if ("role" in r.assignment) roles.set(r.id, r.assignment.role);
  }
  return roles;
}

/**
 * A Case's open pool Assignments, with the names of the Roles granted since it opened to whoever
 * opened it, counting only grants that cover the Assignment's Project.
 */
function openPoolAssignments(tx: Tx, caseId: string) {
  return rows<{
    id: string;
    requirement_id: string;
    created_by_actor_id: string;
    creator_roles_since: string[];
  }>(
    tx,
    sql`SELECT a.id, cr.requirement_id, a.created_by_actor_id,
               ARRAY(SELECT g.role FROM ${activeGrants}
                      WHERE g.actor_id = a.created_by_actor_id AND g.created_at > a.created_at
                        AND (g.project_id IS NULL OR g.project_id = a.project_id)) AS creator_roles_since
          FROM assignments a JOIN case_requirements cr ON cr.id = a.case_requirement_id
         WHERE a.case_id = ${caseId} AND a.status = 'open' AND a.assignee_actor_id IS NULL
         ORDER BY a.id`,
  );
}

/**
 * For each `<assignment>:<actor>` with notices about these Assignments: how many, and whether any
 * told the person. A notice dropped because the person had lost their grant or was not an active
 * Member told them nothing, so a repair may tell them again.
 */
async function earlierNotices(
  tx: Tx,
  assignmentIds: string[],
): Promise<Map<string, { count: number; told: boolean }>> {
  if (assignmentIds.length === 0) return new Map();
  const found = await rows<{
    assignment_id: string;
    actor_id: string;
    count: number;
    told: boolean;
  }>(
    tx,
    sql`SELECT assignment_id, actor_id, count(*)::int AS count,
               bool_or(drop_reason IS NULL OR drop_reason <> ALL(${textArray([...replaceableDrops])})) AS told
          FROM notifications WHERE assignment_id = ANY(${uuidArray(assignmentIds)})
         GROUP BY assignment_id, actor_id`,
  );
  return new Map(
    found.map((n) => [`${n.assignment_id}:${n.actor_id}`, { count: n.count, told: n.told }]),
  );
}

/**
 * A Role grant or Member change re-projects Assignments on the open Cases it touches in the same
 * transaction (docs/data-model.md): every open Case of the Projects covered, or of the Organization
 * when the grant is Organization-wide. The System reads them, so a Case the caller does not read,
 * such as a project administrator without `project.cases.read_all`, is repaired too; the rows
 * record `scope`'s Actor. Their events are written once every Case is repaired.
 */
export async function reprojectOpenCases(
  tx: Tx,
  scope: Scope,
  projectIds: string[] | null,
): Promise<number> {
  return asSystem(tx, scope, async (inner) => {
    const open = await rows<{ id: string }>(
      inner,
      projectIds === null
        ? sql`SELECT id FROM cases WHERE final_state IS NULL ORDER BY id FOR UPDATE`
        : sql`SELECT id FROM cases WHERE final_state IS NULL AND project_id = ANY(${uuidArray(projectIds)}) ORDER BY id FOR UPDATE`,
    );
    const repaired = [];
    for (const c of open) repaired.push(await repairProjections(inner, scope, c.id));
    for (const r of repaired) await r.emit();
    return open.length;
  });
}

export const isClean = (r: ProjectionReport) =>
  r.requirement_statuses.length === 0 &&
  r.assignments.opened.length === 0 &&
  r.assignments.updated.length === 0 &&
  r.assignments.closed.length === 0 &&
  r.case.version === null &&
  r.case.final_state === null;
