import type { CaseCommandName, CaseDetail } from "@ofrecord/schemas";
import { type QueryClient, queryOptions } from "@tanstack/react-query";
import { apiFetch, type Input, type Output } from "./api";
import { keys } from "./keys";

export const caseOptions = (projectId: string, caseId: string) =>
  queryOptions({
    queryKey: keys.caseDetail(caseId),
    queryFn: ({ signal }) =>
      apiFetch("get-case", { project_id: projectId, case_id: caseId }, { signal }),
  });

/**
 * Puts a case the server answered in its cache entry, whole, as `get-case` reads it: a read in
 * flight is cancelled first so it cannot land after, and an answer older than the cached case is
 * dropped.
 */
export async function writeCaseDetail(queryClient: QueryClient, detail: CaseDetail) {
  const queryKey = keys.caseDetail(detail.case.id);
  await queryClient.cancelQueries({ queryKey, exact: true });
  const cached = queryClient.getQueryData<CaseDetail>(queryKey);
  if (cached && cached.case.version > detail.case.version) return;
  const { title, process_name, facts, evaluation, assignments, evidence, decisions } = detail;
  queryClient.setQueryData<CaseDetail>(queryKey, {
    case: detail.case,
    title,
    process_name,
    facts,
    evaluation,
    assignments,
    evidence,
    decision_evidence_ids: detail.decision_evidence_ids,
    decisions,
  });
}

export type Preview = Extract<Output<CaseCommandName>, { dry_run: true }>;

/** What a command would change, before it runs: the server's answer for this exact body. */
export const casePreviewOptions = <N extends CaseCommandName>(
  command: N,
  input: Input<N> & { case_id: string },
) =>
  queryOptions({
    queryKey: keys.casePreview(input.case_id, command, input as Record<string, unknown>),
    queryFn: ({ signal }) => apiFetch(command, input, { dryRun: true, signal }) as Promise<Preview>,
    staleTime: 0,
  });

/**
 * The case page's search: the tab open, absent for the requirements, the requirement open, and the
 * evidence item whose document is open.
 */
export interface CaseSearch {
  tab?: "evidence" | "history";
  requirement?: string;
  file?: string;
}

/** Reads the case page's search, each field falling back to its absence on a value it cannot read. */
export function validateCaseSearch(search: Record<string, unknown>): CaseSearch {
  const { tab, requirement, file } = search;
  return {
    ...(tab === "evidence" || tab === "history" ? { tab } : {}),
    ...(typeof requirement === "string" && requirement ? { requirement } : {}),
    ...(typeof file === "string" && file ? { file } : {}),
  };
}
