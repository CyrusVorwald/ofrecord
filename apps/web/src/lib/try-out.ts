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
