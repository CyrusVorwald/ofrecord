import type { CaseCommandName, CaseDetail } from "@ofrecord/schemas";
import { type QueryClient, queryOptions, useSuspenseQuery } from "@tanstack/react-query";
import type { UseNavigateResult } from "@tanstack/react-router";
import { ApiError, apiFetch, type Input, type Output } from "./api";
import { focusShown } from "./focus";
import { keys } from "./keys";

/**
 * The case page's one read, held in the query cache alone: the delta answers a case's list row, not
 * its evaluation, so an event about the case reads it again, and a store recheck or reset does too.
 */
export const caseOptions = (projectId: string, caseId: string) =>
  queryOptions({
    queryKey: keys.caseDetail(caseId),
    queryFn: ({ signal }) =>
      apiFetch("get-case", { project_id: projectId, case_id: caseId }, { signal }),
    meta: { recheck: true },
  });

/** A case as its read now holds it, a command's answer among what reached it. */
export const useCaseDetail = (projectId: string, caseId: string): CaseDetail =>
  useSuspenseQuery(caseOptions(projectId, caseId)).data;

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
    process_version_number: detail.process_version_number,
    facts,
    values: detail.values,
    no_one_able: detail.no_one_able,
    evaluation,
    assignments,
    evidence,
    decision_evidence_ids: detail.decision_evidence_ids,
    decisions,
    check_advice: detail.check_advice,
    requirement_checks: detail.requirement_checks,
    requirement_check_notes: detail.requirement_check_notes,
    return_asks_setting: detail.return_asks_setting,
    returned_asks: detail.returned_asks,
    delivery_failures: detail.delivery_failures,
    following: detail.following,
    access_codes: detail.access_codes,
  });
}

/** The requirements the reader is asked to submit to, beside whose files a result is theirs to read. */
export const submitting = ({ evaluation }: CaseDetail) =>
  evaluation.requirements
    .filter((r) => r.kind === "submission" && evaluation.waitingOnYou.includes(r.id))
    .map((r) => r.id);

export type Preview = Extract<Output<CaseCommandName>, { dry_run: true }>;

/** What a command would change, before it runs: the server's answer for this exact body. */
export const casePreviewOptions = <N extends CaseCommandName>(
  command: N,
  input: Input<N> & { case_id: string },
) =>
  queryOptions({
    queryKey: keys.casePreview(input.case_id, command, input),
    queryFn: ({ signal }) => apiFetch(command, input, { dryRun: true, signal }) as Promise<Preview>,
    staleTime: 0,
  });

/**
 * Whether a judgement (tier 4) must wait for its confirmation, which is never sent before it is
 * seen: it may go once its dry run's `preview` is in hand, or was refused, as the command would
 * be. A press before asks for the dry run: `ask` when none was asked for, again when it failed.
 */
export function awaitsConfirmation(
  preview: { data?: unknown; error: unknown; isError: boolean; refetch: () => unknown } | undefined,
  ask: () => void = () => {},
): boolean {
  if (preview?.data !== undefined) return false;
  if (preview?.error instanceof ApiError && preview.error.refusal) return false;
  if (!preview) ask();
  else if (preview.isError) void preview.refetch();
  return true;
}

/**
 * `preview`, while the body it was asked for is `body`, the one a press now sends: a tier 4 press
 * sends only on the confirmation of exactly its body.
 */
export const previewFor = <P>(preview: P, asked: unknown, body: unknown) =>
  asked !== null && JSON.stringify(asked) === JSON.stringify(body) ? preview : undefined;

/**
 * The forms that change a requirement, each opened on the requirement in `requirement`; `set-code`
 * opens its access code's field, where a case just started lands (wave 7).
 */
const requirementActs = ["reassign", "waive", "override", "reopen", "remove", "set-code"] as const;
/** The forms that change the case. */
const caseActs = ["add", "close", "migrate", "reopen-case"] as const;
export type Act = (typeof requirementActs)[number] | (typeof caseActs)[number];
const isAct = (value: unknown): value is Act =>
  [...requirementActs, ...caseActs].includes(value as Act);
const isRequirementAct = (act: Act | undefined) =>
  requirementActs.includes(act as (typeof requirementActs)[number]);

/**
 * The case page's search: the tab open, absent for the requirements, the requirement open, the
 * evidence item whose document is open, and the form open that changes the case's route.
 */
export interface CaseSearch {
  tab?: "evidence" | "brief" | "pages" | "context" | "history";
  requirement?: string;
  file?: string;
  act?: Act;
  /** The reader's Draft of a decision on the requirement open, which its panel opens prefilled. */
  draft?: string;
  /** The Teams or Slack card, or Teams tab, whose link opened the case, which its first open records. */
  via?: "teams" | "slack";
  /** Opened from an Inbox row narrower than the split, so the page offers Done and Snooze (IW-8). */
  opened?: "inbox";
}

/** The tabs besides the requirements, which `tab` absent shows. */
export const caseTabs = ["evidence", "brief", "pages", "context", "history"] as const;
export const isCaseTab = (value: unknown): value is NonNullable<CaseSearch["tab"]> =>
  caseTabs.includes(value as (typeof caseTabs)[number]);

/**
 * Reads the case page's search, each field falling back to its absence on a value it cannot read;
 * a requirement's form without its requirement is dropped, and so is the requirement under a
 * case's form.
 */
export function validateCaseSearch(search: Record<string, unknown>): CaseSearch {
  const { tab, requirement, file, act, via, draft, opened } = search;
  const named = typeof requirement === "string" && requirement !== "";
  const caseAct = isAct(act) && !isRequirementAct(act);
  return {
    ...(isCaseTab(tab) ? { tab } : {}),
    ...(named && !caseAct ? { requirement } : {}),
    ...(named && !caseAct && typeof draft === "string" && draft ? { draft } : {}),
    ...(typeof file === "string" && file ? { file } : {}),
    ...(isAct(act) && (named || caseAct) ? { act } : {}),
    ...(via === "teams" || via === "slack" ? { via } : {}),
    ...(opened === "inbox" ? { opened } : {}),
  };
}

/**
 * Opens a form that changes the case's route over the requirements, closing any document and, for
 * the case's own forms, the requirement, so the form is in view at every width; then puts focus in
 * the first field of the element marked `data-act-form`, or on its act when it has none.
 */
export async function openAct(
  navigate: UseNavigateResult<string>,
  act: Act,
  requirementId?: string,
) {
  await navigate({
    to: ".",
    search: ({ tab: _tab, file: _file, requirement, ...prev }: CaseSearch): CaseSearch => {
      const on = isRequirementAct(act) ? (requirementId ?? requirement) : undefined;
      return { ...prev, ...(on ? { requirement: on } : {}), act };
    },
  });
  focusShown(
    document.querySelector<HTMLElement>(
      "[data-act-form] :is(input:not([type=radio]:not(:checked)), select, textarea, button)",
    ),
  );
}

/** Closes the open form in place of its history entry, then puts focus on the element `focusId`. */
export async function closeAct(navigate: UseNavigateResult<string>, focusId?: string) {
  await navigate({ to: ".", search: ({ act: _act, ...prev }: CaseSearch) => prev, replace: true });
  if (focusId) focusShown(document.getElementById(focusId));
}
