import type { AssignmentListItem, CaseDetail, RequirementEvaluation } from "@ofrecord/schemas";
import { Button } from "@ofrecord/ui/components/button";
import { Link } from "@tanstack/react-router";
import { ListChecksIcon } from "lucide-react";
import { type ReactNode, useRef } from "react";
import { PaneDocument, useOpenDocument } from "@/components/case/case-document-pane";
import { OwnershipLine } from "@/components/case/claim-button";
import { DecisionContext } from "@/components/case/decision-context";
import { RequirementDetail } from "@/components/case/requirement-detail";
import { CaseNumber, caseLabel } from "@/components/case-number";
import { EmptyPane } from "@/components/empty-pane";
import { LoadError } from "@/components/error-message";
import { PaneHeader } from "@/components/pane-header";
import {
  PaneHeading,
  Read,
  useDecisionInView,
  useFocusTurn,
  useSettledCase,
} from "@/components/split-pane";
import { textLink } from "@/components/tab-link";
import { useRecordOpen } from "@/lib/opens";
import type { ProjectKey } from "@/lib/project-key";

/** What the pane is asked to show of the row chosen. */
export interface PaneRow {
  row: AssignmentListItem;
  projectSlug: string;
  /** Its Project's key, when the reader sees several. */
  project: ProjectKey | undefined;
  /** No longer waiting on the reader, gone from the list by another's hand. */
  gone: boolean;
  /** Chosen by My work moving on by itself after a decision, so a press needs fresh intent. */
  arrived?: boolean;
}

/**
 * Beside My work's list from 1280 px, the row chosen, as Linear's pane shows an issue: a header bar
 * held at the top, the case's number and process on the left and on the right whose it is with
 * Assign to me or Unassign me (2) and the way to the case; then its title, the heading's facts, and its
 * requirement with the decision, as the case page shows it, whom the case waits on and its latest
 * comments above the decision. Once shown, the pane scrolls the decision into view, what the row
 * was chosen for. A document of its evidence opens in the list's column beside it, the case and
 * its decision kept here. Read when chosen, each case afresh; while it is read, its outline. A row
 * gone from the list says so, with `onNext` to go on. `focusTurn` puts focus on the requirement's
 * name once it shows, never on the decision, then calls `onFocused`. With nothing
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
  focusTurn: boolean | "decide";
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

type CaseProps = {
  chosen: PaneRow;
  notice: ReactNode;
  onDecided: (result: CaseDetail) => void;
  onClose: () => void;
  focusTurn: boolean | "decide";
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
 * The case as `detail` has it, its outline while there is none; its decision once `live`. A
 * document open (`file` in the address) takes the list's column beside the pane (`PaneDocument`),
 * the case and its decision kept here; Escape in the decision closes the document.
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
  const requirement = detail?.evaluation.requirements.find((r) => r.id === row.requirement_id);
  const shown = live && detail !== undefined;
  const { file, close: closeFile } = useOpenDocument(detail);
  useRecordOpen(row.project_id, row.case_id, file?.id, undefined, shown);
  useFocusTurn(focusTurn, shown, onFocused);
  const section = useRef<HTMLElement>(null);
  useDecisionInView(shown, section);

  return (
    <section
      ref={section}
      aria-label={caseLabel(row.case_number, chosen.project)}
      className="flex flex-col"
    >
      <WorkPaneHeader
        chosen={chosen}
        detail={detail}
        requirement={live ? requirement : undefined}
      />
      {file && detail && <PaneDocument detail={detail} file={file} />}
      <div className="flex max-w-2xl flex-col gap-6 px-6 py-6">
        <div className="flex flex-col gap-6">
          {notice}
          <PaneHeading title={detail?.title ?? row.case_title} detail={detail} />
        </div>
        {detail && live && requirement && (
          <div className="border-t pt-6">
            <RequirementDetail
              key={requirement.id}
              detail={detail}
              requirement={requirement}
              menu={false}
              ownership={false}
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
              arrived={chosen.arrived ?? false}
            />
          </div>
        )}
      </div>
    </section>
  );
}

/**
 * The pane's header bar (`PaneHeader`): the case's number and process; on the right, once the
 * requirement shows, whose it is with Assign to me or Unassign me, and the way to the case.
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
