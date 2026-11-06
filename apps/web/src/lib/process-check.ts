import type { Finding, ProcessDefinition } from "@ofrecord/schemas";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useRested } from "@/hooks/use-rested";
import { ApiError, apiFetch, type Output } from "./api";
import { checksAt, type Place } from "./check-draft";
import { keys } from "./keys";
import type { PartKind } from "./process-draft";

/** How long after the last change the draft is checked, as a Check runs (docs/client-architecture.md). */
export const CHECK_MS = 400;

/**
 * One problem of a 400: its message; the part or Check of the draft it is about; and the field
 * that part's card draws it at, or the process's own field, absent where nothing draws it.
 */
export interface Problem {
  message: string;
  target?: Target;
  field?: string;
}

/** The fields each part's card draws a problem at, by the key a 400's path names. */
const drawn: Record<PartKind, RegExp> = {
  requirements:
    /^(name|kind|assignment|satisfiedBy|dependsOn|appliesWhen|distinctFrom|requires(\.forms)?|cites|deadlineHours|deadlineFrom|opensFrom|escalation|plannableBy|description)$/,
  stages: /^(name|entersWhen|completesAt)$/,
  milestones: /^(name|requires|final)$/,
};
/** The fields a Check's card draws a problem at, by the path under the Check. */
const checkFields =
  /^(name|question|reads|setting|threshold|advice|sample|answer(\.(expect|choices(\.\d+\.label)?|min|max|expectAtLeast|of|compare\.(op|with|within)))?)$/;

/** The ids of each list of the draft a 400's path can name an entry of. */
const entries = (def: ProcessDefinition): Record<PartKind | Place["section"], string[]> => ({
  requirements: def.requirements.map((r) => r.id),
  stages: (def.stages ?? []).map((s) => s.id),
  milestones: def.milestones.map((m) => m.id),
  forms: (def.forms ?? []).map((f) => f.form),
  documentTypes: (def.documentTypes ?? []).map((t) => t.type),
});

/** The field a part's problem shows at; the forms a requirement asks for have their own. */
const partField = (field: unknown, at: unknown) =>
  field === "requires" && at === "forms" ? "requires.forms" : String(field);

/** Where one issue of a 400 about `def` shows: a Check's field, a part's, the process's, or none. */
function problemOf(def: ProcessDefinition, path: (string | number)[], message: string): Problem {
  const [root, section, index, field, at, ...rest] = path;
  if (root !== "definition") return { message };
  if ((section === "intake" || section === "description") && index === undefined)
    return { message, field: section };
  const id = entries(def)[section as Place["section"]]?.[index as number];
  if (id === undefined) return { message };
  const place = { section, id } as Place;
  const check = field === "checks" && typeof at === "number" && checksAt(def, place)[at]?.id;
  if (!check && (section === "forms" || section === "documentTypes")) return { message };
  const target = (check ? { ...place, check } : place) as Target;
  const key = check
    ? rest.join(".").replace(/^(answer\.compare\.with)\..*/, "$1")
    : partField(field, at);
  const draws = check ? checkFields : drawn[section as PartKind];
  return { message, target, ...(draws.test(key) && { field: key }) };
}

/** Each issue of a 400 from checking or saving `def`, where it shows; null for any other answer. */
export function problemsOf(error: unknown, def: ProcessDefinition): Problem[] | null {
  if (!(error instanceof ApiError) || error.status !== 400) return null;
  return (error.issues ?? []).map(({ path, message }) => problemOf(def, path, message));
}

/** A card of the editor: a part, or a Check where it is held. */
type Card = { section: string; id: string; check?: string };

/** Whether a problem is about `card` itself, or with none, about the process. */
export const isAt = (target: Target | undefined, card?: Card) =>
  card
    ? target?.section === card.section && target.id === card.id && target.check === card.check
    : !target;

/** The problems at the fields `card` draws, by field, the first of each. */
export function marked(problems: Problem[], card?: Card) {
  const out: Record<string, string> = {};
  for (const p of problems) if (p.field && isAt(p.target, card)) out[p.field] ??= p.message;
  return out;
}

/** A part of the draft a finding opens: a requirement or milestone, or a Check where it is held. */
export type Target =
  | { section: PartKind; id: string; check?: undefined }
  | (Place & { check: string });

/**
 * The part of the draft a finding is about: its first Check in the draft, where it is held, else
 * its first requirement in the draft, else milestone.
 */
export function findingTarget(finding: Finding, def: ProcessDefinition): Target | null {
  for (const check of finding.checkIds ?? []) {
    const place = (["requirements", "forms", "documentTypes"] as const)
      .flatMap((section) => entries(def)[section].map((id) => ({ section, id })))
      .find((p) => checksAt(def, p).some((c) => c.id === check));
    if (place) return { ...place, check };
  }
  const requirement = finding.requirementIds?.find((id) =>
    def.requirements.some((r) => r.id === id),
  );
  if (requirement) return { section: "requirements", id: requirement };
  const milestone = finding.milestoneIds?.find((id) => def.milestones.some((m) => m.id === id));
  return milestone ? { section: "milestones", id: milestone } : null;
}

/** The latest answer of `check-process`, and the draft it is about. */
interface Latest {
  answer?: Output<"check-process"> | undefined;
  answered?: ProcessDefinition | undefined;
}

/**
 * The draft checked by `check-process` a moment after its last change: the latest answer, its
 * report, sentences, and changes from `base`, and the draft it is about; whether that answer is for the draft as
 * it stands; and a 400's problems.
 * Offline the read pauses, and the latest answer stays; a reader who may not edit sends none.
 */
export function useProcessCheck(
  process: { project_id: string; id: string; object_id: string },
  definition: ProcessDefinition,
  base: string | null,
  enabled = true,
) {
  const debounced = useRested(definition, CHECK_MS);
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
        // A check: what the browser refuses, the server would answer the same (owner, 24 October).
        { signal, checkOnly: true },
      ),
    placeholderData: keepPreviousData,
    enabled,
  });
  // The latest answer, and the draft it is about, so a part unchanged since keeps its sentence:
  // kept from render to render, set while rendering when a new answer comes (React's pattern
  // for storing what a previous render saw).
  const [latest, setLatest] = useState<Latest>({});
  if (query.data && query.data !== latest.answer) {
    setLatest({
      answer: query.data,
      answered: query.isPlaceholderData ? latest.answered : debounced,
    });
  }
  const settled = debounced === definition && !query.isPlaceholderData && !query.isPending;
  return {
    answer: latest.answer,
    answered: latest.answered,
    current: settled && query.isSuccess,
    checking: !settled || query.isFetching,
    problems: settled ? problemsOf(query.error, debounced) : null,
  };
}
