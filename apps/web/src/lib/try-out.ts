import type { ProcessDefinition } from "@ofrecord/schemas";

/**
 * The attributes a definition's rules read, by slug, in the order first named (wave 7, AU-1): what
 * applicability tests and rule tables take as input, and the facts deadlines and opening days count
 * from. Try it asks for these alone, as a workflow's test asks only for its trigger's inputs.
 */
export function factsRead(definition: ProcessDefinition): string[] {
  const found = new Set<string>();
  const walk = (value: unknown): void => {
    if (!value || typeof value !== "object") return;
    for (const [key, v] of Object.entries(value)) {
      if (isFactKey(key) && typeof v === "string") found.add(v);
      else walk(v);
    }
  };
  walk(definition.tables);
  for (const r of definition.requirements) walk([r.appliesWhen, r.deadlineFrom, r.opensFrom]);
  return [...found];
}

/** The keys under which a rule names an attribute: a test's or input's, and a counted day's fact. */
const isFactKey = (key: string) => key === "attribute" || key === "fact";

/**
 * What a case started from the intake form holds, by attribute slug (wave 7, authoring B2), as
 * verification counts it: what the form's fields save to, and the attributes with a default.
 */
export function startsWith(
  fields: readonly { attribute?: string | undefined }[],
  attributes: readonly { slug: string; default_value?: unknown }[],
): ReadonlySet<string> {
  return new Set([
    ...fields.flatMap((f) => (f.attribute ? [f.attribute] : [])),
    ...attributes.flatMap((a) => (a.default_value == null ? [] : [a.slug])),
  ]);
}

/** Why a case you start has none of `facts`, by name: the intake form, by name, asks for none of them. */
export function noneAtStart(facts: readonly string[], form: string): string {
  const said =
    facts.length < 3 ? facts.join(" or ") : `${facts.slice(0, -1).join(", ")}, or ${facts.at(-1)}`;
  const asks =
    facts.length === 1
      ? "does not ask for it, and it has no default"
      : facts.length === 2
        ? "asks for neither, and neither has a default"
        : "asks for none of them, and none has a default";
  return `A case you start has no ${said}: ${form} ${asks}.`;
}
