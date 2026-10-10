import type { AssignmentListItem, CaseDetail } from "@ofrecord/schemas";
import { Button } from "@ofrecord/ui/components/button";
import { Skeleton } from "@ofrecord/ui/components/skeleton";
import { hashKey, type QueryKey, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useEffect, useState, useSyncExternalStore } from "react";
import { HEADING_FACTS } from "@/components/case/case-view";
import { DECISION, focusDecision } from "@/components/case/decision-panel";
import { REQUIREMENT_HEADING, RequirementDetail } from "@/components/case/requirement-detail";
import { LoadError } from "@/components/error-message";
import { Facts } from "@/components/facts";
import { textLink } from "@/components/tab-link";
import { CaseAddress, caseOptions } from "@/lib/case";
import { focusShown } from "@/lib/focus";

/** What the pane is asked to show of the row chosen. */
export interface PaneRow {
  row: AssignmentListItem;
  projectSlug: string;
  /** No longer waiting on the reader, gone from the list by another's hand. */
  gone: boolean;
}

/**
 * Beside My work's list from 1280 px, the row chosen: its case's number, process, and title, the
 * headline, the heading's facts, a link to the case, then its requirement with the decision, as
 * the case page shows it. Read when chosen, each case afresh; while it is read, its outline. A row
 * gone from the list says so, with `onNext` to go on. `focusTurn` puts focus on the decision, or on
 * the requirement's name when there is none, once it shows, then calls `onFocused`.
 */
export function WorkPane({
  chosen,
  missing,
  onNext,
  onDecided,
  onClose,
  focusTurn,
  onFocused,
}: {
  chosen: PaneRow | undefined;
  /** A row the address names that the list does not hold. */
  missing: boolean;
  onNext: (() => void) | undefined;
  onDecided: (result: CaseDetail) => void;
  onClose: () => void;
  focusTurn: boolean;
  onFocused: () => void;
}) {
  const notice = (chosen?.gone || missing) && <GoneNotice onNext={onNext} />;
  if (!chosen) {
    return (
      <div className="flex flex-col gap-4 px-6 py-6">
        {notice || (
          <p className="pt-24 text-center text-sm text-muted-foreground">
            Choose a row to see its decision.
          </p>
        )}
      </div>
    );
  }
  return (
    <PaneCase
      key={chosen.row.case_id}
      chosen={chosen}
      notice={notice}
      onDecided={onDecided}
      onClose={onClose}
      focusTurn={focusTurn}
      onFocused={onFocused}
    />
  );
}

function GoneNotice({ onNext }: { onNext: (() => void) | undefined }) {
  return (
    <div className="flex items-center justify-between gap-3 rounded-md border bg-muted/50 px-3 py-2 text-sm">
      <p>This is no longer waiting on you.</p>
      {onNext && (
        <Button variant="outline" size="sm" touch onClick={onNext}>
          Next
        </Button>
      )}
    </div>
  );
}

/** How long a row stays chosen before its case is read and its decision shown, so keys pressed in a run read none of the rows passed. */
const SETTLE_MS = 150;

type CaseProps = {
  chosen: PaneRow;
  notice: ReactNode;
  onDecided: (result: CaseDetail) => void;
  onClose: () => void;
  focusTurn: boolean;
  onFocused: () => void;
};

/**
 * The row's case: at once, as far as the cache already holds it; once the row has stayed chosen a
 * moment, read and shown whole with its decision. A case left before then is never asked for, nor
 * its decision's confirmation, and a read of it already under way carries on.
 */
function PaneCase(props: CaseProps) {
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    const later = setTimeout(() => setSettled(true), SETTLE_MS);
    return () => clearTimeout(later);
  }, []);
  const { row } = props.chosen;
  const options = caseOptions(row.project_id, row.case_id);
  const state = useCachedState<CaseDetail>(options.queryKey);
  return (
    <>
      {settled && <Read options={options} />}
      {state?.status === "error" && state.data === undefined ? (
        <LoadError what={`Case ${row.case_number}`} error={state.error} className="md:px-6" />
      ) : (
        <PaneBody {...props} detail={state?.data} live={settled} />
      )}
    </>
  );
}

/** Reads `options` while shown, and cancels the read when no longer shown before it answers. */
function Read({ options }: { options: ReturnType<typeof caseOptions> }) {
  useQuery(options);
  return null;
}

/**
 * A query's state as the cache holds it, heard without asking for it: only its own changes, so a
 * query another component adds while rendering, as a decision's dry run, updates nothing here.
 */
function useCachedState<T>(queryKey: QueryKey) {
  const queryClient = useQueryClient();
  const hash = hashKey(queryKey);
  return useSyncExternalStore(
    (onChange) =>
      queryClient.getQueryCache().subscribe((event) => {
        if (event.query.queryHash === hash) onChange();
      }),
    () => queryClient.getQueryState<T>(queryKey),
    () => undefined,
  );
}

/** The case as `detail` has it, its outline while there is none; its decision once `live`. */
function PaneBody({
  chosen,
  notice,
  onDecided,
  onClose,
  focusTurn,
  onFocused,
  detail,
  live,
}: CaseProps & { detail: CaseDetail | undefined; live: boolean }) {
  const { row, projectSlug } = chosen;
  const requirement = detail?.evaluation.requirements.find((r) => r.id === row.requirement_id);
  const shown = live && detail !== undefined;
  useEffect(() => {
    if (!focusTurn || !shown) return;
    onFocused();
    if (document.getElementById(DECISION)) focusDecision();
    else focusShown(document.getElementById(REQUIREMENT_HEADING));
  }, [focusTurn, shown, onFocused]);

  return (
    <section
      aria-label={`Case ${row.case_number}`}
      className="flex max-w-2xl flex-col gap-6 px-6 py-6"
    >
      {notice}
      <div className="flex flex-col gap-1">
        <div className="flex items-baseline justify-between gap-3 text-sm text-muted-foreground">
          <p className="flex min-w-0 gap-2">
            <span className="tabular-nums">Case {row.case_number}</span>
            {detail && (
              <>
                <span aria-hidden>·</span>
                <span className="truncate">{detail.process_name}</span>
              </>
            )}
          </p>
          <Link
            to="/projects/$projectSlug/cases/$caseId"
            params={{ projectSlug, caseId: row.case_id }}
            search={{ requirement: row.requirement_id }}
            className={`${textLink} shrink-0 text-foreground`}
          >
            Open case
          </Link>
        </div>
        <p className="text-xl font-semibold tracking-tight text-balance wrap-anywhere">
          {detail?.title ?? row.case_title}
        </p>
      </div>
      {detail ? (
        <>
          {detail.evaluation.headline && (
            <p className="text-base text-pretty">{detail.evaluation.headline}</p>
          )}
          <Facts
            facts={detail.facts
              .slice(0, HEADING_FACTS)
              .map((fact): [string, string] => [fact.label, fact.text])}
          />
          {live && requirement && (
            <div className="border-t pt-6">
              <CaseAddress.Provider
                value={{ projectSlug, caseId: row.case_id, requirement: requirement.id }}
              >
                <RequirementDetail
                  key={requirement.id}
                  detail={detail}
                  requirement={requirement}
                  menu={false}
                  onDecided={onDecided}
                  onClose={onClose}
                />
              </CaseAddress.Provider>
            </div>
          )}
        </>
      ) : (
        <PaneSkeleton />
      )}
    </section>
  );
}

function PaneSkeleton() {
  return (
    <div aria-busy="true" className="flex flex-col gap-4">
      <Skeleton className="h-5 w-3/4" />
      <div className="grid grid-cols-2 gap-x-6 gap-y-3">
        <Skeleton className="h-9" />
        <Skeleton className="h-9" />
      </div>
      <Skeleton className="mt-4 h-6 w-1/3" />
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-9 w-full" />
    </div>
  );
}
