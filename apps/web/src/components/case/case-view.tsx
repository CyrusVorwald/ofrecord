import type { CaseDetail } from "@ofrecord/schemas";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@ofrecord/ui/components/tabs";
import { cn } from "@ofrecord/ui/lib/utils";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { CircleCheckIcon, CircleDotIcon, CircleIcon } from "lucide-react";
import { type ReactNode, Suspense } from "react";
import { ActorName } from "@/components/actor-name";
import { Section } from "@/components/section";
import { CaseStateBadge } from "@/components/status";
import { useWide } from "@/hooks/use-wide";
import type { CaseSearch } from "@/lib/case";
import { formatDate, stageStatusLabels } from "@/lib/format";
import { EvidenceList } from "./evidence-list";
import { HistoryList } from "./history-list";
import { RequirementDetail } from "./requirement-detail";
import { RequirementList } from "./requirement-list";

type Fact = CaseDetail["facts"][number];

/** How many facts the case's heading shows; the rest are in the rail's details. */
const HEADING_FACTS = 4;

/**
 * The case below its header. On a wide screen a main column (the case, where it stands, and the
 * requirements, evidence, and history) beside a rail that holds the record, or the requirement
 * open, each scrolling on its own. Narrower, an open requirement is a view of its own, in the
 * emailed page's order.
 */
export function CaseView({ detail }: { detail: CaseDetail }) {
  const search: CaseSearch = useSearch({ strict: false });
  const wide = useWide();
  const navigate = useNavigate();
  const { evaluation } = detail;
  const tab = search.tab ?? "requirements";
  const selected =
    tab === "requirements"
      ? evaluation.requirements.find((r) => r.id === search.requirement)
      : undefined;
  const facts = detail.facts.filter((fact) => fact.text !== detail.title);

  if (selected && !wide) {
    return (
      <div className="flex flex-col gap-6 px-4 py-6 md:min-h-0 md:flex-1 md:overflow-y-auto md:px-8">
        <CaseTitle detail={detail} />
        {evaluation.ended && <Standing detail={detail} />}
        <RequirementDetail
          key={selected.id}
          detail={detail}
          requirement={selected}
          facts={<Facts facts={facts} />}
          closable={false}
        />
      </div>
    );
  }

  return (
    <div className="flex flex-col md:min-h-0 md:flex-1 md:overflow-y-auto xl:flex-row xl:overflow-hidden">
      <div className="@container min-w-0 xl:flex-1 xl:overflow-y-auto">
        <div className="flex max-w-3xl flex-col gap-6 px-4 py-6 md:px-8">
          <CaseTitle detail={detail} />
          <Standing detail={detail} />
          <Facts facts={facts.slice(0, HEADING_FACTS)} />
          <Tabs
            value={tab}
            onValueChange={(value: string) =>
              void navigate({
                to: ".",
                search: ({ tab: _tab, ...prev }) =>
                  value === "evidence" || value === "history" ? { ...prev, tab: value } : prev,
              })
            }
            className="gap-4"
          >
            <TabsList variant="line" className="-ml-1.5">
              <TabsTrigger value="requirements" className="max-md:h-11">
                Requirements
              </TabsTrigger>
              <TabsTrigger value="evidence" className="max-md:h-11">
                Evidence
                <span className="text-muted-foreground tabular-nums">{detail.evidence.length}</span>
              </TabsTrigger>
              <TabsTrigger value="history" className="max-md:h-11">
                History
              </TabsTrigger>
            </TabsList>
            <TabsContent value="requirements">
              <h2 className="sr-only">Requirements</h2>
              <RequirementList evaluation={evaluation} />
            </TabsContent>
            <TabsContent value="evidence">
              <h2 className="sr-only">Evidence</h2>
              {detail.evidence.length ? (
                <EvidenceList
                  items={detail.evidence}
                  requirements={evaluation.requirements}
                  added
                />
              ) : (
                <p className="text-sm text-muted-foreground">
                  Nothing has been added to this case yet.
                </p>
              )}
            </TabsContent>
            <TabsContent value="history">
              <h2 className="sr-only">History</h2>
              <Suspense fallback={<p className="text-sm text-muted-foreground">Loading</p>}>
                <HistoryList detail={detail} />
              </Suspense>
            </TabsContent>
          </Tabs>
        </div>
      </div>
      <div
        className={cn(
          "border-t px-4 py-6 md:px-8 xl:overflow-y-auto xl:border-t-0 xl:border-l xl:px-6",
          selected ? "xl:w-md" : "xl:w-80",
        )}
      >
        {selected ? (
          <RequirementDetail key={selected.id} detail={detail} requirement={selected} closable />
        ) : (
          <CaseRecord detail={detail} facts={facts.slice(HEADING_FACTS)} />
        )}
      </div>
    </div>
  );
}

function CaseTitle({ detail }: { detail: CaseDetail }) {
  return (
    <div className="flex flex-col gap-1">
      <p className="flex flex-wrap gap-x-2 text-sm text-muted-foreground">
        <span className="tabular-nums">Case {detail.case.number}</span>
        <span aria-hidden>·</span>
        <span>{detail.process_name}</span>
      </p>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h1 className="text-xl font-semibold tracking-tight text-balance wrap-anywhere">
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

function Facts({ facts }: { facts: Fact[] }) {
  if (!facts.length) return null;
  return (
    <dl className="grid grid-cols-2 gap-x-6 gap-y-3 text-sm @3xl:grid-cols-4">
      {facts.map((fact) => (
        <div key={fact.slug} className="flex min-w-0 flex-col gap-0.5">
          <dt className="text-xs text-muted-foreground">{fact.label}</dt>
          <dd className="wrap-anywhere">{fact.text}</dd>
        </div>
      ))}
    </dl>
  );
}

const stageMarks = {
  complete: <CircleCheckIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-success" />,
  active: <CircleDotIcon aria-hidden className="mt-0.5 size-4 shrink-0" />,
  not_entered: <CircleIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />,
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
          {facts.map((fact) => (
            <Detail key={fact.slug} term={fact.label}>
              {fact.text}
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
              <li key={milestone.id} title={milestone.explanation} className="flex gap-2">
                {milestone.reached ? stageMarks.complete : stageMarks.not_entered}
                <p>
                  {milestone.name}
                  <span className="sr-only">. {milestone.explanation}</span>
                </p>
              </li>
            ))}
          </ol>
        </Section>
      )}
    </div>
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
