import type { FormField, FormSchema } from "@ofrecord/schemas";
import { canonical, joinNames } from "./text.ts";

/** Each field type as a change names it, in the words the editor's type picker uses. */
const fieldTypeWords: Record<FormField["type"], string> = {
  text: "text",
  number: "a number",
  currency: "an amount of money",
  date: "a date",
  timestamp: "a date and time",
  checkbox: "yes or no",
  select: "a choice",
  multi_select: "several choices",
  email: "an email address",
  phone: "a phone number",
  record_reference: "a record",
};

const optionLabels = (f: FormField) => (f.options ?? []).map((o) => o.label);

/** "a choice of Equipment, Services, and Software", or the type's words for a field with no options. */
const kindOf = (f: FormField) => {
  if (f.multiline) return "a paragraph of text";
  const options = optionLabels(f);
  if (!options.length) return fieldTypeWords[f.type];
  return `${f.type === "multi_select" ? "several of" : "a choice of"} ${joinNames(options, "or")}`;
};

/** An attribute's name by its slug, else the slug itself. */
const attributeName = (names: Record<string, string>, slug: string) => names[slug] ?? slug;

/** Options gained, lost, renamed, or moved, matched by id, as records keep an option by its id. */
function optionChanges(p: FormField, q: FormField): string[] {
  const was = new Map((p.options ?? []).map((o) => [o.id, o.label]));
  const now = new Map((q.options ?? []).map((o) => [o.id, o.label]));
  const added = [...now].filter(([id]) => !was.has(id)).map(([, label]) => label);
  const gone = [...was].filter(([id]) => !now.has(id)).map(([, label]) => label);
  const renamed = [...now].flatMap(([id, label]) => {
    const before = was.get(id);
    return before !== undefined && before !== label
      ? [`${q.label}'s option ${before} renamed to ${label}.`]
      : [];
  });
  const kept = (map: Map<string, string>, other: Map<string, string>) =>
    [...map.keys()].filter((id) => other.has(id)).join();
  return [
    ...(added.length ? [`${q.label} now offers ${joinNames(added)}.`] : []),
    ...(gone.length ? [`${q.label} no longer offers ${joinNames(gone)}.`] : []),
    ...renamed,
    ...(kept(was, now) !== kept(now, was) ? [`${q.label}'s options are in a new order.`] : []),
  ];
}

/** What a field asks for, or its options, changed: a new type, or its options. */
const askChanges = (p: FormField, q: FormField): string[] =>
  p.type !== q.type ? [`${q.label} now asks for ${kindOf(q)}.`] : optionChanges(p, q);

/** Whether a field is required, where it saves, its currency, and its help text, changed. */
function settingChanges(p: FormField, q: FormField, attributes: Record<string, string>): string[] {
  const name = q.label;
  const saves = q.attribute
    ? `${name} now saves to ${attributeName(attributes, q.attribute)}.`
    : `${name} no longer saves to a record.`;
  const help = `${name} has ${q.description ? "new help text" : "no help text now"}.`;
  return [
    ...(!!p.required !== !!q.required
      ? [`${name} is ${q.required ? "now required" : "no longer required"}.`]
      : []),
    ...(p.attribute !== q.attribute ? [saves] : []),
    ...(p.currency !== q.currency && q.currency ? [`${name} is now in ${q.currency}.`] : []),
    ...(!!p.multiline !== !!q.multiline
      ? [`${name} is now asked ${q.multiline ? "as a paragraph" : "on one line"}.`]
      : []),
    ...((p.description ?? "") !== (q.description ?? "") ? [help] : []),
  ];
}

/** What one field changes from its earlier self, a sentence each, named by its label now. */
function fieldChanges(p: FormField, q: FormField, attributes: Record<string, string>) {
  const said = [
    ...(p.label !== q.label ? [`${p.label} renamed to ${q.label}.`] : []),
    ...askChanges(p, q),
    ...settingChanges(p, q, attributes),
  ];
  // A change no sentence names is still said, so a version never reads as unchanged when it is not.
  return said.length ? said : [`${q.label} changed.`];
}

/**
 * What a form version changes from the one it replaces (wave 7, AU-10), a sentence each: each
 * field added with what it asks for, changed, or removed, matched by its slug, so a relabelled
 * field reads as a rename; then whether the order changed. Against no version every field is added.
 * `attributes` names the attributes fields save to, by slug.
 */
export function formChanges(
  before: FormSchema | null,
  after: FormSchema,
  attributes: Record<string, string> = {},
): string[] {
  const prior = new Map((before?.fields ?? []).map((f) => [f.slug, f]));
  const out: string[] = [];
  for (const q of after.fields) {
    const p = prior.get(q.slug);
    if (!p) out.push(`${q.label} added, ${kindOf(q)}${q.required ? ", required" : ""}.`);
    else if (canonical([p]) !== canonical([q])) out.push(...fieldChanges(p, q, attributes));
  }
  const kept = new Set(after.fields.map((f) => f.slug));
  for (const p of before?.fields ?? []) if (!kept.has(p.slug)) out.push(`${p.label} removed.`);
  const order = (fields: FormField[]) =>
    fields.map((f) => f.slug).filter((slug) => prior.has(slug) && kept.has(slug));
  if (before && order(before.fields).join() !== order(after.fields).join())
    out.push("The fields are in a new order.");
  return out;
}
