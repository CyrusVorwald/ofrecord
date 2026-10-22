import type { ValueField } from "./intake";

// What New record keeps between openings (wave 7, OR-9): closing the form keeps what was typed for
// the next New record of the same object, as Linear keeps a new issue's draft, and Discard alone
// empties it. For the life of the tab, as the list's cursor is: nothing is stored.

/** A form's values by attribute key, as `formValues` shapes them. */
export type RecordValues = Record<string, unknown>;

const drafts = new Map<string, RecordValues>();
const creatingMore = new Set<string>();

/** The draft kept for the object's next New record; empty when none. */
export const draftOf = (objectId: string): RecordValues => drafts.get(objectId) ?? {};

/** Keeps `values` for the object's next New record, or forgets the draft when they are empty. */
export function keepDraft(objectId: string, values: RecordValues) {
  if (Object.keys(values).length) drafts.set(objectId, values);
  else drafts.delete(objectId);
}

/** Whether Create more is on for the object, which stays as the reader left it. */
export const createsMore = (objectId: string) => creatingMore.has(objectId);
export function setCreatesMore(objectId: string, on: boolean) {
  if (on) creatingMore.add(objectId);
  else creatingMore.delete(objectId);
}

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
  [...new Set([...Object.keys(a), ...Object.keys(b)])].filter(
    (key) => JSON.stringify(a[key]) !== JSON.stringify(b[key]),
  );
