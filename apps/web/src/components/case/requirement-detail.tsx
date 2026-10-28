import type { CaseDetail, RequirementEvaluation } from "@ofrecord/schemas";
import { Alert, AlertDescription, AlertTitle } from "@ofrecord/ui/components/alert";
import { Button, buttonVariants } from "@ofrecord/ui/components/button";
import { Tip } from "@ofrecord/ui/components/tip";
import { cn } from "@ofrecord/ui/lib/utils";
import { useQuery } from "@tanstack/react-query";
import { Link, type UseNavigateResult, useNavigate } from "@tanstack/react-router";
import { XIcon } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useEffect, useState } from "react";
import { Announcement } from "@/components/announcement";
import { DraftMyReason } from "@/components/assistant/draft-my-reason";
import { KeyHint } from "@/components/key-hint";
import { CitedByCount } from "@/components/pages/cited-by";
import { ReasonText } from "@/components/pages/reason-text";
import { Section } from "@/components/section";
import { Overdue, RequirementStatusBadge } from "@/components/status";
import { textLink } from "@/components/tab-link";
import { type Action, bind, ESCAPE_RANK, useActions } from "@/lib/actions";
import { apiFetch } from "@/lib/api";
import { remindedText } from "@/lib/calendar";
import { type Act, type CaseSearch, closeAct, openAct, submitting } from "@/lib/case";
import type { LostRace } from "@/lib/draft-decision";
import { focusShown } from "@/lib/focus";
import { keys } from "@/lib/keys";
import { useAskFor } from "@/lib/return-asks";
import { useSession } from "@/lib/session";
import { projectList } from "@/lib/tables";
import { AccessCodes } from "./access-codes";
import { CaseFilesSection, useCaseFiles } from "./case-files";
import { OwnershipLine } from "./claim-button";
import { DecisionConditions } from "./decision-conditions";
import { DECIDE_KEY, DecisionPanel } from "./decision-panel";
import { EvidenceList } from "./evidence-list";
import { dropOutline, useFileTarget } from "./file-drop";
import { ReconfirmButton } from "./reconfirm-button";
import { RequirementCommand, RequirementMenu } from "./requirement-actions";
import { ReturnedAsks } from "./returned-asks";
import { SendAgain } from "./send-again";
import { DraftedHeader, DraftWaits, useDraftHere } from "./your-draft";

export const REQUIREMENT_HEADING = "requirement-heading";
export const requirementRowId = (id: string) => `requirement-${id}`;
const heading = () => document.getElementById(REQUIREMENT_HEADING);

/** The address of requirement `id`, over the case's tabs and any open document or form. */
export const requirementSearch =
  (id: string) =>
  ({ tab: _tab, file: _file, act: _act, ...prev }: CaseSearch) => ({ ...prev, requirement: id });

/** Opens a requirement over the case's tabs and any open document, with focus on its name. */
export async function openRequirement(
  navigate: UseNavigateResult<string>,
  id: string,
  { replace = false } = {},
) {
  await navigate({ to: ".", replace, search: requirementSearch(id) });
  focusShown(heading());
}

const CLOSE_KEY = bind("Escape");

/** Closing the requirement open on the case page, the last layer Escape closes. */
const closeAction = (close: () => void): Action => ({
  id: "close-requirement",
  label: "Close the requirement",
  key: CLOSE_KEY,
  rank: ESCAPE_RANK.requirement,
  scope: "requirement",
  kind: "focus",
  run: close,
});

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
 * One requirement in the emailed page's order: where it stands and why the reader may act, the
 * deadline, the evidence a decision cites, adding a file, `facts`, `context` (whom the case waits
 * on and its latest comments), whose it is with Assign to me or Unassign me (2), the decision.
 * From 1280 px, beside the list, it has a close control; Escape closes it and returns to its row.
 * The case's intake form response is not listed, since its answers are the case's facts.
 * Shown away from the case page, as My work shows it: `onDecided` hears a decision in place of
 * announcing it and moving focus to the name; `onClose` takes Escape, with no close control; and
 * without `menu`, the requirement's actions menu, and so its forms, are left to the case page.
 */
export function RequirementDetail({
  detail,
  requirement,
  facts,
  context,
  act,
  onDecided,
  onClose,
  menu = true,
  ownership = true,
  next,
  arrived = false,
}: {
  detail: CaseDetail;
  requirement: RequirementEvaluation;
  facts?: ReactNode;
  /** Whom the case waits on and its latest comments, above whose it is and the decision. */
  context?: ReactNode;
  /** The route command's form open on the requirement. */
  act?: Act | undefined;
  onDecided?: ((result: CaseDetail) => void) | undefined;
  onClose?: (() => void) | undefined;
  menu?: boolean;
  /** Whose it is with Assign to me or Unassign me (2), which My work's pane shows in its header instead. */
  ownership?: boolean;
  /** On the case page, what waits on the reader next once they decide here, offered with D. */
  next?: ((evaluation: CaseDetail["evaluation"]) => Next | undefined) | undefined;
  /** Shown by My work moving on by itself after a decision, so a press needs fresh intent. */
  arrived?: boolean;
}) {
  const navigate = useNavigate();
  const reader = useSession().actor.id;
  const [announcement, setAnnouncement] = useState<string[]>([]);
  const [added, setAdded] = useState<{ id: string; version: number } | null>(null);
  const { evaluation } = detail;
  const intake = detail.case.intake_form_response_id;
  // A delivery failure's acknowledgement is about the notice, not the case: its evidence is not
  // repeated (DocuSign's correct and resend shows the recipient and the failure alone).
  const aboutNotice = requirement.id in detail.delivery_failures;
  const cited = (aboutNotice ? [] : detail.decision_evidence_ids).flatMap((id) => {
    const item = detail.evidence.find((e) => e.id === id);
    return item && (intake === null || item.form_response_id !== intake) ? [item] : [];
  });
  // Its own Checks' results that read no file, after its evidence (A).
  const own = detail.requirement_checks[requirement.id] ?? [];
  const decisions = detail.decisions.filter((d) => d.requirement_id === requirement.id);
  // The reader's own decision, which the engine lists first, else one for a delegator (2).
  const decides = evaluation.actions.filter(
    (a) => a.command === "decide" && a.requirementId === requirement.id,
  );
  const deciding = decides.length > 0;
  const reconfirmable = new Map(
    evaluation.actions
      .filter((a) => a.command === "reconfirm" && a.requirementId === requirement.id)
      .reverse()
      .map((a) => [a.decisionId, a.onBehalfOf]),
  );
  const addingFile = evaluation.actions.some(
    (a) => a.command === "add-evidence" && a.requirementId === requirement.id,
  );
  const barredReader = requirement.barred.find((b) => b.actorId === reader);
  // A file or a Check's concern can be asked for in place where the reader may return this.
  const asking = useAskFor({
    projectId: detail.case.project_id,
    caseId: detail.case.id,
    requirementId: requirement.id,
    version: detail.case.version,
    returning: requirement.outcomes.find(
      (o) => o.effect === "returns" && decides[0]?.outcomes?.includes(o.name),
    )?.name,
    enabled: detail.return_asks_setting !== null && deciding && !barredReader,
  });
  // What is missing or stale is in the explanation, so it is said there alone.
  const { missing, superseded } = requirement.evidence;
  // While documents are missing, adding a file leads where the reader may add one.
  const fileLeads = addingFile && missing.length > 0;

  // Where focus goes once the page shows the case as a command answered it, which can be a frame
  // or more after the command settles: the cache tells the page of the answer on a later task.
  const [settled, setSettled] = useState<{ version: number; target?: string } | null>(null);
  useEffect(() => {
    if (!settled || detail.case.version < settled.version) return;
    setSettled(null);
    const { target } = settled;
    focusShown(
      (target && heading()?.closest("section")?.querySelector<HTMLElement>(target)) || heading(),
    );
  }, [settled, detail.case.version]);
  /** Announces `lines` and the requirement's explanation in `result`, then focuses `target`. */
  const announce = (result: CaseDetail, lines: string[] = [], target?: string) => {
    const now = result.evaluation.requirements.find((r) => r.id === requirement.id);
    setAnnouncement([...lines, now?.explanation ?? ""]);
    setSettled(
      target ? { version: result.case.version, target } : { version: result.case.version },
    );
  };
  const { decided, following } = useNextAfter(next, detail, deciding, announce);
  // Files dropped anywhere on the detail, pasted, or chosen, each added as it is ready (wave 7, IN-1).
  const caseFiles = useCaseFiles({
    detail,
    requirement,
    onAdded: (result) => {
      // The row the answer recorded, shown and announced as the page shows it.
      const item = result.evidence.find((e) => e.history_id === result.history_id);
      setAdded(item ? { id: item.id, version: result.case.version } : null);
      const lines = item?.document_name ? [item.document_name, "Just added"] : [];
      announce(result, lines, item && `[data-file-link="${item.id}"]`);
    },
  });
  const dropTarget = useFileTarget(caseFiles.add, !addingFile);
  const close = closeRequirement(navigate, requirement.id);
  const onKeyDown = onEscape(onClose, close);
  // On the case page, Escape closes it from anywhere on the page, after a document open over it.
  useActions(onClose ? [] : [closeAction(close)]);

  return (
    <section
      aria-labelledby={REQUIREMENT_HEADING}
      onKeyDown={onKeyDown}
      {...(addingFile ? dropTarget.props : {})}
      className={cn("flex flex-col gap-6", addingFile && dropOutline)}
    >
      <div className="flex flex-col gap-2">
        <RequirementHeading
          detail={detail}
          requirement={requirement}
          menu={menu}
          close={close}
          closable={!onClose}
        />
        <Where
          detail={detail}
          requirement={requirement}
          deadlineBelow={conditionsSayDeadline(requirement, deciding, barredReader)}
          whoBelow={deciding && !barredReader}
          setCode={act === "set-code"}
        />
        <Announcement lines={announcement} />
        <NextLine next={following} />
      </div>

      <div className="flex flex-col gap-6 empty:hidden">
        <RequirementCommand detail={detail} requirement={requirement} act={act} onDone={announce} />

        {[...cited, ...own].length > 0 && (
          <Section title="Evidence" level={3}>
            <EvidenceList
              items={cited}
              requirements={evaluation.requirements}
              within={requirement.id}
              fresh={added?.version === detail.case.version ? added.id : undefined}
              advice={detail.check_advice}
              checks={own}
              submitting={submitting(detail)}
              asking={asking}
            />
            {superseded.map((sentence) => (
              <p key={sentence} className="text-sm text-pretty text-muted-foreground">
                {sentence}
              </p>
            ))}
          </Section>
        )}

        {addingFile && <CaseFilesSection files={caseFiles} leads={fileLeads} />}

        {facts}

        {context}

        {ownership && <OwnershipLine detail={detail} requirement={requirement} onDone={announce} />}
      </div>

      <Decision
        detail={detail}
        requirement={requirement}
        barred={barredReader?.reason}
        deciding={deciding}
        fileLeads={fileLeads}
        onBehalfOf={decides[0]?.onBehalfOf}
        onDecided={onDecided ?? decided}
        arrived={arrived}
      />

      <div className="flex flex-col gap-6 empty:hidden">
        {decisions.length > 0 && (
          <Section title="Decisions" level={3}>
            <ul className="flex flex-col divide-y">
              {decisions.map((decision) => (
                <DecisionRecord
                  key={decision.id}
                  decision={decision}
                  triggers={requirement.needsReconfirmation
                    .filter((n) => n.decision.id === decision.id)
                    .map((n) => n.trigger)}
                >
                  {reconfirmable.has(decision.id) && (
                    <ReconfirmButton
                      detail={detail}
                      decisionId={decision.id}
                      onBehalfOf={reconfirmable.get(decision.id)}
                      onDone={announce}
                    />
                  )}
                </DecisionRecord>
              ))}
            </ul>
          </Section>
        )}
      </div>
    </section>
  );
}

/**
 * After a decision here, what waits on the reader next, once the case shows the answer and the
 * reader no longer decides here: `decided` announces the decision with it, and `following` is it.
 */
function useNextAfter(
  next: ((evaluation: CaseDetail["evaluation"]) => Next | undefined) | undefined,
  detail: CaseDetail,
  deciding: boolean,
  announce: (result: CaseDetail, lines?: string[]) => void,
) {
  // The case's version once the reader decided here.
  const [decidedAt, setDecidedAt] = useState<number | null>(null);
  const decided = (result: CaseDetail) => {
    const then = next?.(result.evaluation);
    announce(result, then ? [`Next: ${then.name}`] : []);
    setDecidedAt(result.case.version);
  };
  const shows = decidedAt !== null && detail.case.version >= decidedAt && !deciding;
  return { decided, following: shows ? next?.(detail.evaluation) : undefined };
}

/** What waits on the reader next: its name and the turn to it. */
interface Next {
  name: string;
  turn: Action;
}

/**
 * After a decision on the case page, what else waits on the reader, as Linear's triage moves on and
 * My work chooses the next row: "Next:" and its name, which opens it with focus on its decision, as
 * D does while the line shows.
 */
function NextLine({ next }: { next: Next | undefined }) {
  const run = () => void next?.turn.run();
  useActions(
    next
      ? [
          {
            id: "next-turn",
            label: `Next: ${next.name}`,
            key: DECIDE_KEY,
            scope: "page",
            kind: "focus",
            run,
          },
        ]
      : [],
  );
  if (!next) return null;
  return (
    <p className="flex flex-wrap items-center gap-x-2 text-sm">
      <span className="text-muted-foreground">Next:</span>
      <Button variant="outline" size="sm" touch onClick={run} aria-keyshortcuts={DECIDE_KEY.aria}>
        {next.name}
      </Button>
      <KeyHint bound={DECIDE_KEY} className="max-md:hidden" />
    </p>
  );
}

/**
 * The requirement's explanation as the server says it; while it asks a Party with no one invited,
 * the sentence that says so links to the Party's people with the invite form open (2).
 */
function Explanation({
  detail,
  requirement,
}: {
  detail: CaseDetail;
  requirement: RequirementEvaluation;
}) {
  const projectSlug = useQuery(projectList).data?.items.find(
    (p) => p.id === detail.case.project_id,
  )?.slug;
  const failed = detail.delivery_failures[requirement.id];
  if (failed) return <DeliveryFailed failed={failed} detail={detail} />;
  const text = requirement.explanation;
  const uninvited = requirement.noOneInvited;
  const at = uninvited ? text.indexOf(uninvited.sentence) : -1;
  if (!uninvited || at < 0 || !projectSlug) return <p className="text-pretty">{text}</p>;
  return (
    <p className="text-pretty">
      {text.slice(0, at)}
      <Link
        to="/projects/$projectSlug/objects/$objectSlug/records/$recordId"
        params={{ projectSlug, objectSlug: "party", recordId: uninvited.partyRecordId }}
        search={{ invite: true }}
        hash="people"
        className={textLink}
      >
        {uninvited.sentence}
      </Link>
      {text.slice(at + uninvited.sentence.length)}
    </p>
  );
}

/**
 * An acknowledgement a delivery failure raised, led by the failure: what happened, with the address
 * for a reader who may see it, and what this reader can do, then Send again (wave 5) and Reassign on
 * the requirement whose notice failed where the reader may.
 */
function DeliveryFailed({
  failed,
  detail,
}: {
  failed: CaseDetail["delivery_failures"][string];
  detail: CaseDetail;
}) {
  const navigate = useNavigate();
  const on = failed.reassign_requirement_id;
  const reassign = on ? () => void openAct(navigate, "reassign", on) : undefined;
  return (
    <div className="flex flex-col items-start gap-3">
      <p className="text-pretty">{failed.sentence}</p>
      {failed.may_send_again ? (
        <SendAgain
          failed={failed}
          projectId={detail.case.project_id}
          caseId={detail.case.id}
          onReassign={reassign}
        />
      ) : (
        reassign && (
          <Button variant="outline" size="sm" touch onClick={reassign}>
            Reassign
          </Button>
        )
      )}
    </div>
  );
}

/**
 * Where the requirement stands, who decides it, why the reader may act, and its deadline, under its
 * name, unless `deadlineBelow` or `whoBelow`, where the conditions above the decision say them.
 */
function Where({
  detail,
  requirement,
  deadlineBelow,
  whoBelow,
  setCode,
}: {
  detail: CaseDetail;
  requirement: RequirementEvaluation;
  deadlineBelow: boolean;
  /** Whether who decides is said above the conditions, where the reader decides, not here. */
  whoBelow: boolean;
  /** Arrived to set an access code, as a case just started does: its field opens (wave 7). */
  setCode: boolean;
}) {
  // A task to set a code is about its participant, and opens on their field (wave 7).
  const task = requirement.completedBy?.setAccessCode;
  const navigate = useNavigate();
  return (
    <div className="flex flex-col gap-2">
      <Explanation detail={detail} requirement={requirement} />
      {/* To anyone the requirement waits on someone for, who decides it (review S4). */}
      {!whoBelow && requirement.waitingOn.length > 0 && <WhoDecides requirement={requirement} />}
      <CheckedFor detail={detail} requirementId={requirement.id} />
      <CheckNote note={detail.requirement_check_notes[requirement.id]} />
      <ReturnedAsks detail={detail} requirementId={requirement.id} />
      {requirement.whyYouMayAct && (
        <p className="text-sm text-pretty text-muted-foreground">{requirement.whyYouMayAct}</p>
      )}
      {requirement.whyRequired && (
        <p className="text-sm text-pretty text-muted-foreground">{requirement.whyRequired}</p>
      )}
      {requirement.dueSentence && !deadlineBelow && (
        <p className="flex flex-wrap items-center gap-2 text-sm">
          {requirement.dueSentence}
          {requirement.overdue && <Overdue />}
        </p>
      )}
      <Reminded detail={detail} requirementId={requirement.id} />
      <AccessCodes
        detail={detail}
        actorIds={task ? [task] : requirement.waitingOn}
        openFirst={setCode || task !== undefined}
        // Closed, the address no longer opens it, so a reload or Back does not ask again.
        onClosed={setCode ? () => void closeAct(navigate) : undefined}
      />
    </div>
  );
}

/** How often the requirement's open assignments were reminded, of the most they may be. */
function Reminded({ detail, requirementId }: { detail: CaseDetail; requirementId: string }) {
  const text = remindedText(
    detail.assignments.filter((a) => a.requirement_id === requirementId && a.status === "open"),
  );
  return text ? <p className="text-sm text-muted-foreground">{text}</p> : null;
}

/** Whether the conditions above the decision show and say the deadline, so the head need not. */
const conditionsSayDeadline = (
  requirement: RequirementEvaluation,
  deciding: boolean,
  barred: unknown,
) => deciding && !barred && requirement.checklist.some((l) => l.kind === "deadline");

/**
 * The decision the reader may make, with its conditions directly above it, or the engine's reason
 * they may not in its place.
 */
function Decision({
  barred,
  deciding,
  ...panel
}: {
  detail: CaseDetail;
  requirement: RequirementEvaluation;
  barred: string | undefined;
  deciding: boolean;
  fileLeads: boolean;
  onBehalfOf: string | undefined;
  onDecided: (result: CaseDetail) => void;
  /** Shown by My work moving on by itself, so a press needs fresh intent (DecisionPanel). */
  arrived: boolean;
}) {
  const { waiting, shown } = useDraftHere(panel.detail.case.id, panel.requirement.id);
  const navigate = useNavigate();
  // A press another decision beat, kept here, since the case it brings back unmounts the panel.
  const [lost, setLost] = useState<LostRace | null>(null);
  if (barred) return <p className="text-pretty">{barred}</p>;
  if (!deciding) return lost && <NotSent lost={lost} />;
  // Sent from the panel, the Draft leaves the address with the decision it made.
  const onDecided = (result: CaseDetail) => {
    if (shown)
      void navigate({
        to: ".",
        search: ({ draft: _draft, ...prev }: CaseSearch): CaseSearch => prev,
      });
    panel.onDecided(result);
  };
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-3 empty:hidden">
        <WhoDecides requirement={panel.requirement} />
        <DecisionConditions
          lines={panel.requirement.checklist}
          summary={panel.requirement.checklistSummary}
        />
      </div>
      {shown ? (
        <DraftedHeader draft={shown} />
      ) : waiting ? (
        <DraftWaits draft={waiting} />
      ) : (
        <DraftMyReason detail={panel.detail} requirement={panel.requirement} />
      )}
      <DecisionPanel
        key={shown?.id ?? "own"}
        {...panel}
        draft={shown}
        onDecided={onDecided}
        onLost={setLost}
      />
    </div>
  );
}

/**
 * A decision the reader pressed that another reached first, said where the panel was: what was not
 * sent, then the server's sentence and what changed, so the reader who lost a race is told
 * (exploratory X-S2).
 */
function NotSent({ lost }: { lost: LostRace }) {
  return (
    <Alert role="status">
      <AlertTitle>
        {lost.outcome ? `Your ${lost.outcome} was not sent.` : "Your decision was not sent."}{" "}
        {lost.message}
      </AlertTitle>
      <AlertDescription>
        {lost.changes.map((sentence) => (
          <p key={sentence}>{sentence}</p>
        ))}
      </AlertDescription>
    </Alert>
  );
}

/** A keydown handler that hears Escape pressed outside a field: by `onClose` if given, else `close`. */
const onEscape =
  (onClose: (() => void) | undefined, close: (event: KeyboardEvent) => void) =>
  (event: KeyboardEvent) => {
    const { target } = event;
    if (!(target instanceof HTMLElement) || event.key !== "Escape") return;
    // A layer's keys reach here through React's tree from its portal: its Escape is its own.
    if (!(event.currentTarget as Node).contains(target)) return;
    if (target.isContentEditable || target.matches("input, textarea")) return;
    if (!onClose) return close(event);
    event.preventDefault();
    onClose();
  };

/**
 * The requirement's name and status, its actions `menu`, and from 1280 px, when `closable`, its
 * close control.
 */
function RequirementHeading({
  detail,
  requirement,
  menu,
  close,
  closable,
}: {
  detail: CaseDetail;
  requirement: RequirementEvaluation;
  menu: boolean;
  close: (event?: { preventDefault: () => void }) => void;
  closable: boolean;
}) {
  return (
    <div className="flex items-start gap-2">
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
        <h2
          id={REQUIREMENT_HEADING}
          tabIndex={-1}
          className="text-lg font-semibold tracking-tight outline-none"
        >
          {requirement.name}
        </h2>
        <RequirementStatusBadge status={requirement.status} />
      </div>
      {menu && <RequirementMenu detail={detail} requirement={requirement} />}
      {closable && (
        <Tip label="Close" shortcut={CLOSE_KEY.display}>
          <Link
            to="."
            search={closedSearch}
            onClick={close}
            aria-label="Close"
            aria-keyshortcuts={CLOSE_KEY.aria}
            className={buttonVariants({
              variant: "ghost",
              size: "icon-sm",
              className: "-mr-2 hidden @5xl/case:inline-flex",
            })}
          >
            <XIcon aria-hidden />
          </Link>
        </Tip>
      )}
    </div>
  );
}

/**
 * What the reader's submission is checked for, from their open Assignment on the requirement, as
 * `get-assignment` says it, for a submission only (A); nothing while it is read, or when nothing
 * checks it.
 */
function CheckedFor({ detail, requirementId }: { detail: CaseDetail; requirementId: string }) {
  const reader = useSession().actor.id;
  const mine = submitting(detail).includes(requirementId)
    ? detail.assignments.find(
        (a) => a.requirement_id === requirementId && (a.assignee_actor_id ?? reader) === reader,
      )
    : undefined;
  // Under its case, so the case's changes reach it.
  const checkedFor = useQuery({
    queryKey: keys.assignment(detail.case.id, mine?.id ?? ""),
    queryFn: ({ signal }) =>
      apiFetch("get-assignment", { assignment_id: mine?.id ?? "" }, { signal }),
    enabled: mine !== undefined,
  }).data?.checked_for;
  return checkedFor ? <p className="text-sm text-pretty">{checkedFor}</p> : null;
}

/** The server's note on a requirement a check may decide (A), muted; nothing where none applies. */
function CheckNote({ note }: { note: string | undefined }) {
  return note ? <p className="text-sm text-pretty text-muted-foreground">{note}</p> : null;
}

/**
 * The rule the requirement is decided by and who may still decide it, in the engine's sentence,
 * open above the conditions where the decision is made, as GitHub's merge box states the reviews it
 * needs; then each person separation of duties keeps out, with the engine's reason.
 */
function WhoDecides({ requirement }: { requirement: RequirementEvaluation }) {
  const reader = useSession().actor.id;
  if (!requirement.whoDecides) return null;
  return (
    <div className="flex flex-col gap-1 text-sm">
      <p className="text-pretty">{requirement.whoDecides}</p>
      {requirement.barred
        .filter((b) => b.actorId !== reader)
        .map((b) => (
          <p key={b.actorId} className="text-pretty text-muted-foreground">
            {b.reason}
          </p>
        ))}
    </div>
  );
}

function DecisionRecord({
  decision,
  triggers,
  children,
}: {
  decision: CaseDetail["decisions"][number];
  triggers: string[];
  children: ReactNode;
}) {
  const replaced = decision.superseded_by_history_id !== null;
  return (
    <li className="flex flex-col gap-1 py-2.5 text-sm">
      <p className="flex flex-wrap items-baseline gap-x-2">
        <span className={replaced ? "text-muted-foreground" : undefined}>{decision.sentence}</span>
        {decision.reconfirms_decision_id && (
          <span className="text-xs text-muted-foreground">Reconfirmation</span>
        )}
        {replaced && <span className="text-xs text-muted-foreground">Replaced</span>}
      </p>
      {decision.rationale && (
        <p className="text-pretty whitespace-pre-line wrap-anywhere">
          <ReasonText text={decision.rationale} />
        </p>
      )}
      {decision.policy_versions.map((p) => (
        <p key={p.policy_version_id} className="text-xs text-muted-foreground">
          {p.text}
        </p>
      ))}
      {triggers.map((sentence) => (
        <p key={sentence} className="text-pretty text-warning">
          {sentence}
        </p>
      ))}
      <CitedByCount id={decision.id} />
      {children}
    </li>
  );
}
