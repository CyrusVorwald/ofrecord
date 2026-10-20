import type { DraftFate } from "@ofrecord/engine";
import { sql } from "drizzle-orm";
import { rows, type Tx } from "../session/index.ts";
import { uuidArray } from "../sql.ts";

/**
 * What became of the Drafts on `caseIds` resolved by `asOf`, from `draft_outcomes`, which holds no
 * text and is read as its Case is (ADR 0013, section 4), so every reader of the Case counts them.
 */
export function draftFates(tx: Tx, caseIds: string[], asOf: Date): Promise<DraftFate[]> {
  if (!caseIds.length) return Promise.resolve([]);
  return rows<DraftFate>(
    tx,
    sql`SELECT draft_id, case_id, outcome, drafted_at, resolved_at FROM draft_outcomes
         WHERE case_id = ANY(${uuidArray(caseIds)}) AND resolved_at <= ${asOf}`,
  );
}
