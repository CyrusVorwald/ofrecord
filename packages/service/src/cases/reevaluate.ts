import { uuidv7 } from "@ofrecord/db/ids";
import { type Fact, historyCommand, run } from "@ofrecord/engine";
import { sql } from "drizzle-orm";
import { asSystem } from "../permissions.ts";
import { recordDisplayNames } from "../records/display-name.ts";
import type { OperationContext } from "../registry/definition.ts";
import { rows } from "../session/index.ts";
import { entryInstant } from "./instant.ts";
import { loadCase } from "./load-state.ts";
import { persistResult } from "./persist.ts";

/**
 * After a Record's values change, its cases' titles follow, and every open case is re-evaluated under
 * its own row lock, in id order so two concurrent changes never deadlock (docs/case-model.md,
 * `reevaluate`). The System is the Actor and the session, as for the deadline, so a Case the caller
 * does not read is found too; a throw rolls the savepoint back, binding and all. A re-evaluation
 * that changes nothing writes nothing.
 */
export async function afterRecordChange(
  ctx: OperationContext,
  recordId: string,
  /** The changed Attributes with their values before the change, as literals. */
  previous: Record<string, Fact>,
): Promise<void> {
  await asSystem(ctx.tx, ctx.session, async (tx, system) => {
    const systemCtx: OperationContext = { ...ctx, tx, actor: { ...system, kind: "system" } };
    const changedSlugs = Object.keys(previous);
    const cases = await rows<{
      id: string;
      record_id: string;
      number: number;
      title: string;
      final_state: string | null;
    }>(
      tx,
      sql`SELECT id, record_id, number, title, final_state FROM cases WHERE record_id = ${recordId} ORDER BY id FOR UPDATE`,
    );
    // The rows are locked in id order above; those whose title moved are retitled.
    const titleOf = await recordDisplayNames(tx, cases, null);
    for (const c of cases.filter((c) => titleOf(c) !== c.title)) {
      await tx.execute(sql`UPDATE cases SET title = ${titleOf(c)} WHERE id = ${c.id}`);
    }
    const emits: (() => Promise<string[]>)[] = [];
    for (const c of cases.filter((c) => c.final_state === null)) {
      const loaded = await loadCase(tx, { caseId: c.id });
      const relevant = changedSlugs.filter((s) => s in loaded.state.facts);
      if (relevant.length === 0) continue;
      // Each Case's entry has its own instant, read with its row locked (instant.ts, `entryInstant`).
      const now = await entryInstant(tx, c.id, ctx.clock.now());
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
        { id: system.id, kind: "system", permissions: [] },
        now,
      );
      if (!result.ok || !result.changed) continue;
      const persisted = await persistResult({
        ctx: systemCtx,
        loaded,
        result,
        historyId: uuidv7(),
        processVersionId: loaded.row.process_version_id,
        command: historyCommand("reevaluate"),
        now,
      });
      emits.push(persisted.emit);
    }
    // The events last, once every Case is written (persist.ts, `Persisted.emit`).
    for (const emit of emits) await emit();
  });
}
