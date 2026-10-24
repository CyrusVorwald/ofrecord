import { measures } from "@ofrecord/schemas/insights";
import { sql } from "drizzle-orm";
import { rows, type Tx } from "../session/index.ts";
import { uuidArray } from "../sql.ts";

/**
 * Which rows a replay can still read (DECISIONS.md, A replay reads with the runner's access now and
 * says what changed): of the rows counted then and not now, those the session reads now no longer
 * match, and the rest it cannot read. The sentence is the engine's (`replaySentence`).
 */

type Measure = keyof typeof measures;

/** Where a measure's counted ids live, and the column that holds them. */
const rowsOf = {
  rows: {
    cases: { table: "cases", id: "id" },
    requirements: { table: "case_requirements", id: "id" },
    decisions: { table: "decisions", id: "id" },
  },
  drafts: { table: "draft_outcomes", id: "draft_id" },
} as const;

/** Of `ids`, those the session can read now. */
export async function readable(tx: Tx, measure: Measure, ids: string[]): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const m = measures[measure];
  const where = m.reads === "drafts" ? rowsOf.drafts : rowsOf.rows[m.subject];
  const found = await rows<{ id: string }>(
    tx,
    sql`SELECT ${sql.raw(where.id)}::text AS id FROM ${sql.raw(where.table)} WHERE ${sql.raw(where.id)} = ANY(${uuidArray(ids)})`,
  );
  return new Set(found.map((r) => r.id));
}
