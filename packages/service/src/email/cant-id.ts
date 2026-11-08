import { isRowId } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { one, type Tx } from "../session/index.ts";

/**
 * The id of the acknowledgement "Can't do this?" raises (wave 7, outside O25): the
 * `case_requirements` row of the Requirement the person cannot act on, so its notice opens that
 * Requirement's reassignment through sign-in, then the random end of the comment it rides with, so
 * each comment raises its own. 54 characters whatever the Requirement's id, so it fits the 64 an
 * added step's id takes (schemas A-5; a Condition's step's own id is 25 or more).
 */
export const CANT_PREFIX = "cant-";
const ROW_ID = 36;

export const cantId = (caseRequirementId: string, commentId: string): string =>
  `${CANT_PREFIX}${caseRequirementId}-${commentId.slice(-12)}`;

/** The Requirement a "Can't do this?" acknowledgement is about, or undefined for any other id. */
export async function cantTarget(tx: Tx, id: string): Promise<string | undefined> {
  if (!id.startsWith(CANT_PREFIX)) return undefined;
  const row = id.slice(CANT_PREFIX.length, CANT_PREFIX.length + ROW_ID);
  if (!isRowId(row)) return undefined;
  const found = await one<{ requirement_id: string }>(
    tx,
    sql`SELECT requirement_id FROM case_requirements WHERE id = ${row}`,
  );
  return found?.requirement_id;
}
