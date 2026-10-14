import type { OutputOf } from "@ofrecord/schemas";
import type { getDraft } from "@ofrecord/schemas/contracts/drafts";
import { sql } from "drizzle-orm";
import { changesSince } from "../cases/history-names.ts";
import { loadCase } from "../cases/load-state.ts";
import { recordsByIds } from "../records/index.ts";
import type { OperationContext } from "../registry/definition.ts";
import { one, type Tx } from "../session/index.ts";
import { caseVersionOf, type DraftRow, effectiveInput, statusOf, summaryOf } from "./store.ts";

/**
 * A Draft as its page reads it (ADR 0013, section 4): each field with what the record holds now and
 * what the Draft sets, what it acts on, and, once its Case has moved past its base, the sentences of
 * what changed since. Read by `get-draft` alone, so the write path never imports the reads it needs.
 */

type Detail = OutputOf<typeof getDraft>;

/** Input fields that name what an act is on, which the page shows as its header, not as fields. */
const hidden = (key: string) =>
  key.endsWith("_id") || key.endsWith("_ids") || key === "expected_version";

const labels: Record<string, string> = {
  body: "Text",
  reason: "Reason",
  rationale: "Reason",
  condition_text: "Condition",
  outcome: "Outcome",
  name: "Name",
  title: "Title",
  description: "Description",
  email: "Email",
  condition: "Condition",
  access: "Access",
};
const labelOf = (key: string) =>
  labels[key] ?? `${key.charAt(0).toUpperCase()}${key.slice(1).replaceAll("_", " ")}`;

type Field = Detail["fields"][number];

/**
 * Each field the act sets, as the Draft page labels it: a record's values one by one with what the
 * record holds now, and every other field the drafter proposed, ticked when sending includes it.
 */
/** A record's values one by one, each with what the record holds now. */
async function valueFields(
  ctx: OperationContext,
  row: DraftRow,
  textFields: ReadonlySet<string>,
): Promise<Field[]> {
  const recordId = typeof row.input.record_id === "string" ? row.input.record_id : null;
  const record = recordId ? (await recordsByIds(ctx, [recordId]))[0] : undefined;
  const facts = new Map((record?.facts ?? []).map((f) => [f.slug, f]));
  const proposed = (row.input.values ?? {}) as Record<string, unknown>;
  const values = (effectiveInput(row).values ?? {}) as Record<string, unknown>;
  return Object.entries(proposed).map(([slug, value]) => {
    const path = `values.${slug}`;
    return {
      field: path,
      label: facts.get(slug)?.label ?? labelOf(slug),
      kind: textFields.has(path) ? "text" : "value",
      old: facts.get(slug)?.text ?? null,
      proposed: value,
      value: values[slug] ?? null,
      included: slug in values,
      optional: true,
    };
  });
}

async function fieldsOf(
  ctx: OperationContext,
  row: DraftRow,
  optional: (key: string) => boolean,
): Promise<Field[]> {
  const now = effectiveInput(row);
  const textFields = new Set(row.provenance.map((p) => p.field));
  const fields: Field[] = [];
  for (const [key, proposed] of Object.entries(row.input)) {
    if (hidden(key)) continue;
    if (key === "values" && proposed && typeof proposed === "object") {
      fields.push(...(await valueFields(ctx, row, textFields)));
      continue;
    }
    fields.push({
      field: key,
      label: labelOf(key),
      kind: textFields.has(key) ? "text" : "value",
      old: null,
      proposed,
      value: now[key] ?? null,
      included: key in now,
      optional: optional(key),
    });
  }
  return fields;
}

/** What the Draft acts on, for its page's header. */
async function subjectOf(tx: Tx, row: DraftRow): Promise<Detail["subject"]> {
  if (!row.case_id) return null;
  const requirementId =
    typeof row.input.requirement_id === "string" ? row.input.requirement_id : null;
  const found = await one<{
    slug: string;
    number: number;
    title: string;
    requirement_name: string | null;
  }>(
    tx,
    sql`SELECT p.slug, c.number, c.title,
               (SELECT r->>'name' FROM process_versions pv, jsonb_array_elements(pv.definition->'requirements') r
                 WHERE pv.id = c.process_version_id AND r->>'id' = ${requirementId}) AS requirement_name
          FROM cases c JOIN projects p ON p.id = c.project_id WHERE c.id = ${row.case_id}`,
  );
  return found
    ? {
        project_slug: found.slug,
        case_number: found.number,
        case_title: found.title,
        requirement_name: found.requirement_name,
      }
    : null;
}

/** One Draft as its page reads it, with what changed since its base once it is stale. */
export async function detailOf(
  ctx: OperationContext,
  row: DraftRow,
  optional: (key: string) => boolean,
): Promise<Detail> {
  const caseVersion = await caseVersionOf(ctx.tx, row.case_id);
  const status = statusOf(row, caseVersion);
  let staleChanges: string[] | null = null;
  if (status === "stale" && row.case_id && row.base_version !== null) {
    const loaded = await loadCase(ctx, { caseId: row.case_id });
    staleChanges = await changesSince(ctx, loaded, row.base_version, ctx.actor.id);
  }
  return {
    ...(await summaryOf(ctx, row, caseVersion)),
    subject: await subjectOf(ctx.tx, row),
    changes: row.changes,
    decision: row.decision,
    base_version: row.base_version,
    case_version: caseVersion,
    stale_changes: staleChanges,
    input: row.input,
    amended_input: row.amended_input,
    fields: await fieldsOf(ctx, row, optional),
    provenance: row.provenance,
    discard_reason: row.discard_reason,
    resolved_at: row.resolved_at?.toISOString() ?? null,
    result: row.result ?? null,
  };
}
