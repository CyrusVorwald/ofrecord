import { joinNames } from "@ofrecord/engine";
import { measures } from "@ofrecord/schemas/insights";
import { sql } from "drizzle-orm";
import { rows, type Tx } from "../session/index.ts";
import { uuidArray } from "../sql.ts";

/**
 * What a replay found against the stored run (DECISIONS.md, A replay reads with the runner's
 * access now and says what changed): the stored run stays the proof, and each row it counted that
 * the replay did not is told apart as one the runner can no longer read or one they read that no
 * longer matches, beside the rows that match now and did not then.
 */

type Measure = keyof typeof measures;

/** Where a measure's counted ids live, and the column that holds them. */
const rowsOf: Record<string, { table: string; id: string }> = {
  cases: { table: "cases", id: "id" },
  requirements: { table: "case_requirements", id: "id" },
  decisions: { table: "decisions", id: "id" },
};

/** The noun of a measure's rows: its subject's, or a Draft for what became of Drafts. */
export const rowNoun = (measure: Measure): readonly [string, string] =>
  measure === "draft_outcomes"
    ? ["draft", "drafts"]
    : (
        {
          cases: ["case", "cases"],
          requirements: ["requirement", "requirements"],
          decisions: ["decision", "decisions"],
        } as const
      )[measures[measure].subject];

/** Of `ids`, those the session can read now. */
export async function readable(tx: Tx, measure: Measure, ids: string[]): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const where =
    measure === "draft_outcomes"
      ? { table: "draft_outcomes", id: "draft_id" }
      : (rowsOf[measures[measure].subject] as { table: string; id: string });
  const found = await rows<{ id: string }>(
    tx,
    sql`SELECT ${sql.raw(where.id)}::text AS id FROM ${sql.raw(where.table)} WHERE ${sql.raw(where.id)} = ANY(${uuidArray(ids)})`,
  );
  return new Set(found.map((r) => r.id));
}

export interface Comparison {
  added: string[];
  unreadable: string[];
  no_longer_match: string[];
  same_numbers: boolean;
}

const counted = (n: number, [one, many]: readonly [string, string]) =>
  `${n} ${n === 1 ? one : many}`;

/** "Replayed: same 47 cases, same numbers." or each change in plain words. */
export function replaySentence(
  c: Comparison,
  total: number,
  noun: readonly [string, string],
): string {
  const parts: string[] = [];
  if (c.unreadable.length)
    parts.push(
      `${counted(c.unreadable.length, noun)} counted then ${c.unreadable.length === 1 ? "is" : "are"} not readable now`,
    );
  if (c.no_longer_match.length)
    parts.push(
      `${counted(c.no_longer_match.length, noun)} no longer ${c.no_longer_match.length === 1 ? "matches" : "match"}`,
    );
  if (c.added.length)
    parts.push(
      `${counted(c.added.length, noun)} ${c.added.length === 1 ? "matches" : "match"} now that did not then`,
    );
  if (parts.length) return `Replayed: ${joinNames(parts)}.`;
  return c.same_numbers
    ? `Replayed: same ${counted(total, noun)}, same numbers.`
    : `Replayed: the same ${noun[1]}, but the numbers differ, so how they are counted has changed.`;
}
