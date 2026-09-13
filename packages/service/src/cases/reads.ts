import { evaluate } from "@ofrecord/engine";
import { ProcessDefinition } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { notFound } from "../errors.ts";
import { decodeCursor, encodeCursor, page, pageInput, toPage } from "../pagination.ts";
import { defineOperation, type OperationContext } from "../registry/definition.ts";
import { one, rows } from "../session/index.ts";
import { loadCase } from "./load-state.ts";
import {
  AssignmentRow,
  assignmentColumns,
  CaseRow,
  caseColumns,
  DecisionRow,
  decisionColumns,
  Evaluation,
  EvidenceRow,
  evidenceColumns,
  HistoryEntryPublic,
  historyColumns,
} from "./rows.ts";

/** Case reads (docs/api-surface.md). `get-case` is the one read that is not a table row. */
const asOf = z.iso
  .datetime({ offset: true })
  .transform((d) => new Date(d))
  .optional();

const actorFor = (ctx: OperationContext, projectId: string) => ({
  id: ctx.actor.id,
  kind: ctx.actor.kind,
  permissions: [...ctx.permissions.project(projectId)],
});

export const CaseSummary = z.object({
  active_stage_ids: z.array(z.string()),
  open_requirement_ids: z.array(z.string()),
  waiting_on: z.array(z.string()),
  overdue: z.boolean(),
});

export const listCases = defineOperation({
  name: "list-cases",
  group: "cases",
  kind: "read",
  scope: "project",
  tier: 1,
  method: "GET",
  path: "/projects/{project_id}/cases",
  input: z.object({
    project_id: z.string(),
    process_id: z.string().optional(),
    final_state: z.enum(["approved", "closed", "rejected", "active"]).optional(),
    assignee_actor_id: z.string().optional(),
    overdue: z.coerce.boolean().optional(),
    stage_id: z.string().optional(),
    requirement_id: z.string().optional(),
    milestone_id: z.string().optional(),
    record_id: z.string().optional(),
    started_from: z.iso
      .datetime({ offset: true })
      .transform((d) => new Date(d))
      .optional(),
    started_until: z.iso
      .datetime({ offset: true })
      .transform((d) => new Date(d))
      .optional(),
    ...pageInput,
  }),
  output: page(CaseRow.extend({ summary: CaseSummary })),
  permissions: ["project.read"],
  phase: 1,
  description:
    "The cases of a project, each with its active stage, open requirements, who each waits on, and whether anything is overdue.",
  async handler(ctx, input) {
    // The Stage filter needs the definition, so it runs after the query; pages are refilled until
    // `limit + 1` matches are in hand or the rows run out, and the cursor is the last row examined.
    const withSummary: (z.input<typeof CaseRow> & { summary: z.infer<typeof CaseSummary> })[] = [];
    let after = decodeCursor(input.cursor);
    let exhausted = false;
    while (withSummary.length <= input.limit && !exhausted) {
      const batch = await fetchCases(ctx, input, after);
      exhausted = batch.length <= input.limit;
      for (const c of batch) {
        const summary = await summarize(ctx, c);
        after = c.id;
        if (input.stage_id && !summary.active_stage_ids.includes(input.stage_id)) continue;
        withSummary.push({ ...c, summary });
        if (withSummary.length > input.limit) break;
      }
    }
    const items = withSummary.slice(0, input.limit);
    const last = items[items.length - 1];
    return {
      items,
      next_cursor: withSummary.length > input.limit && last ? encodeCursor(last.id) : null,
    };
  },
});

async function fetchCases(
  ctx: OperationContext,
  input: z.output<typeof listCases.input>,
  after: string | null,
) {
  {
    const cases = await rows<z.input<typeof CaseRow>>(
      ctx.tx,
      sql`SELECT ${caseColumns} FROM cases c
           WHERE c.project_id = ${input.project_id}
             AND (${input.process_id ?? null}::uuid IS NULL OR c.process_id = ${input.process_id ?? null}::uuid)
             AND (${input.record_id ?? null}::uuid IS NULL OR c.record_id = ${input.record_id ?? null}::uuid)
             AND (${input.final_state ?? null}::text IS NULL OR (${input.final_state ?? null}::text = 'active' AND c.final_state IS NULL) OR c.final_state = ${input.final_state ?? null}::text)
             AND (${input.started_from ?? null}::timestamptz IS NULL OR c.started_at >= ${input.started_from ?? null}::timestamptz)
             AND (${input.started_until ?? null}::timestamptz IS NULL OR c.started_at < ${input.started_until ?? null}::timestamptz)
             AND (${input.requirement_id ?? null}::text IS NULL OR EXISTS (SELECT 1 FROM case_requirements cr WHERE cr.case_id = c.id AND cr.requirement_id = ${input.requirement_id ?? null}::text AND cr.status = 'open'))
             AND (${input.assignee_actor_id ?? null}::uuid IS NULL OR EXISTS (SELECT 1 FROM assignments a WHERE a.case_id = c.id AND a.status = 'open' AND a.assignee_actor_id = ${input.assignee_actor_id ?? null}::uuid))
             AND (${input.overdue ?? null}::boolean IS NULL OR ${input.overdue ?? null}::boolean = EXISTS (SELECT 1 FROM case_requirements cr WHERE cr.case_id = c.id AND cr.status = 'open' AND cr.due_at < ${ctx.now}))
             AND (${input.milestone_id ?? null}::text IS NULL OR COALESCE((SELECT ${input.milestone_id ?? null}::text = ANY(h.milestones_after) FROM case_history h WHERE h.case_id = c.id ORDER BY h.sequence DESC LIMIT 1), false))
             AND (${after}::uuid IS NULL OR c.id > ${after}::uuid)
           ORDER BY c.id LIMIT ${input.limit + 1}`,
    );
    return cases;
  }
}

/** From the projections, never from `evaluate`: statuses, open Assignments, and the last history row's Milestones. */
async function summarize(
  ctx: OperationContext,
  c: z.input<typeof CaseRow>,
): Promise<z.infer<typeof CaseSummary>> {
  const open = await rows<{ requirement_id: string; due_at: Date | null }>(
    ctx.tx,
    sql`SELECT DISTINCT cr.requirement_id, cr.due_at FROM assignments a JOIN case_requirements cr ON cr.id = a.case_requirement_id
         WHERE a.case_id = ${c.id} AND a.status = 'open' ORDER BY cr.requirement_id`,
  );
  const waiting = await rows<{ assignee_actor_id: string | null }>(
    ctx.tx,
    sql`SELECT DISTINCT assignee_actor_id FROM assignments WHERE case_id = ${c.id} AND status = 'open'`,
  );
  const last = await one<{ milestones_after: string[] }>(
    ctx.tx,
    sql`SELECT milestones_after FROM case_history WHERE case_id = ${c.id} ORDER BY sequence DESC LIMIT 1`,
  );
  const version = await one<{ definition: unknown }>(
    ctx.tx,
    sql`SELECT definition FROM process_versions WHERE id = ${c.process_version_id}`,
  );
  const definition = version ? ProcessDefinition.parse(version.definition) : null;
  const reached = new Set(last?.milestones_after ?? []);
  const active = (definition?.stages ?? [])
    .filter(
      (s) =>
        (s.entersWhen ? reached.has(s.entersWhen) : true) &&
        !reached.has(s.completesAt) &&
        c.final_state === null,
    )
    .map((s) => s.id);
  return {
    active_stage_ids: active,
    open_requirement_ids: open.map((r) => r.requirement_id),
    waiting_on: waiting
      .map((w) => w.assignee_actor_id)
      .filter((a): a is string => a !== null)
      .sort(),
    overdue: open.some((r) => r.due_at !== null && r.due_at < ctx.now),
  };
}

export const getCase = defineOperation({
  name: "get-case",
  group: "cases",
  kind: "read",
  scope: "project",
  tier: 1,
  method: "GET",
  path: "/projects/{project_id}/cases/{case_id}",
  input: z.object({ project_id: z.string(), case_id: z.string(), as_of: asOf }),
  output: z.object({
    case: CaseRow,
    evaluation: Evaluation,
    assignments: z.array(AssignmentRow),
    evidence: z.array(EvidenceRow),
    decisions: z.array(DecisionRow),
  }),
  permissions: ["project.read"],
  phase: 1,
  description:
    "One case with its evaluation: stages, requirements with status and what remains, milestones, open assignments, evidence, and decisions.",
  async handler(ctx, input) {
    const loaded = await loadCase(ctx.tx, {
      caseId: input.case_id,
      projectId: input.project_id,
      ...(input.as_of ? { asOf: input.as_of } : {}),
    });
    const at = input.as_of ?? ctx.now;
    const evaluation = evaluate(loaded.state, at, actorFor(ctx, input.project_id));
    const assignments = await rows<z.input<typeof AssignmentRow>>(
      ctx.tx,
      sql`SELECT ${assignmentColumns} FROM assignments a JOIN case_requirements cr ON cr.id = a.case_requirement_id
           WHERE a.case_id = ${loaded.row.id} AND a.status = 'open' ORDER BY a.id`,
    );
    const evidence = await rows<z.input<typeof EvidenceRow>>(
      ctx.tx,
      sql`SELECT ${evidenceColumns} FROM evidence e LEFT JOIN case_requirements cr ON cr.id = e.case_requirement_id
           JOIN case_history h ON h.id = e.history_id
           WHERE e.case_id = ${loaded.row.id} AND h.sequence <= ${loaded.state.lastSequence} ORDER BY e.id`,
    );
    const decisions = await rows<z.input<typeof DecisionRow>>(
      ctx.tx,
      sql`SELECT ${decisionColumns} FROM decisions d JOIN case_requirements cr ON cr.id = d.case_requirement_id
           JOIN case_history h ON h.id = d.history_id
           WHERE d.case_id = ${loaded.row.id} AND h.sequence <= ${loaded.state.lastSequence} ORDER BY d.id`,
    );
    return { case: loaded.row, evaluation, assignments, evidence, decisions };
  },
});

export const explainCase = defineOperation({
  name: "explain-case",
  group: "cases",
  kind: "read",
  scope: "project",
  tier: 1,
  method: "GET",
  path: "/projects/{project_id}/cases/{case_id}/explain",
  input: z.object({ project_id: z.string(), case_id: z.string() }),
  output: z.object({
    blockers: z.array(z.string()),
    requirements: z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        status: z.string(),
        why_required: z.string(),
        explanation: z.string(),
        may_act: z.array(z.string()),
      }),
    ),
    ended: z.string().nullable(),
  }),
  permissions: ["project.read"],
  phase: 1,
  description:
    "Plain-language answers: what blocks completion, why each requirement applies, and what the caller may do.",
  async handler(ctx, input) {
    const loaded = await loadCase(ctx.tx, { caseId: input.case_id, projectId: input.project_id });
    const evaluation = evaluate(loaded.state, ctx.now, actorFor(ctx, input.project_id));
    return {
      blockers: evaluation.blockers,
      requirements: evaluation.requirements.map((r) => ({
        id: r.id,
        name: r.name,
        status: r.status,
        why_required: r.whyRequired,
        explanation: r.explanation,
        may_act: evaluation.actions.filter((a) => a.requirementId === r.id).map((a) => a.command),
      })),
      ended: evaluation.ended
        ? `This case ended on ${evaluation.ended.at.slice(0, 10)} as ${evaluation.ended.state}.`
        : null,
    };
  },
});

export const getCaseHistory = defineOperation({
  name: "get-case-history",
  group: "cases",
  kind: "read",
  scope: "project",
  tier: 1,
  method: "GET",
  path: "/projects/{project_id}/cases/{case_id}/history",
  input: z.object({ project_id: z.string(), case_id: z.string(), as_of: asOf, ...pageInput }),
  output: page(HistoryEntryPublic),
  permissions: ["project.read"],
  phase: 1,
  description: "Every command applied to the case, in order.",
  async handler(ctx, input) {
    const c = await one<{ id: string }>(
      ctx.tx,
      sql`SELECT id FROM cases WHERE id = ${input.case_id} AND project_id = ${input.project_id}`,
    );
    if (!c) throw notFound("That case was not found.");
    const after = decodeCursor(input.cursor);
    const items = await rows<z.input<typeof HistoryEntryPublic>>(
      ctx.tx,
      sql`SELECT ${historyColumns} FROM case_history h LEFT JOIN case_requirements cr ON cr.id = h.case_requirement_id
           WHERE h.case_id = ${c.id}
             AND (${input.as_of ?? null}::timestamptz IS NULL OR h.occurred_at <= ${input.as_of ?? null}::timestamptz)
             AND (${after}::uuid IS NULL OR h.id > ${after}::uuid) ORDER BY h.id LIMIT ${input.limit + 1}`,
    );
    return toPage(items, input.limit);
  },
});

export const listEvidence = defineOperation({
  name: "list-evidence",
  group: "evidence",
  kind: "read",
  scope: "project",
  tier: 1,
  method: "GET",
  path: "/projects/{project_id}/cases/{case_id}/evidence",
  input: z.object({ project_id: z.string(), case_id: z.string(), ...pageInput }),
  output: page(EvidenceRow),
  permissions: ["project.read"],
  phase: 1,
  description: "Everything bound to the case as evidence.",
  async handler(ctx, input) {
    const c = await one<{ id: string }>(
      ctx.tx,
      sql`SELECT id FROM cases WHERE id = ${input.case_id} AND project_id = ${input.project_id}`,
    );
    if (!c) throw notFound("That case was not found.");
    const after = decodeCursor(input.cursor);
    const items = await rows<z.input<typeof EvidenceRow>>(
      ctx.tx,
      sql`SELECT ${evidenceColumns} FROM evidence e LEFT JOIN case_requirements cr ON cr.id = e.case_requirement_id
           WHERE e.case_id = ${c.id} AND (${after}::uuid IS NULL OR e.id > ${after}::uuid) ORDER BY e.id LIMIT ${input.limit + 1}`,
    );
    return toPage(items, input.limit);
  },
});

export const getEvidence = defineOperation({
  name: "get-evidence",
  group: "evidence",
  kind: "read",
  scope: "handler",
  tier: 1,
  method: "GET",
  path: "/evidence/{evidence_id}",
  input: z.object({ evidence_id: z.string() }),
  output: EvidenceRow,
  permissions: ["project.read"],
  phase: 1,
  description: "One evidence item.",
  async handler(ctx, input) {
    const item = await one<z.input<typeof EvidenceRow> & { project_id: string }>(
      ctx.tx,
      sql`SELECT ${evidenceColumns}, e.project_id FROM evidence e LEFT JOIN case_requirements cr ON cr.id = e.case_requirement_id WHERE e.id = ${input.evidence_id}`,
    );
    if (!item) throw notFound("That evidence was not found.");
    ctx.require("project.read", item.project_id);
    const { project_id: _p, ...row } = item;
    return row;
  },
});

export const listAssignments = defineOperation({
  name: "list-assignments",
  group: "assignments",
  kind: "read",
  scope: "handler",
  tier: 1,
  method: "GET",
  path: "/assignments",
  input: z.object({
    mine: z.coerce.boolean().optional(),
    case_id: z.string().optional(),
    overdue: z.coerce.boolean().optional(),
    status: z.enum(["open", "completed", "no_longer_needed", "cancelled"]).optional(),
    ...pageInput,
  }),
  output: page(AssignmentRow),
  permissions: [],
  phase: 1,
  description:
    "Assignments: mine, by case, or overdue. Mine includes open assignments any eligible member may take when the caller is eligible.",
  async handler(ctx, input) {
    const after = decodeCursor(input.cursor);
    const status = input.status ?? "open";
    const found = await rows<
      z.input<typeof AssignmentRow> & {
        project_id: string;
        requirement_id: string;
        process_version_id: string;
      }
    >(
      ctx.tx,
      sql`SELECT ${assignmentColumns}, a.project_id, c.process_version_id FROM assignments a
           JOIN case_requirements cr ON cr.id = a.case_requirement_id JOIN cases c ON c.id = a.case_id
           WHERE a.status = ${status}
             AND ${ctx.permissions.projectFilter("project.read", sql`a.project_id`)}
             AND (${input.case_id ?? null}::uuid IS NULL OR a.case_id = ${input.case_id ?? null}::uuid)
             AND (${input.overdue ?? null}::boolean IS NULL OR ${input.overdue ?? null}::boolean = (a.due_at IS NOT NULL AND a.due_at < ${ctx.now}))
             AND (${input.mine ?? false}::boolean = false OR a.assignee_actor_id = ${ctx.actor.id} OR a.assignee_actor_id IS NULL)
             AND (${after}::uuid IS NULL OR a.id > ${after}::uuid) ORDER BY a.id LIMIT ${input.mine ? 500 : input.limit + 1}`,
    );
    let items = found;
    if (input.mine) {
      // An unassigned Assignment is mine when I hold the Role its Requirement names.
      const held = await rows<{ name: string; project_id: string | null }>(
        ctx.tx,
        sql`SELECT r.name, rg.project_id FROM role_grants rg JOIN roles r ON r.id = rg.role_id JOIN members m ON m.id = rg.member_id
             WHERE m.actor_id = ${ctx.actor.id} AND m.status = 'active' AND rg.revoked_at IS NULL`,
      );
      const definitions = new Map<string, ProcessDefinition>();
      const mine: typeof found = [];
      for (const a of found) {
        if (a.assignee_actor_id === ctx.actor.id) {
          mine.push(a);
          continue;
        }
        let definition = definitions.get(a.process_version_id);
        if (!definition) {
          const v = await one<{ definition: unknown }>(
            ctx.tx,
            sql`SELECT definition FROM process_versions WHERE id = ${a.process_version_id}`,
          );
          definition = ProcessDefinition.parse(v?.definition);
          definitions.set(a.process_version_id, definition);
        }
        const requirement = definition.requirements.find((r) => r.id === a.requirement_id);
        const policy = requirement?.assignment;
        if (
          policy &&
          "role" in policy &&
          held.some(
            (h) =>
              h.name === policy.role && (h.project_id === null || h.project_id === a.project_id),
          )
        ) {
          mine.push(a);
        }
      }
      items = mine.slice(0, input.limit + 1);
    }
    return toPage(
      items.map(({ project_id: _p, process_version_id: _v, ...row }) => row),
      input.limit,
    );
  },
});

export const getAssignment = defineOperation({
  name: "get-assignment",
  group: "assignments",
  kind: "read",
  scope: "handler",
  tier: 1,
  method: "GET",
  path: "/assignments/{assignment_id}",
  input: z.object({ assignment_id: z.string() }),
  output: z.object({
    assignment: AssignmentRow,
    case: CaseRow,
    requirement: Evaluation.shape.requirements.element,
    evidence: z.array(EvidenceRow),
  }),
  permissions: ["project.read"],
  phase: 1,
  description:
    "One assignment: what the requirement needs, what is bound toward it, who else must act, and the deadline.",
  async handler(ctx, input) {
    const a = await one<z.input<typeof AssignmentRow> & { project_id: string }>(
      ctx.tx,
      sql`SELECT ${assignmentColumns}, a.project_id FROM assignments a JOIN case_requirements cr ON cr.id = a.case_requirement_id WHERE a.id = ${input.assignment_id}`,
    );
    if (!a) throw notFound("That assignment was not found.");
    ctx.require("project.read", a.project_id);
    const loaded = await loadCase(ctx.tx, { caseId: a.case_id });
    const evaluation = evaluate(loaded.state, ctx.now, actorFor(ctx, a.project_id));
    const requirement = evaluation.requirements.find((r) => r.id === a.requirement_id);
    if (!requirement) throw notFound("That assignment was not found.");
    const evidence = await rows<z.input<typeof EvidenceRow>>(
      ctx.tx,
      sql`SELECT ${evidenceColumns} FROM evidence e LEFT JOIN case_requirements cr ON cr.id = e.case_requirement_id
           WHERE e.case_id = ${a.case_id} AND (e.case_requirement_id = ${a.case_requirement_id} OR e.case_requirement_id IS NULL) ORDER BY e.id`,
    );
    const { project_id: _p, ...assignment } = a;
    return { assignment, case: loaded.row, requirement, evidence };
  },
});

export const caseReadOperations = [
  listCases,
  getCase,
  explainCase,
  getCaseHistory,
  listEvidence,
  getEvidence,
  listAssignments,
  getAssignment,
];
