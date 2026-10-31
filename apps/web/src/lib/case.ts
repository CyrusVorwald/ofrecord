import type { CaseCommandName, CaseDetail } from "@ofrecord/schemas";
import { stepPageBack } from "@ofrecord/ui/lib/layer-history";
import { type QueryClient, queryOptions, useSuspenseQuery } from "@tanstack/react-query";
import { notFound, type UseNavigateResult } from "@tanstack/react-router";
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

/**
 * The reader's own open Assignment on each submission waiting on them, read with the case (its
 * `checked_for` line opens the step), so the line is there as the step shows and never arrives
 * above the step's asks after it (final review, the late line's 48 px).
 */
export const myAssignmentOptions = (detail: CaseDetail, requirementId: string, reader: string) => {
  const mine = submitting(detail).includes(requirementId)
    ? detail.assignments.find(
        (a) => a.requirement_id === requirementId && (a.assignee_actor_id ?? reader) === reader,
      )
    : undefined;
  return queryOptions({
    queryKey: keys.assignment(detail.case.id, mine?.id ?? ""),
    queryFn: ({ signal }) =>
      apiFetch("get-assignment", { assignment_id: mine?.id ?? "" }, { signal }),
    enabled: mine !== undefined,
  });
};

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
 * a requirement's form without its requirement is dropped. A case's form keeps the tab, the
 * document, and the requirement it opened over, since it is a layer over them.
 */
export function validateCaseSearch(search: Record<string, unknown>): CaseSearch {
  const { tab, requirement, file, act, via, draft, opened } = search;
  const named = typeof requirement === "string" && requirement !== "";
  const caseAct = isAct(act) && !isRequirementAct(act);
  return {
    ...(isCaseTab(tab) ? { tab } : {}),
    ...(named ? { requirement } : {}),
    ...(named && typeof draft === "string" && draft ? { draft } : {}),
    ...(typeof file === "string" && file ? { file } : {}),
    ...(isAct(act) && (named || caseAct) ? { act } : {}),
    ...(via === "teams" || via === "slack" ? { via } : {}),
    ...(opened === "inbox" ? { opened } : {}),
  };
}

declare module "@tanstack/react-router" {
  interface HistoryState {
    /** The entry `openAct` pushed for a route command's form, which closing it takes back. */
    routeForm?: boolean;
  }
}

/**
 * Opens a form that changes the case's route as a layer over the page as the person left it
 * (interaction standard ST-6): a case's form keeps the tab, the document, and the requirement; a
 * requirement's opens that requirement, where its menu is, on the Requirements. It pushes an entry
 * of its own, so Back closes it; its layer puts focus in its first field, or on its act when it
 * has none (docs/client-architecture.md, Changing a case's route).
 */
export async function openAct(
  navigate: UseNavigateResult<string>,
  act: Act,
  requirementId?: string,
) {
  await navigate({
    to: ".",
    search: (prev: CaseSearch): CaseSearch => {
      if (!isRequirementAct(act)) return { ...prev, act };
      const { tab: _tab, file: _file, requirement, ...rest } = prev;
      const on = requirementId ?? requirement;
      return { ...rest, ...(on ? { requirement: on } : {}), act };
    },
    state: { routeForm: true },
  });
}

/**
 * Closes the open form, however it closes, Escape, Back, Cancel, or its command applied: by taking
 * back the entry `openAct` pushed, once the browser has stepped back, so no Back is left that does
 * nothing (reviews S3, R2-S1); the mark survives a reload of that entry, whose step back is still
 * the page it opened over. A form a link opened has no such entry, and leaves the address in place
 * of its own instead. Then puts focus on the element `focusId`.
 */
export async function closeAct(navigate: UseNavigateResult<string>, focusId?: string) {
  if (window.history.state?.routeForm) await stepPageBack();
  else
    await navigate({
      to: ".",
      search: ({ act: _act, ...prev }: CaseSearch) => prev,
      replace: true,
    });
  if (focusId) focusShown(document.getElementById(focusId));
}

/** The id of requirement `id`'s row in the case's list, where closing it returns focus. */
export const requirementRowId = (id: string) => `requirement-${id}`;

/** The case's address with no requirement open, nor a form on one. */
export const closedSearch = ({ requirement: _requirement, act: _act, ...prev }: CaseSearch) => prev;

/** Closes requirement `id`, by its close control, Escape, or the case's crumb, onto its row. */
export function closeRequirement(navigate: UseNavigateResult<string>, id: string) {
  return (event?: { preventDefault: () => void }) => {
    event?.preventDefault();
    void navigate({ to: ".", search: closedSearch }).then(() =>
      focusShown(document.getElementById(requirementRowId(id))),
    );
  };
}

/**
 * A case route's reads, the case's own and a page's or a meeting's under it: one the reader cannot
 * read, or that is not there, answers not found.
 */
export async function loadOrNotFound(reads: Promise<unknown>[]): Promise<void> {
  try {
    await Promise.all(reads);
  } catch (error) {
    if (error instanceof ApiError && (error.status === 404 || error.status === 400)) {
      throw notFound();
    }
    throw error;
  }
}
