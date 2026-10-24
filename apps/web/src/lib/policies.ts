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

/**
 * The policies a step may cite, the project's own first under their heading, then the
 * organization's, as most of an organization's are regulations that apply everywhere (A28); an
 * organization's whose slug the project's own takes is left out, as citation resolves it.
 */
export const citeOptions = (
  policies: { slug: string; name: string; project_id: string | null }[],
): { value: string; label: string; group: string }[] => {
  const own = policies.filter((p) => p.project_id !== null);
  const shadowed = new Set(own.map((p) => p.slug));
  return [
    ...own.map((p) => ({ value: p.slug, label: p.name, group: "This project's policies" })),
    ...policies
      .filter((p) => p.project_id === null && !shadowed.has(p.slug))
      .map((p) => ({ value: p.slug, label: p.name, group: "Organization policies" })),
  ];
};
