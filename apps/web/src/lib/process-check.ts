import type { Finding, ProcessDefinition } from "@ofrecord/schemas";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { ApiError, apiFetch, type Output } from "./api";
import { keys } from "./keys";

/** How long after the last change the draft is checked, as a Check runs (docs/client-architecture.md). */
const CHECK_MS = 400;

type Sections = "requirements" | "stages" | "milestones";
/** A 400's problems: each part's by its index and field, the process's by field, and the rest. */
export type Problems = Record<Sections, Record<number, Record<string, string>>> & {
  process: Record<string, string>;
  other: string[];
};

export const noProblems = (): Problems => ({
  requirements: {},
  stages: {},
  milestones: {},
  process: {},
  other: [],
});

/** Where a 400 from checking or saving a definition puts each issue; null for any other answer. */
export function problemsOf(error: unknown): Problems | null {
  if (!(error instanceof ApiError) || error.status !== 400) return null;
  const out = noProblems();
  for (const { path, message } of error.issues ?? []) {
    const [root, section, index, field] = path;
    if (root !== "definition") out.other.push(message);
    else if (
      (section === "requirements" || section === "stages" || section === "milestones") &&
      typeof index === "number" &&
      typeof field === "string"
    )
      out[section][index] = { [field]: message, ...out[section][index] };
    else if ((section === "intake" || section === "description") && index === undefined)
      out.process[section] ??= message;
    else out.other.push(message);
  }
  return out;
}

/** The part of the draft a finding is about: its first requirement in the draft, else milestone. */
export function findingTarget(
  finding: Finding,
  def: ProcessDefinition,
): { section: "requirements" | "milestones"; id: string } | null {
  const requirement = finding.requirementIds?.find((id) =>
    def.requirements.some((r) => r.id === id),
  );
  if (requirement) return { section: "requirements", id: requirement };
  const milestone = finding.milestoneIds?.find((id) => def.milestones.some((m) => m.id === id));
  return milestone ? { section: "milestones", id: milestone } : null;
}

/**
 * The draft checked by `check-process` a moment after its last change: the latest answer, its
 * report, sentences, and changes from `base`; whether that answer is for the draft as it stands; and a 400's problems.
 * Offline the read pauses, and the latest answer stays; a reader who may not edit sends none.
 */
export function useProcessCheck(
  process: { project_id: string; id: string; object_id: string },
  definition: ProcessDefinition,
  base: string | null,
  enabled = true,
) {
  const [debounced, setDebounced] = useState(definition);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(definition), CHECK_MS);
    return () => clearTimeout(timer);
  }, [definition]);
  const query = useQuery({
    queryKey: keys.processCheck(process.project_id, process.id, debounced, base),
    queryFn: ({ signal }) =>
      apiFetch(
        "check-process",
        {
          project_id: process.project_id,
          object_id: process.object_id,
          process_id: process.id,
          definition: debounced,
          base_version_id: base,
        },
        { signal },
      ),
    placeholderData: keepPreviousData,
    enabled,
  });
  const latest = useRef<Output<"check-process"> | undefined>(undefined);
  if (query.data) latest.current = query.data;
  const settled = debounced === definition && !query.isPlaceholderData && !query.isPending;
  return {
    answer: latest.current,
    current: settled && query.isSuccess,
    checking: !settled || query.isFetching,
    problems: settled ? problemsOf(query.error) : null,
  };
}
