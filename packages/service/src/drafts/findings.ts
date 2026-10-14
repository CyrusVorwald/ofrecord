import { isRowId, unwrapped } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { one, type Tx } from "../session/index.ts";

/**
 * The findings that make a 2a write sensitive (ADR 0013, section 3), each read before the write:
 * text the model may have written, an audience outside the Organization, and a preview that cannot
 * be undone. Outside text read in a turn is the assistant's alone, and there is no assistant yet;
 * over MCP and REST the audience rule stands in for it, as the ADR says.
 */

const ISO_DATE = /^\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:\d{2})?)?$/;
const NUMBER = /^-?\d+(\.\d+)?$/;
const CURRENCY = /^[A-Z]{3}$/;

/** Whether a string where any value may stand reads as words someone wrote, not an id or a figure. */
const looksWritten = (value: string): boolean =>
  value.trim() !== "" &&
  !isRowId(value) &&
  !ISO_DATE.test(value) &&
  !NUMBER.test(value) &&
  !CURRENCY.test(value);

/**
 * A field that names a row or a definition by its id or slug, or a choice from a closed list such
 * as a decision's Outcome, which no one writes as prose.
 */
const names = (key: string) =>
  /(^|_)(id|ids|slug)$/.test(key) ||
  /^(outcome|kind|status|layer|effect|mode|access|channel|scope)$/.test(key);

/** A string schema with no format and no pattern: a name, a title, a body, a reason. */
const freeString = (schema: z.ZodType): boolean =>
  schema instanceof z.ZodString && !(schema as z.ZodString & { format: string | null }).format;

/**
 * The paths of the input's free-text values: every string a free string schema holds, and every
 * string where the contract takes any value (an Attribute value by its slug) that reads as written
 * words. Over MCP or REST the server cannot see whose words they are, so every such value is the
 * model's (ADR 0013, section 3).
 */
export function freeTextPaths(schema: z.ZodType, value: unknown, path = ""): string[] {
  const s = unwrapped(schema);
  const at = (key: string) => (path ? `${path}.${key}` : key);
  if (typeof value === "string")
    return (
      s instanceof z.ZodUnknown || s instanceof z.ZodAny
        ? looksWritten(value)
        : freeString(s) && value.trim() !== ""
    )
      ? [path]
      : [];
  if (Array.isArray(value)) {
    const element = s instanceof z.ZodArray ? (s.element as z.ZodType) : z.unknown();
    return value.flatMap((v, i) => freeTextPaths(element, v, at(String(i))));
  }
  if (value === null || typeof value !== "object") return [];
  const entries = Object.entries(value as Record<string, unknown>);
  if (s instanceof z.ZodObject) {
    const shape = s.shape as Record<string, z.ZodType>;
    return entries
      .filter(([k]) => !names(k))
      .flatMap(([k, v]) => freeTextPaths(shape[k] ?? z.unknown(), v, at(k)));
  }
  const inner = s instanceof z.ZodRecord ? (s._zod.def.valueType as z.ZodType) : z.unknown();
  return entries.flatMap(([k, v]) => freeTextPaths(inner, v, at(k)));
}

/**
 * Whether the write's result is one someone outside the Organization can see: a Case an External
 * Participant is asked on, or a Record an External Participant was invited for (ADR 0013, section
 * 3). Shares are not built; when they are, a live Share of the Case joins this.
 */
export async function reachesOutside(tx: Tx, input: Record<string, unknown>): Promise<boolean> {
  const caseId = typeof input.case_id === "string" ? input.case_id : null;
  const recordId = typeof input.record_id === "string" ? input.record_id : null;
  if (!caseId && !recordId) return false;
  const found = await one<{ outside: boolean }>(
    tx,
    sql`SELECT (
          ${caseId}::uuid IS NOT NULL AND EXISTS (
            SELECT 1 FROM assignments a JOIN actors x ON x.id = a.assignee_actor_id
             WHERE a.case_id = ${caseId}::uuid AND x.kind = 'external_participant' AND x.disabled_at IS NULL)
        ) OR (
          ${recordId}::uuid IS NOT NULL AND EXISTS (
            SELECT 1 FROM external_participants ep JOIN actors x ON x.id = ep.actor_id
             WHERE ep.party_record_id = ${recordId}::uuid AND x.disabled_at IS NULL)
        ) AS outside`,
  );
  return found?.outside ?? false;
}

/**
 * Whether the transaction so far superseded a Decision or sent one back for reconfirmation, read
 * inside a rehearsal before it rolls back: the rows this transaction wrote carry its id. Undo does
 * not bring back a Decision's standing, so such a write cannot be taken back (ADR 0013, section 3).
 */
export async function supersededHere(tx: Tx): Promise<boolean> {
  const found = await one<{ moved: boolean }>(
    tx,
    sql`SELECT EXISTS (
          SELECT 1 FROM decisions
           WHERE superseded_by_history_id IS NOT NULL AND xmin::text::bigint = txid_current() % 4294967296
        ) OR EXISTS (
          SELECT 1 FROM case_requirements
           WHERE awaiting_reconfirmation AND xmin::text::bigint = txid_current() % 4294967296
        ) AS moved`,
  );
  return found?.moved ?? false;
}
