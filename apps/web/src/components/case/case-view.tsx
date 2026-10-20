import type { CaseDetail } from "@ofrecord/schemas";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@ofrecord/ui/components/tabs";
import { cn } from "@ofrecord/ui/lib/utils";
import { useQuery } from "@tanstack/react-query";
import {
  Link,
  type UseNavigateResult,
  useNavigate,
  useParams,
  useSearch,
} from "@tanstack/react-router";
import { CircleCheckIcon, CircleDotIcon, CircleIcon } from "lucide-react";
import { lazy, type ReactNode, Suspense, useMemo, useState } from "react";
import { ActorName } from "@/components/actor-name";
import { Announcement } from "@/components/announcement";
import { type Fact, Facts } from "@/components/facts";
import { CitedBy } from "@/components/pages/cited-by";
import { PagesList } from "@/components/pages/pages-list";
import { Section } from "@/components/section";
import { CaseStateBadge } from "@/components/status";
import { textLink } from "@/components/tab-link";
import { type Action, inGroup, useActions } from "@/lib/actions";
import { useAssistantAvailable } from "@/lib/assistant";
import { type CaseSearch, isCaseTab, openAct, submitting } from "@/lib/case";
import { focusComposer, useMayComment } from "@/lib/comments";
import { contextList } from "@/lib/context";
import { canOpen } from "@/lib/files";
import { focusShown } from "@/lib/focus";
import { formatDate, stageStatusLabels } from "@/lib/format";
import { pageList } from "@/lib/pages";
import { useStoredRows } from "@/lib/replica";
import { mayRun, useSession } from "@/lib/session";
import { scopeOf } from "@/lib/store";
import { type Comment, commentList, objectList, packageList, processList } from "@/lib/tables";
import { AddRequirement } from "./add-requirement";
import { AuditPackages, focusAuditPackage } from "./audit-packages";
import { offeredCaseActs, useNewerVersion, type VersionRef } from "./case-actions";
import { CaseBrief } from "./case-brief";
import { CASE_HEADING, CaseCommand } from "./case-command";
import { ContextList } from "./context-list";
import { claimTurns, DecideControl, leadKey, turnsTo } from "./decide-control";
import { DecisionContext } from "./decision-context";
import { EvidenceList } from "./evidence-list";
import { HistoryList } from "./history-list";
import { offeredActs } from "./requirement-actions";
import { openRequirement, RequirementDetail } from "./requirement-detail";
import { RequirementList } from "./requirement-list";

// Loaded when a document first opens, with the PDF viewer beside it, so the case page carries neither.
const DocumentViewer = lazy(() =>
  import("./document-viewer").then((m) => ({ default: m.DocumentViewer })),
);

/** Shows a tab of the case, the requirements' by leaving `tab` out, and closes any open form. */
const showTab = (navigate: UseNavigateResult<string>, value: string) =>
  navigate({
    to: ".",
    search: ({ tab: _tab, act: _act, ...prev }: CaseSearch): CaseSearch =>
      isCaseTab(value) ? { ...prev, tab: value } : prev,
  });

/** The case's History, from a requirement open, over any document or form. */
const historySearch = ({
  requirement: _requirement,
  file: _file,
  act: _act,
  ...prev
}: CaseSearch): CaseSearch => ({ ...prev, tab: "history" });

/** The words a reader may type for a route command. */
const actKeywords = {
  reassign: ["assign", "ask", "who"],
  waive: ["excuse", "waiver"],
  override: ["veto"],
  reopen: ["undo", "again"],
  remove: ["withdraw"],
  add: ["requirement", "route"],
  migrate: ["version", "move", "route"],
  close: ["end"],
  "reopen-case": ["resume", "again"],
};

/**
 * What the palette offers on a case, each but the one shown. Taking a requirement, or releasing
 * it, comes first; adding a file to a requirement comes before deciding on it while its documents
 * are missing. Each goes to its control and never sends. The audit package is offered when there
 * is a section to go to.
 */
function caseActions(
  detail: CaseDetail,
  search: CaseSearch,
  navigate: UseNavigateResult<string>,
  offer: boolean,
  newer: VersionRef | undefined,
  mayComment: boolean,
  /** The Brief tab is shown only where the assistant serves the reader. */
  brief: boolean,
): Action[] {
  const { requirements } = detail.evaluation;
  const tab = search.tab ?? "requirements";
  const tabs = [
    { value: "requirements", label: "Show requirements" },
    { value: "evidence", label: "Show evidence" },
    { value: "brief", label: "Show the brief" },
    { value: "pages", label: "Show pages" },
    { value: "context", label: "Show context" },
    { value: "history", label: "Show history" },
  ] as const;
  const onHistory = (then: () => void) => async () => {
    await showTab(navigate, "history");
    then();
  };
  return [
    ...inGroup(`Case ${detail.case.number}`, [
      ...requirements.flatMap((r) => [
        ...claimTurns(detail.evaluation, r, navigate),
        ...turnsTo(detail.evaluation, r, navigate),
        ...offeredActs(detail, r.id).map((item) => ({
          id: `${item.act}:${r.id}`,
          label: `${"phrase" in item ? item.phrase : item.label} ${r.name}`,
          keywords: actKeywords[item.act],
          kind: "focus" as const,
          run: () => openAct(navigate, item.act, r.id),
        })),
      ]),
      ...offeredCaseActs(detail, newer).map((item) => ({
        id: `act:${item.act}`,
        label: item.label,
        keywords: actKeywords[item.act],
        kind: "focus" as const,
        run: () => openAct(navigate, item.act),
      })),
      ...tabs
        .filter((t) => t.value !== tab && (brief || t.value !== "brief"))
        .map((t) => ({
          id: `tab:${t.value}`,
          label: t.label,
          keywords: ["tab"],
          run: async () => {
            await showTab(navigate, t.value);
            focusShown(document.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]'));
          },
        })),
      ...(offer
        ? [
            {
              id: "audit-package",
              label: "Audit package",
              keywords: ["audit", "generate", "report", "pdf", "hash", "export", "zip", "history"],
              run: onHistory(focusAuditPackage),
            },
          ]
        : []),
      ...(mayComment
        ? [
            {
              id: "comment",
              label: "Comment",
              keywords: ["comment", "note", "discuss", "message", "reply"],
              kind: "focus" as const,
              run: onHistory(focusComposer),
            },
          ]
        : []),
    ]),
    ...inGroup(
      "Requirements",
      requirements
        .filter((r) => !(tab === "requirements" && r.id === search.requirement))
        .map((r) => ({
          id: `requirement:${r.id}`,
          label: `Open ${r.name}`,
          keywords: ["requirement"],
          run: () => openRequirement(navigate, r.id),
        })),
    ),
    ...inGroup(
      "Documents",
      detail.evidence
        .filter(canOpen)
        .filter((item) => item.id !== search.file)
        .map((item) => ({
          id: `file:${item.id}`,
          label: `Open ${item.document_name}`,
          detail: item.file_text ?? undefined,
          keywords: ["document", "file", "evidence"],
          run: () =>
            navigate({ to: ".", search: (prev: CaseSearch) => ({ ...prev, file: item.id }) }),
        })),
    ),
  ];
}

/** How many facts the case's heading shows; the rest are in the rail's details. */
export const HEADING_FACTS = 4;
/** A tab's panel takes focus from its tab, so it shows the ring every control does. */
const noComments: Comment[] = [];

const panel = "rounded-md focus-visible:ring-3 focus-visible:ring-ring/50";

/**
 * The case below its header, in one layout whose parts keep their places at every width, so a
 * reason being typed, an open document, and its engine survive a resize and each other; the
 * stylesheet decides what shows.
 */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: baseline 2026-10-05 (tools/quality-baseline.json)
export function CaseView({ detail }: { detail: CaseDetail }) {
  const search: CaseSearch = useSearch({ strict: false });
  const navigate = useNavigate();
  // The package list as already read; the palette never reads it.
  const read = useQuery({ ...packageList(detail.case.project_id, detail.case.id), enabled: false });
  const offer =
    mayRun(useSession(), "generate-audit-package", detail.case.project_id) || !!read.data?.items[0];
  const newer = useNewerVersion(detail);
  const mayComment = useMayComment(detail.case.project_id);
  const brief = useAssistantAvailable() === true;
  useActions(
    useMemo(
      () => caseActions(detail, search, navigate, offer, newer, mayComment, brief),
      [detail, search, navigate, offer, newer, mayComment, brief],
    ),
  );
  useActions(
    useMemo(() => leadKey(detail.evaluation, search, navigate), [detail, search, navigate]),
  );
  const commentRows = useQuery(commentList({ case_id: detail.case.id })).data?.items;
  const stored = useStoredRows("comment", commentRows ?? noComments, {
    scope: scopeOf("comment", { case_id: detail.case.id }),
  }).rows;
  const comments = commentRows && stored.filter((c) => c.deleted_at === null).length;
  // What the last of the case's forms changed, said once it is applied.
  const [announcement, setAnnouncement] = useState<string[]>([]);
  const { evaluation } = detail;
  const tab = search.tab ?? "requirements";
  const selected =
    tab === "requirements"
      ? evaluation.requirements.find((r) => r.id === search.requirement)
      : undefined;
  const facts = detail.facts.map((fact): Fact => [fact.label, fact.text]);
  const found = detail.evidence.find((item) => item.id === search.file);
  const file = found && canOpen(found) ? found : undefined;

  // The case's columns follow the width it has, not the window's, so the assistant's pane beside it
  // folds the record under the case instead of squeezing both (as Linear's details pane takes its
  // width from the list): side by side from 64rem of its own.
  return (
    <div className="@container/case flex flex-col md:min-h-0 md:flex-1">
      <div
        className={cn(
          "flex flex-col md:min-h-0 md:flex-1 @5xl/case:flex-row @5xl/case:overflow-hidden",
          file ? "md:overflow-hidden" : "md:overflow-y-auto",
        )}
      >
        {/* Outside both columns, so it speaks while either is hidden. */}
        <Announcement lines={announcement} />
        <div
          className={cn(
            "@container flex min-w-0 flex-col @5xl/case:flex-1 @5xl/case:overflow-y-auto",
            file && "md:min-h-0 md:flex-1",
          )}
        >
          {file && <CaseStrip detail={detail} facts={facts.slice(0, HEADING_FACTS)} />}
          {file && (
            <Suspense fallback={null}>
              <DocumentViewer detail={detail} item={file} />
            </Suspense>
          )}
          <div
            className={cn(
              "flex max-w-3xl flex-col gap-6 px-4 py-6 md:px-8",
              selected && "@max-5xl/case:hidden",
              file && "md:hidden",
            )}
          >
            <CaseTitle detail={detail} headingId={CASE_HEADING} />
            <Standing detail={detail} />
            {(search.act === "close" ||
              search.act === "migrate" ||
              search.act === "reopen-case") && (
              <CaseCommand
                key={`${detail.case.id}-${search.act}`}
                detail={detail}
                act={search.act}
                onDone={(result) =>
                  setAnnouncement(
                    search.act === "migrate"
                      ? result.difference.sentences
                      : result.evaluation.blockers,
                  )
                }
              />
            )}
            <Facts facts={facts.slice(0, HEADING_FACTS)} />
            <Tabs
              value={tab}
              onValueChange={(value: string) => void showTab(navigate, value)}
              className="gap-4"
            >
              <TabsList variant="line" className="-ml-1.5 max-w-full overflow-x-auto">
                <TabsTrigger value="requirements" className="max-md:h-11">
                  Requirements
                </TabsTrigger>
                <TabsTrigger value="evidence" className="max-md:h-11">
                  Evidence
                  <span className="text-muted-foreground tabular-nums">
                    {detail.evidence.length}
                  </span>
                </TabsTrigger>
                <BriefTrigger />
                <PagesTrigger detail={detail} />
                <ContextTrigger detail={detail} />
                <TabsTrigger value="history" className="max-md:h-11">
                  History
                  {comments ? (
                    <span className="text-muted-foreground tabular-nums">{comments}</span>
                  ) : null}
                </TabsTrigger>
              </TabsList>
              <TabsContent value="requirements" className={panel}>
                <h2 className="sr-only">Requirements</h2>
                <div className="flex flex-col gap-4">
                  <RequirementList detail={detail} />
                  {search.act === "add" && (
                    <AddRequirement key={detail.case.id} detail={detail} onDone={setAnnouncement} />
                  )}
                </div>
              </TabsContent>
              <TabsContent value="evidence" className={panel}>
                <h2 className="sr-only">Evidence</h2>
                {detail.evidence.length ? (
                  <EvidenceList
                    items={detail.evidence}
                    requirements={evaluation.requirements}
                    added
                    advice={detail.check_advice}
                    submitting={submitting(detail)}
                  />
                ) : (
                  <p className="text-sm text-muted-foreground">
                    Nothing has been added to this case yet.
                  </p>
                )}
              </TabsContent>
              <TabsContent value="brief" className={panel}>
                <h2 className="sr-only">Brief</h2>
                <BriefTab detail={detail} />
              </TabsContent>
              <TabsContent value="pages" className={panel}>
                <h2 className="sr-only">Pages</h2>
                <PagesList
                  at={{ project_id: detail.case.project_id, case_id: detail.case.id }}
                  processVersionId={detail.case.process_version_id}
                />
              </TabsContent>
              <TabsContent value="context" className={panel}>
                <h2 className="sr-only">Context</h2>
                <ContextList
                  at={{ project_id: detail.case.project_id, case_id: detail.case.id }}
                  caseNumber={detail.case.number}
                />
              </TabsContent>
              <TabsContent value="history" className={panel}>
                <h2 className="sr-only">History</h2>
                <div className="flex flex-col gap-6">
                  <AuditPackages detail={detail} />
                  <h3 className="sr-only">Entries</h3>
                  <HistoryList detail={detail} />
                </div>
              </TabsContent>
            </Tabs>
          </div>
        </div>
        <div
          className={cn(
            "@container px-4 py-6 md:px-8 @5xl/case:overflow-y-auto @5xl/case:border-l @5xl/case:px-6",
            selected
              ? "flex flex-col gap-6 @5xl/case:w-md"
              : "border-t @5xl/case:w-80 @5xl/case:border-t-0",
            file && "md:@max-5xl/case:hidden",
          )}
        >
          {selected ? (
            <>
              <div className="flex flex-col gap-6 @5xl/case:hidden">
                <CaseTitle detail={detail} />
                {evaluation.ended && <Standing detail={detail} />}
              </div>
              <RequirementDetail
                key={selected.id}
                detail={detail}
                requirement={selected}
                act={search.act}
                facts={
                  <div className="@5xl/case:hidden">
                    <Facts facts={facts} />
                  </div>
                }
                context={
                  <DecisionContext
                    detail={detail}
                    requirementId={selected.id}
                    headlineClassName="@5xl/case:hidden"
                    history={(label) => (
                      <Link to="." search={historySearch} className={textLink}>
                        {label}
                      </Link>
                    )}
                  />
                }
              />
            </>
          ) : (
            <>
              <FileCitedBy versionId={file?.document_version_id} />
              <CaseRecord detail={detail} facts={facts.slice(HEADING_FACTS)} />
            </>
          )}
        </div>
        <DecideControl detail={detail} bar />
      </div>
    </div>
  );
}

/** The case kept in view above an open document: its number, its title, and the heading's facts. */
function CaseStrip({ detail, facts }: { detail: CaseDetail; facts: Fact[] }) {
  return (
    <div className="flex flex-wrap items-baseline gap-x-6 gap-y-1 border-b px-4 py-2.5 max-md:hidden md:px-6">
      <div className="flex min-w-0 items-baseline gap-2">
        <span className="shrink-0 text-sm text-muted-foreground tabular-nums">
          Case {detail.case.number}
        </span>
        <h1 className="truncate text-sm font-semibold">{detail.title}</h1>
        {detail.case.final_state && <CaseStateBadge state={detail.case.final_state} />}
      </div>
      <Facts facts={facts} inline />
    </div>
  );
}

function CaseTitle({ detail, headingId }: { detail: CaseDetail; headingId?: string }) {
  return (
    <div className="flex flex-col gap-1">
      <p className="flex flex-wrap gap-x-2 text-sm text-muted-foreground">
        <span className="tabular-nums">Case {detail.case.number}</span>
        <span aria-hidden>·</span>
        <span>{detail.process_name}</span>
      </p>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h1
          id={headingId}
          tabIndex={-1}
          className="text-xl font-semibold tracking-tight text-balance wrap-anywhere outline-none"
        >
          {detail.title}
        </h1>
        {detail.case.final_state && <CaseStateBadge state={detail.case.final_state} />}
      </div>
    </div>
  );
}

/**
 * Whom the case waits on, first, as a way to what waits on the reader; then what else holds it,
 * when that says more. An ended case says how it ended, once.
 */
function Standing({ detail }: { detail: CaseDetail }) {
  const { headline, blockers, waitingOnYou, ended } = detail.evaluation;
  if (ended) {
    return blockers.map((sentence) => (
      <p key={sentence} className="text-base text-pretty">
        {sentence}
      </p>
    ));
  }
  const first = waitingOnYou[0];
  return (
    <>
      {headline &&
        (first ? (
          <Link
            to="."
            search={({ tab: _tab, ...prev }) => ({ ...prev, requirement: first })}
            className="w-fit rounded-sm text-base text-pretty underline-offset-4 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            {headline}
          </Link>
        ) : (
          <p className="text-base text-pretty">{headline}</p>
        ))}
      {(blockers.length > 1 || !headline) && blockers.length > 0 && (
        <Section title="Where it stands">
          <ul className="flex flex-col gap-1 text-sm">
            {blockers.map((sentence) => (
              <li key={sentence} className="text-pretty">
                {sentence}
              </li>
            ))}
          </ul>
        </Section>
      )}
    </>
  );
}

const stageMarks = {
  complete: <CircleCheckIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-success" />,
  active: <CircleDotIcon aria-hidden className="mt-0.5 size-4 shrink-0" />,
  not_entered: <CircleIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />,
  ended: <CircleIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />,
};

/** The record beside the case: its details, then where it stands by stage and milestone. */
function CaseRecord({ detail, facts }: { detail: CaseDetail; facts: Fact[] }) {
  const { case: row, evaluation } = detail;
  return (
    <div className="flex flex-col gap-6 text-sm">
      <Section title="Details">
        <dl className="flex flex-col gap-2">
          <Detail term="State">
            <CaseStateBadge state={row.final_state} />
          </Detail>
          <Detail term="Process">{detail.process_name}</Detail>
          <Detail term="Version">
            <VersionLink detail={detail} />
          </Detail>
          <RecordLink detail={detail} />
          <Detail term="Started">
            <time dateTime={row.started_at}>{formatDate(row.started_at)}</time>
          </Detail>
          <Detail term="Started by">
            <ActorName id={row.created_by_actor_id} />
          </Detail>
          {row.ended_at && (
            <Detail term="Ended">
              <time dateTime={row.ended_at}>{formatDate(row.ended_at)}</time>
            </Detail>
          )}
          {facts.map(([label, text]) => (
            <Detail key={label} term={label}>
              {text}
            </Detail>
          ))}
        </dl>
      </Section>
      {evaluation.stages.length > 0 && (
        <Section title="Stages">
          <ol className="flex flex-col gap-2">
            {evaluation.stages.map((stage) => (
              <li key={stage.id} className="flex gap-2">
                {stageMarks[stage.status]}
                <div className="flex min-w-0 flex-col gap-0.5">
                  <p>
                    {stage.name}
                    <span className="sr-only">, {stageStatusLabels[stage.status]}</span>
                  </p>
                  {stage.status !== "complete" && (
                    <p className="text-pretty text-muted-foreground">{stage.explanation}</p>
                  )}
                </div>
              </li>
            ))}
          </ol>
        </Section>
      )}
      {evaluation.milestones.length > 0 && (
        <Section title="Milestones">
          <ol className="flex flex-col gap-2">
            {evaluation.milestones.map((milestone) => (
              <li key={milestone.id} className="flex gap-2">
                {milestone.reached ? stageMarks.complete : stageMarks.not_entered}
                <div className="flex min-w-0 flex-col gap-0.5">
                  <p>{milestone.name}</p>
                  <p
                    className={cn(
                      "text-pretty text-muted-foreground",
                      milestone.reached && "sr-only",
                    )}
                  >
                    {milestone.explanation}
                  </p>
                </div>
              </li>
            ))}
          </ol>
        </Section>
      )}
    </div>
  );
}

/** The case's process from the project's list, once read, for the addresses its links need. */
const useProcess = (detail: CaseDetail) =>
  useQuery(processList(detail.case.project_id)).data?.items.find(
    (p) => p.id === detail.case.process_id,
  );

/** The version the case runs under, as a link to its page once the process's address is known. */
function VersionLink({ detail }: { detail: CaseDetail }) {
  const { projectSlug } = useParams({ strict: false });
  const process = useProcess(detail);
  const text = `Version ${detail.process_version_number}`;
  return projectSlug && process ? (
    <Link
      to="/projects/$projectSlug/processes/$processSlug/versions/$number"
      params={{
        projectSlug,
        processSlug: process.slug,
        number: String(detail.process_version_number),
      }}
      className={textLink}
    >
      {text}
    </Link>
  ) : (
    text
  );
}

/** The record the case is about, by its name, once its object's address is known. */
function RecordLink({ detail }: { detail: CaseDetail }) {
  const { projectSlug } = useParams({ strict: false });
  const objectId = useProcess(detail)?.object_id;
  const object = useQuery(objectList(detail.case.project_id)).data?.items.find(
    (o) => o.id === objectId,
  );
  if (!projectSlug || !object) return null;
  return (
    <Detail term="Record">
      <Link
        to="/projects/$projectSlug/objects/$objectSlug/records/$recordId"
        params={{ projectSlug, objectSlug: object.slug, recordId: detail.case.record_id }}
        className={textLink}
      >
        {detail.title}
      </Link>
    </Detail>
  );
}

function Detail({ term, children }: { term: string; children: ReactNode }) {
  return (
    <div className="flex gap-3">
      <dt className="w-24 shrink-0 text-muted-foreground">{term}</dt>
      <dd className="min-w-0 wrap-anywhere">{children}</dd>
    </div>
  );
}

/** The Brief tab, where the assistant serves the reader (ADR 0018, section 4). */
function BriefTrigger() {
  if (useAssistantAvailable() !== true) return null;
  return (
    <TabsTrigger value="brief" className="max-md:h-11">
      Brief
    </TabsTrigger>
  );
}

function BriefTab({ detail }: { detail: CaseDetail }) {
  const { projectSlug } = useParams({ strict: false });
  if (!projectSlug) return null;
  return (
    <CaseBrief
      at={{ project_id: detail.case.project_id, case_id: detail.case.id }}
      projectSlug={projectSlug}
    />
  );
}

/** The Pages tab, with how many pages the case has once read. */
function PagesTrigger({ detail }: { detail: CaseDetail }) {
  const count = useQuery(pageList({ project_id: detail.case.project_id, case_id: detail.case.id }))
    .data?.items.length;
  return (
    <TabsTrigger value="pages" className="max-md:h-11">
      Pages
      {count ? <span className="text-muted-foreground tabular-nums">{count}</span> : null}
    </TabsTrigger>
  );
}

/** The Context tab, with how many items are connected once read. */
function ContextTrigger({ detail }: { detail: CaseDetail }) {
  const count = useQuery(
    contextList({ project_id: detail.case.project_id, case_id: detail.case.id }),
  ).data?.items.length;
  return (
    <TabsTrigger value="context" className="max-md:h-11">
      Context
      {count ? <span className="text-muted-foreground tabular-nums">{count}</span> : null}
    </TabsTrigger>
  );
}

/** Beside an open file, what cites its Version (ADR 0016, section 2). */
function FileCitedBy({ versionId }: { versionId: string | null | undefined }) {
  return versionId ? <CitedBy kind="document_version" id={versionId} /> : null;
}
