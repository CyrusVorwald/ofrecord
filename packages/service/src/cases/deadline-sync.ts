import { evaluate } from "@ofrecord/engine";
import { sql } from "drizzle-orm";
import { deadline } from "../jobs/kinds/deadline.ts";
import type { OperationContext } from "../registry/definition.ts";
import type { Scope } from "../scope.ts";
import { rows } from "../session/index.ts";
import { jsonb } from "../sql.ts";
import { loadCase } from "./load-state.ts";

const HOUR_MS = 3_600_000;

/**
 * Brings each open Requirement's stored deadline, and its open Assignments', to the one the
 * evaluation reads now, with a wake-up call for each that moved (docs/process-definition.md,
 * Deadlines). Only what the case's history does not hold moves one: an administrator's recompute
 * onto the Organization's calendar, which its audit entry records. Takes the Case lock.
 */
export async function syncDeadlines(
  ctx: Pick<OperationContext, "tx" | "defaults">,
  scope: Scope,
  caseId: string,
): Promise<number> {
  const loaded = await loadCase(
    { tx: ctx.tx, now: scope.now, defaults: ctx.defaults },
    { caseId, forUpdate: true },
  );
  if (loaded.row.final_state) return 0;
  const evaluation = evaluate(loaded.state, scope.now);
  const stored = await rows<{ id: string; requirement_id: string; due_at: Date | null }>(
    ctx.tx,
    sql`SELECT id, requirement_id, due_at FROM case_requirements WHERE case_id = ${caseId} AND opened_at IS NOT NULL`,
  );
  const moved = stored.flatMap((row) => {
    const r = evaluation.requirements.find((x) => x.id === row.requirement_id);
    const due = r?.dueAt ?? null;
    if (!r || due === (row.due_at?.toISOString() ?? null)) return [];
    const spec = loaded.state.definition.requirements.find((x) => x.id === r.id);
    return [{ id: row.id, due, afterHours: spec?.escalation?.afterHours }];
  });
  if (moved.length === 0) return 0;
  const changes = moved.map(({ id, due }) => ({ id, due }));
  await ctx.tx.execute(
    sql`UPDATE case_requirements cr SET due_at = m.due FROM jsonb_to_recordset(${jsonb(changes)}) AS m(id uuid, due timestamptz) WHERE cr.id = m.id`,
  );
  await ctx.tx.execute(
    sql`UPDATE assignments a SET due_at = m.due FROM jsonb_to_recordset(${jsonb(changes)}) AS m(id uuid, due timestamptz)
         WHERE a.case_requirement_id = m.id AND a.status = 'open'`,
  );
  const calls = moved.flatMap(({ id, due, afterHours }) => {
    if (!due) return [];
    const call = { case_id: caseId, case_requirement_id: id, kind: "due" as const, due_at: due };
    if (afterHours === undefined) return [call];
    const at = new Date(new Date(due).getTime() + afterHours * HOUR_MS).toISOString();
    return [call, { ...call, kind: "escalate" as const, due_at: at }];
  });
  await deadline.enqueueAll(ctx.tx, scope, calls, { runAt: (p) => new Date(p.due_at) });
  return moved.length;
}
