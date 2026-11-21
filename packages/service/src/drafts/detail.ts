import { humanizeKey } from "@ofrecord/engine";
import type { OutputOf } from "@ofrecord/schemas";
import type { getDraft } from "@ofrecord/schemas/contracts/drafts";
import { changesSince } from "../cases/history-names.ts";
import { loadCase } from "../cases/load-state.ts";
import { recordsByIds } from "../records/index.ts";
import type { OperationContext } from "../registry/definition.ts";
import { type DraftRow, draftCaseStanding, effectiveInput, statusOf, summaryOf } from "./store.ts";
import { audienceOf } from "./subject.ts";

/**
 * A Draft as its page reads it (ADR 0013, section 4): each field with what the record holds now and
 * what the Draft sets, what it acts on, and, once its Case has moved past its base, the sentences of
 * what changed since. Read by `get-draft` alone, so the write path never imports the reads it needs.
 */

type Detail = OutputOf<typeof getDraft>;

/**
 * Input fields that name what an act is on, which the page shows as its header, not as fields: ids
 * (a new row's own `id` too), the version expected, and a new page's kind, which its confirmation
 * says ("Start the minutes").
 */
const hidden = (key: string, operation: string) =>
  key === "id" ||
  key.endsWith("_id") ||
  key.endsWith("_ids") ||
  key === "expected_version" ||
  (key === "kind" && operation === "create-page");

/** A page's content, which the Draft page shows in the page editor, never as its stored form. */
const isPageDoc = (value: unknown) =>
  value !== null && typeof value === "object" && (value as { type?: unknown }).type === "doc";

const labels: Record<string, string> = {
  body: "Text",
  content: "Page text",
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
const labelOf = (key: string) => labels[key] ?? humanizeKey(key);

type Field = Detail["fields"][number];

/** A record's values one by one, each with what the record holds now. */
async function valueFields(
  ctx: OperationContext,
  row: DraftRow,
  textFields: ReadonlySet<string>,
): Promise<Field[]> {
  const recordId = typeof row.input.record_id === "string" ? row.input.record_id : null;
  // Sending a Draft is a decision, so its money is exact (I18-2), as `proposed` is.
  const record = recordId
    ? (await recordsByIds(ctx, [recordId], undefined, "money"))[0]
    : undefined;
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

/**
 * Each field the act sets, as the Draft page labels it: a record's values one by one with what the
 * record holds now, and every other field the drafter proposed, ticked when sending includes it.
 */
async function fieldsOf(
  ctx: OperationContext,
  row: DraftRow,
  optional: (key: string) => boolean,
): Promise<Field[]> {
  const now = effectiveInput(row);
  const textFields = new Set(row.provenance.map((p) => p.field));
  const fields: Field[] = [];
  for (const [key, proposed] of Object.entries(row.input)) {
    if (hidden(key, row.operation)) continue;
    if (key === "values" && proposed && typeof proposed === "object") {
      fields.push(...(await valueFields(ctx, row, textFields)));
      continue;
    }
    fields.push({
      field: key,
      label: labelOf(key),
      kind: isPageDoc(proposed) ? "page" : textFields.has(key) ? "text" : "value",
      old: null,
      proposed,
      value: now[key] ?? null,
      included: key in now,
      optional: optional(key),
    });
  }
  return fields;
}

/** One Draft as its page reads it, with what changed since its base once it is stale. */
export async function detailOf(
  ctx: OperationContext,
  row: DraftRow,
  optional: (key: string) => boolean,
): Promise<Detail> {
  const standing = await draftCaseStanding(ctx.tx, row);
  const status = statusOf(row, standing);
  let staleChanges: string[] | null = null;
  if (status === "stale" && row.case_id && row.base_version !== null) {
    const loaded = await loadCase(ctx, { caseId: row.case_id });
    staleChanges = await changesSince(ctx, loaded, row.base_version, ctx.actor.id);
  }
  return {
    ...(await summaryOf(ctx, row, standing)),
    changes: row.changes,
    audience: await audienceOf(ctx.tx, row),
    decision: row.decision,
    base_version: row.base_version,
    case_version: standing.version,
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
