import { uuidv7 } from "@ofrecord/db/ids";
import { assignments as desiredAssignments, evaluate, storedStatus } from "@ofrecord/engine";
import type { Requirement } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { revokeLinksForAssignments } from "../auth/magic-links.ts";
import {
  noticeKey,
  noticeOpenedAssignments,
  type OpenedAssignment,
  replaceableDrops,
} from "../notifications/index.ts";
import { rows, type Tx } from "../session/index.ts";
import { textArray, uuidArray } from "../sql.ts";
import { allRequirements } from "./eligibility.ts";
import { type LoadedCase, loadCase } from "./load-state.ts";

/**
 * The projections (docs/data-model.md, Projections): `case_requirements.status`, open
 * `assignments`, and the `cases` columns are derived from history and Decisions. `projectionReport`
 * recomputes them from the state and reports every difference; `repairProjections` locks the Case
 * and applies the report. Tests run the report to prove the command transaction keeps them right.
 */
export interface ProjectionReport {
  requirement_statuses: {
    requirement_id: string;
    row_id: string | null;
    stored: string | null;
    expected: string;
  }[];
  assignments: {
    missing: { key: string; requirementId: string; assigneeActorId: string | null; dueAt?: Date }[];
    extra: { key: string; id: string }[];
  };
  case: {
    version: { stored: number; expected: number } | null;
    final_state: { stored: string | null; expected: string | null; endedAt: Date | null } | null;
  };
}

const assignmentKey = (requirementId: string, assignee: string | null) =>
  `${requirementId}:${assignee ?? "*"}`;

/** What the projections should be against what they are; reads only. */
export async function projectionReport(
  tx: Tx,
  input: { caseId: string; now: Date },
): Promise<ProjectionReport> {
  return reportFor(tx, await loadCase(tx, { caseId: input.caseId }), input.now);
}

async function reportFor(tx: Tx, loaded: LoadedCase, now: Date): Promise<ProjectionReport> {
  const evaluation = evaluate(loaded.state, now);
  const report: ProjectionReport = {
    requirement_statuses: [],
    assignments: { missing: [], extra: [] },
    case: { version: null, final_state: null },
  };

  const stored = new Map(
    (
      await rows<{ requirement_id: string; status: string; id: string }>(
        tx,
        sql`SELECT id, requirement_id, status FROM case_requirements WHERE case_id = ${loaded.row.id}`,
      )
    ).map((r) => [r.requirement_id, r]),
  );
  for (const r of evaluation.requirements) {
    const expected = storedStatus(r.status);
    const row = stored.get(r.id);
    if (row?.status !== expected) {
      report.requirement_statuses.push({
        requirement_id: r.id,
        row_id: row?.id ?? null,
        stored: row?.status ?? null,
        expected,
      });
    }
  }

  const desired = desiredAssignments(loaded.state, now);
  const wanted = new Map(
    desired.map((a) => [assignmentKey(a.requirementId, a.assigneeActorId), a]),
  );
  const open = await rows<{ id: string; requirement_id: string; assignee_actor_id: string | null }>(
    tx,
    sql`SELECT a.id, cr.requirement_id, a.assignee_actor_id FROM assignments a JOIN case_requirements cr ON cr.id = a.case_requirement_id
         WHERE a.case_id = ${loaded.row.id} AND a.status = 'open'`,
  );
  const have = new Map(open.map((a) => [assignmentKey(a.requirement_id, a.assignee_actor_id), a]));
  for (const [key, a] of wanted) {
    if (have.has(key)) continue;
    report.assignments.missing.push({
      key,
      requirementId: a.requirementId,
      assigneeActorId: a.assigneeActorId,
      ...(a.dueAt ? { dueAt: a.dueAt } : {}),
    });
  }
  for (const [key, a] of have) {
    if (!wanted.has(key)) report.assignments.extra.push({ key, id: a.id });
  }

  const expectedFinal = evaluation.ended?.state ?? null;
  if (loaded.row.final_state !== expectedFinal) {
    report.case.final_state = {
      stored: loaded.row.final_state,
      expected: expectedFinal,
      endedAt: expectedFinal ? (evaluation.ended?.at ? new Date(evaluation.ended.at) : now) : null,
    };
  }
  if (loaded.row.version !== loaded.state.lastSequence) {
    report.case.version = { stored: loaded.row.version, expected: loaded.state.lastSequence };
  }
  return report;
}

/**
 * Locks the Case, computes the report, and writes every difference it names, then tells people
 * about open work (DECISIONS.md, notifications). Assignments it creates are announced to everyone
 * they ask. Open pool Assignments are announced too, since someone may have become eligible since
 * they opened (a Member who signed in for the first time, a new Role grant); the check below for an
 * earlier notice of the Assignment means people already told get nothing new, while a person whose
 * only notice was dropped for a lost grant or an inactive membership is told again, under a key
 * that counts their earlier notices. The Actor whose own command opened a pool Assignment is still
 * not told about it, unless granted since a Role over its Project that the Requirement asks for.
 */
export async function repairProjections(
  tx: Tx,
  input: { caseId: string; now: Date; by: string },
): Promise<ProjectionReport> {
  const loaded = await loadCase(tx, { caseId: input.caseId, forUpdate: true });
  const report = await reportFor(tx, loaded, input.now);
  const organizationId = await organizationOf(tx, loaded.row.id);
  const opened: OpenedAssignment[] = [];
  for (const r of report.requirement_statuses) {
    if (r.row_id) {
      await tx.execute(
        sql`UPDATE case_requirements SET status = ${r.expected} WHERE id = ${r.row_id}`,
      );
    }
  }
  if (report.assignments.missing.length) {
    for (const a of report.assignments.missing) {
      const id = uuidv7();
      await tx.execute(
        sql`INSERT INTO assignments (id, organization_id, project_id, case_id, case_requirement_id, assignee_actor_id, due_at, status, created_by_actor_id)
            VALUES (${id}, ${organizationId}, ${loaded.row.project_id}, ${loaded.row.id},
                    ${loaded.requirementRowIds.get(a.requirementId)}, ${a.assigneeActorId}, ${a.dueAt ?? null}, 'open', ${input.by})`,
      );
      opened.push({
        id,
        requirementId: a.requirementId,
        assigneeActorId: a.assigneeActorId,
        via: "created",
      });
    }
  }
  if (report.assignments.extra.length) {
    const lastHistory = await rows<{ id: string }>(
      tx,
      sql`SELECT id FROM case_history WHERE case_id = ${loaded.row.id} ORDER BY sequence DESC LIMIT 1`,
    );
    for (const a of report.assignments.extra) {
      await tx.execute(
        sql`UPDATE assignments SET status = 'cancelled', completed_by_history_id = ${lastHistory[0]?.id ?? null} WHERE id = ${a.id}`,
      );
    }
    await revokeLinksForAssignments(
      tx,
      input.now,
      report.assignments.extra.map((a) => a.id),
    );
  }
  if (report.case.final_state) {
    await tx.execute(
      sql`UPDATE cases SET final_state = ${report.case.final_state.expected}, ended_at = ${report.case.final_state.endedAt} WHERE id = ${loaded.row.id}`,
    );
  }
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
  await noticeOpenedAssignments(
    tx,
    { organizationId, actorId: input.by, now: input.now },
    {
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
      after: evaluate(loaded.state, input.now),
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
    },
  );
  return report;
}

async function organizationOf(tx: Tx, caseId: string): Promise<string> {
  const found = await rows<{ organization_id: string }>(
    tx,
    sql`SELECT organization_id FROM cases WHERE id = ${caseId}`,
  );
  return found[0]?.organization_id as string;
}

/** The Role each Requirement's assignment policy names, where it names one. */
function assignedRoles(loaded: LoadedCase): Map<string, string> {
  const added = loaded.state.changes.flatMap((c) =>
    c.kind === "added" && "spec" in c && c.spec ? [c.spec as Requirement] : [],
  );
  const roles = new Map<string, string>();
  for (const r of allRequirements(loaded.definition, added)) {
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
               ARRAY(SELECT r.name FROM role_grants rg
                       JOIN members m ON m.id = rg.member_id
                       JOIN roles r ON r.id = rg.role_id
                      WHERE m.actor_id = a.created_by_actor_id AND rg.revoked_at IS NULL
                        AND rg.created_at > a.created_at
                        AND (rg.project_id IS NULL OR rg.project_id = a.project_id)) AS creator_roles_since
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
 * when the grant is Organization-wide.
 */
export async function reprojectOpenCases(
  tx: Tx,
  input: { projectIds: string[] | null; now: Date; by: string },
): Promise<number> {
  const open = await rows<{ id: string }>(
    tx,
    input.projectIds === null
      ? sql`SELECT id FROM cases WHERE final_state IS NULL ORDER BY id FOR UPDATE`
      : sql`SELECT id FROM cases WHERE final_state IS NULL AND project_id IN (${sql.join(
          input.projectIds.map((p) => sql`${p}::uuid`),
          sql`, `,
        )}) ORDER BY id FOR UPDATE`,
  );
  for (const c of open) await repairProjections(tx, { caseId: c.id, now: input.now, by: input.by });
  return open.length;
}

export const isClean = (r: ProjectionReport) =>
  r.requirement_statuses.length === 0 &&
  r.assignments.missing.length === 0 &&
  r.assignments.extra.length === 0 &&
  r.case.version === null &&
  r.case.final_state === null;
