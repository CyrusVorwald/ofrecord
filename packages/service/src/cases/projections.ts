import { uuidv7 } from "@ofrecord/db/ids";
import { assignments as desiredAssignments, evaluate, storedStatus } from "@ofrecord/engine";
import { sql } from "drizzle-orm";
import { rows, type Tx } from "../session/index.ts";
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

/** Locks the Case, computes the report, and writes every difference it names. */
export async function repairProjections(
  tx: Tx,
  input: { caseId: string; now: Date; by: string },
): Promise<ProjectionReport> {
  const loaded = await loadCase(tx, { caseId: input.caseId, forUpdate: true });
  const report = await reportFor(tx, loaded, input.now);
  for (const r of report.requirement_statuses) {
    if (r.row_id) {
      await tx.execute(
        sql`UPDATE case_requirements SET status = ${r.expected} WHERE id = ${r.row_id}`,
      );
    }
  }
  if (report.assignments.missing.length) {
    const organization = await rows<{ organization_id: string }>(
      tx,
      sql`SELECT organization_id FROM cases WHERE id = ${loaded.row.id}`,
    );
    for (const a of report.assignments.missing) {
      await tx.execute(
        sql`INSERT INTO assignments (id, organization_id, project_id, case_id, case_requirement_id, assignee_actor_id, due_at, status, created_by_actor_id)
            VALUES (${uuidv7()}, ${organization[0]?.organization_id}, ${loaded.row.project_id}, ${loaded.row.id},
                    ${loaded.requirementRowIds.get(a.requirementId)}, ${a.assigneeActorId}, ${a.dueAt ?? null}, 'open', ${input.by})`,
      );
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
  }
  if (report.case.final_state) {
    await tx.execute(
      sql`UPDATE cases SET final_state = ${report.case.final_state.expected}, ended_at = ${report.case.final_state.endedAt} WHERE id = ${loaded.row.id}`,
    );
  }
  return report;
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
