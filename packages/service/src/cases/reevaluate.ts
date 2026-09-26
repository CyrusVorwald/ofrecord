import { uuidv7 } from "@ofrecord/db/ids";
import { type Fact, run } from "@ofrecord/engine";
import { sql } from "drizzle-orm";
import type { OperationContext } from "../registry/definition.ts";
import { one, rows } from "../session/index.ts";
import { historyCommands } from "./history.ts";
import { loadCase } from "./load-state.ts";
import { entryInstant, persistResult } from "./persist.ts";

/**
 * After a Record's Attribute values change, every open Case about the Record is re-evaluated under
 * its own row lock, in id order so two concurrent changes never deadlock (docs/case-model.md,
 * `reevaluate`). The System is the Actor; a re-evaluation that changes nothing writes nothing.
 */
export async function afterRecordChange(
  ctx: OperationContext,
  recordId: string,
  /** The changed Attributes with their values before the change, as literals. */
  previous: Record<string, Fact>,
): Promise<string[]> {
  const changedSlugs = Object.keys(previous);
  const open = await rows<{ id: string }>(
    ctx.tx,
    sql`SELECT id FROM cases WHERE record_id = ${recordId} AND final_state IS NULL ORDER BY id FOR UPDATE`,
  );
  if (open.length === 0) return [];
  const system = await one<{ system_actor_id: string }>(
    ctx.tx,
    sql`SELECT system_actor_id FROM organizations WHERE id = ${ctx.session.organizationId}`,
  );
  const systemActor = {
    id: system?.system_actor_id as string,
    kind: "system" as const,
    permissions: [] as string[],
  };
  const recorded: string[] = [];
  for (const c of open) {
    const loaded = await loadCase(ctx.tx, { caseId: c.id });
    // Each Case's entry has its own instant, read with its row locked (persist.ts, `entryInstant`).
    const now = await entryInstant(ctx.tx, c.id, ctx.clock.now());
    const relevant = changedSlugs.filter((s) => s in loaded.state.facts);
    if (relevant.length === 0) continue;
    // The state carries the facts before the change; the command brings the facts after it.
    const before = {
      ...loaded.state,
      facts: {
        ...loaded.state.facts,
        ...Object.fromEntries(relevant.map((s) => [s, previous[s] ?? null])),
      },
    };
    const result = run(
      before,
      { command: "reevaluate", facts: loaded.state.facts, changedAttributes: relevant },
      systemActor,
      now,
    );
    if (!result.ok || !result.changed) continue;
    const historyId = uuidv7();
    const asSystem: OperationContext = {
      ...ctx,
      actor: {
        id: systemActor.id,
        kind: "system",
        displayName: loaded.state.names.actors[systemActor.id] ?? "System",
      },
    };
    await persistResult({
      ctx: asSystem,
      loaded,
      result,
      historyId,
      processVersionId: loaded.row.process_version_id,
      command: historyCommands.reevaluate,
      now,
    });
    recorded.push(c.id);
  }
  return recorded;
}
