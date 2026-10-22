import type { DefinitionSentences, ProcessDefinition } from "@ofrecord/schemas";

/**
 * The requirements of a process's version that cite the policy with `slug`, in the definition's
 * order, each by its id and name, in the engine's sentence as the version saved it, else its name.
 */
export const citingRequirements = (
  version: { definition: ProcessDefinition; sentences: DefinitionSentences } | null,
  slug: string,
): { id: string; name: string; sentence: string }[] =>
  (version?.definition.requirements ?? [])
    .filter((r) => r.cites?.includes(slug))
    .map((r) => ({
      id: r.id,
      name: r.name,
      sentence: version?.sentences.requirements[r.id] ?? r.name,
    }));
