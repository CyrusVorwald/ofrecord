import type { AssignmentListItem, CaseDetail, RequirementEvaluation } from "@ofrecord/schemas";
import { Button } from "@ofrecord/ui/components/button";
import { Skeleton } from "@ofrecord/ui/components/skeleton";
import { cn } from "@ofrecord/ui/lib/utils";
import { hashKey, type QueryKey, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { ListChecksIcon } from "lucide-react";
import {
  lazy,
  type ReactNode,
  type RefObject,
  Suspense,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { HEADING_FACTS } from "@/components/case/case-view";
import { OwnershipLine } from "@/components/case/claim-button";
import { DecisionContext } from "@/components/case/decision-context";
import { DECISION, focusDecision } from "@/components/case/decision-panel";
import { REQUIREMENT_HEADING, RequirementDetail } from "@/components/case/requirement-detail";
import { CaseNumber, caseLabel } from "@/components/case-number";
import { EmptyPane } from "@/components/empty-pane";
import { LoadError } from "@/components/error-message";
import { Facts } from "@/components/facts";
import { PaneHeader } from "@/components/pane-header";
import { textLink } from "@/components/tab-link";
import { caseOptions } from "@/lib/case";
import { canOpen } from "@/lib/files";
import { focusShown } from "@/lib/focus";
import { useRecordOpen } from "@/lib/opens";
import type { ProjectKey } from "@/lib/project-key";

// Loaded when a document first opens in the pane, as on the case page.
const DocumentViewer = lazy(() =>
  import("@/components/case/document-viewer").then((m) => ({ default: m.DocumentViewer })),
);

/** What the pane is asked to show of the row chosen. */
export interface PaneRow {
  row: AssignmentListItem;
  projectSlug: string;
  /** Its Project's key, when the reader sees several. */
  project: ProjectKey | undefined;
  /** No longer waiting on the reader, gone from the list by another's hand. */
  gone: boolean;
}

/**
 * Beside My work's list from 1280 px, the row chosen, as Linear's pane shows an issue: a header bar
 * held at the top, the case's number and process on the left and on the right whose it is with
 * Take or Release (2) and the way to the case; then its title, the heading's facts, and its
 * requirement with the decision, as the case page shows it, whom the case waits on and its latest
 * comments above the decision. Once shown, the pane scrolls the decision into view, what the row
 * was chosen for. A document of its evidence opens in the pane in the summary's place, with the
 * decision held under it. Read when chosen, each case afresh; while it is read, its outline. A row
 * gone from the list says so, with `onNext` to go on. `focusTurn` puts focus on the decision, or on
 * the requirement's name when there is none, once it shows, then calls `onFocused`. With nothing
 * chosen, it says in its centre how many wait, `waiting`.
 */
export function WorkPane({
  chosen,
  missing,
  onNext,
  onDecided,
  onClose,
  focusTurn,
  onFocused,
  waiting,
}: {
  chosen: PaneRow | undefined;
  /** A row the address names that the list does not hold. */
  missing: boolean;
  onNext: (() => void) | undefined;
  onDecided: (result: CaseDetail) => void;
  onClose: () => void;
  focusTurn: boolean;
  onFocused: () => void;
  waiting: number;
}) {
  const notice = (chosen?.gone || missing) && <GoneNotice onNext={onNext} />;
  if (!chosen) {
    return notice ? (
      <div className="flex flex-col gap-4 px-6 py-6">{notice}</div>
    ) : (
      <EmptyPane
        icon={ListChecksIcon}
        title={waiting > 0 ? `${waiting} waiting on you` : "Nothing is waiting on you"}
      />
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
  const { row } = props.chosen;
  const { settled, options, retry, state } = useSettledCase(row.project_id, row.case_id);
  return (
    <>
      {settled && <Read options={options} />}
      {state?.status === "error" && state.data === undefined ? (
        <LoadError
          what={`Case ${row.case_number}`}
          error={state.error}
          retry={retry}
          className="md:px-6"
        />
      ) : (
        <PaneBody {...props} detail={state?.data} live={settled} />
      )}
    </>
  );
}

/**
 * A pane's case: as the cache holds it, heard without asking; `settled` once it has stayed shown
 * `SETTLE_MS`, when the pane reads it (`Read`) and shows its decision.
 */
export function useSettledCase(projectId: string, caseId: string) {
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    const later = setTimeout(() => setSettled(true), SETTLE_MS);
    return () => clearTimeout(later);
  }, []);
  const options = caseOptions(projectId, caseId);
  const queryClient = useQueryClient();
  // Read again by Try again; a failure shows from the cache as the first one did.
  const retry = () => queryClient.fetchQuery(options).catch(() => {});
  return { settled, options, retry, state: useCachedState<CaseDetail>(options.queryKey) };
}

/**
 * Once the case is `shown` and `focusTurn` asks, puts focus on the decision, or on the
 * requirement's name when there is none, then calls `onFocused`.
 */
export function useFocusTurn(focusTurn: boolean, shown: boolean, onFocused: () => void) {
  useEffect(() => {
    if (!focusTurn || !shown) return;
    onFocused();
    if (document.getElementById(DECISION)) focusDecision();
    else focusShown(document.getElementById(REQUIREMENT_HEADING));
  }, [focusTurn, shown, onFocused]);
}

/** A pane's case title, then its heading's facts, or their outline while it is read. */
export function PaneHeading({ title, detail }: { title: string; detail: CaseDetail | undefined }) {
  return (
    <>
      <p className="text-xl font-semibold tracking-tight text-balance wrap-anywhere">{title}</p>
      {detail ? (
        <Facts
          facts={detail.facts
            .slice(0, HEADING_FACTS)
            .map((fact): [string, string] => [fact.label, fact.text])}
        />
      ) : (
        <PaneSkeleton />
      )}
    </>
  );
}

/** Reads `options` while shown, and cancels the read when no longer shown before it answers. */
export function Read({ options }: { options: ReturnType<typeof caseOptions> }) {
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

/**
 * The case as `detail` has it, its outline while there is none; its decision once `live`. A
 * document open (`file` in the address) takes the summary's place, the requirement kept under it
 * with its name and decision alone, so what was typed stays; Escape there closes the document.
 */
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
  const navigate = useNavigate();
  const requirement = detail?.evaluation.requirements.find((r) => r.id === row.requirement_id);
  const shown = live && detail !== undefined;
  const fileId = useSearch({ strict: false, select: (search) => search.file });
  const found = detail?.evidence.find((item) => item.id === fileId);
  const file = found && canOpen(found) ? found : undefined;
  const closeFile = () => void navigate({ to: ".", search: ({ file: _file, ...prev }) => prev });
  useRecordOpen(row.project_id, row.case_id, file?.id, undefined, shown);
  useFocusTurn(focusTurn, shown, onFocused);
  const section = useRef<HTMLElement>(null);
  useDecisionInView(shown, section);

  return (
    <section
      ref={section}
      aria-label={caseLabel(row.case_number, chosen.project)}
      className={cn("flex flex-col", file && "min-h-0 flex-1")}
    >
      <WorkPaneHeader
        chosen={chosen}
        detail={detail}
        requirement={live ? requirement : undefined}
      />
      <div className={cn("flex flex-col", file ? "min-h-0 flex-1" : "max-w-2xl gap-6 px-6 py-6")}>
        {file && detail && (
          <Suspense fallback={null}>
            <DocumentViewer detail={detail} item={file} />
          </Suspense>
        )}
        <div className={cn("flex flex-col gap-6", file && "hidden")}>
          {notice}
          <PaneHeading title={detail?.title ?? row.case_title} detail={detail} />
        </div>
        {detail && live && requirement && (
          <div
            className={
              file ? "max-h-1/2 shrink-0 overflow-y-auto border-t px-6 py-4" : "border-t pt-6"
            }
          >
            <RequirementDetail
              key={requirement.id}
              detail={detail}
              requirement={requirement}
              menu={false}
              ownership={false}
              decisionOnly={!!file}
              context={
                <DecisionContext
                  detail={detail}
                  requirementId={requirement.id}
                  history={(label) => (
                    <Link
                      to="/projects/$projectSlug/cases/$caseId"
                      params={{ projectSlug, caseId: row.case_id }}
                      search={{ tab: "history" }}
                      className={textLink}
                    >
                      {label}
                    </Link>
                  )}
                />
              }
              onDecided={onDecided}
              onClose={file ? closeFile : onClose}
            />
          </div>
        )}
      </div>
    </section>
  );
}

/** How long the pane keeps its decision in view as the case's later parts arrive above it. */
const SETTLING_MS = 2000;
const READER_MOVES = ["wheel", "touchstart", "keydown", "pointerdown"] as const;

/**
 * Once the case is `shown`, scrolls its decision into view, as Linear's pane lands on what the row
 * is about; and again as the case's later parts, its comments, arrive above it, for a moment or
 * until the reader scrolls, types, or presses there themselves.
 */
export function useDecisionInView(shown: boolean, section: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const decision = document.getElementById(DECISION);
    const body = section.current;
    if (!shown || !decision || !body) return;
    const bring = () => decision.scrollIntoView?.({ block: "nearest" });
    bring();
    const observer = new ResizeObserver(bring);
    observer.observe(body);
    const stop = () => observer.disconnect();
    const timer = setTimeout(stop, SETTLING_MS);
    for (const type of READER_MOVES) body.addEventListener(type, stop, { passive: true });
    return () => {
      stop();
      clearTimeout(timer);
      for (const type of READER_MOVES) body.removeEventListener(type, stop);
    };
  }, [shown, section]);
}

/**
 * The pane's header bar (`PaneHeader`): the case's number and process; on the right, once the
 * requirement shows, whose it is with Take or Release, and the way to the case.
 */
function WorkPaneHeader({
  chosen,
  detail,
  requirement,
}: {
  chosen: PaneRow;
  detail: CaseDetail | undefined;
  requirement: RequirementEvaluation | undefined;
}) {
  const { row, projectSlug, project } = chosen;
  return (
    <PaneHeader
      crumbs={[
        { label: <CaseNumber number={row.case_number} project={project} /> },
        ...(detail ? [{ label: detail.process_name }] : []),
      ]}
    >
      <div className="flex shrink-0 items-center gap-3">
        {detail && requirement && (
          <OwnershipLine detail={detail} requirement={requirement} onDone={() => {}} compact />
        )}
        <Link
          to="/projects/$projectSlug/cases/$caseId"
          params={{ projectSlug, caseId: row.case_id }}
          search={{ requirement: row.requirement_id }}
          className={`${textLink} text-foreground`}
        >
          Open case
        </Link>
      </div>
    </PaneHeader>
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
