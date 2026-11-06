import type { ValueField } from "./intake";
import { sameValue } from "./same-value";

// New record's form (wave 7, OR-9): which fields lead, and which changed since the server answered.
// What was typed is kept on the server as the reader's unsent words (review S4).

/** A form's values by attribute key, as `formValues` shapes them. */
export type RecordValues = Record<string, unknown>;

/**
 * The form's fields in two parts: first those a record must have and the one that names it, then
 * the rest, which wait under More fields, as Attio's create dialog leads with the name.
 */
export function fieldOrder(fields: readonly ValueField[], namingSlug: string | undefined) {
  const first = (f: ValueField) => f.required === true || f.slug === namingSlug;
  const lead = fields.filter(first);
  return {
    // A form whose fields are all optional and none names a record still leads with one.
    lead: lead.length ? lead : fields.slice(0, 1),
    more: lead.length ? fields.filter((f) => !first(f)) : fields.slice(1),
  };
}

/** The keys whose values differ between two sets of values. */
export const changedKeys = (a: RecordValues, b: RecordValues) =>
  [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((key) => !sameValue(a[key], b[key]));
