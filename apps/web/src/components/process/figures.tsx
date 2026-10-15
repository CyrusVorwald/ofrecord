import { Collapsible, CollapsibleContent } from "@ofrecord/ui/components/collapsible";
import { useQuery } from "@tanstack/react-query";
import { DisclosureTrigger } from "@/components/disclosure-trigger";
import { Pending } from "@/components/error-message";
import { type Fact, Facts } from "@/components/facts";
import type { Output } from "@/lib/api";
import { ceilingLabels, formatHours, formatShare } from "@/lib/format";
import { checkAccuracy, processHealth } from "@/lib/tables";
import { Group } from "./definition-view";

type CheckFigures = Output<"get-check-accuracy">["checks"][number];
type Tally = CheckFigures["figures"];
type HealthRead = Output<"get-process-health">;
type Health = HealthRead["totals"];
type Window = HealthRead["changed"]["after"];
type Process = { projectId: string; processId: string };

/** A tally's rates, then its scores, with the returns that carried no asks beside them. */
const scores = (t: Tally): Fact[] => [
  ["Accuracy", formatShare(t.accuracy)],
  ["Agreement when clear", formatShare(t.agreement_when_clear)],
  ["Hits", t.hits],
  ["Misses", t.misses],
  ["False alarms", t.false_alarms],
  ["Not scored", t.not_scored],
  ["From the sample", t.from_sample],
  ["Returned without asks", t.submissions.returned_without_asks],
];

/**
 * One Check: its name, its setting now and its figures, the engine's sentence while it is proving,
 * and, when it ran under more than one version or model, its figures per each under a disclosure.
 */
function CheckRow({ check }: { check: CheckFigures }) {
  const parts = [
    ...check.by_version.map((v) => ({ name: `Version ${v.version_number}`, figures: v.figures })),
    ...check.by_model.map((m) => ({
      name: `${m.adapter}, ${[m.model_name, m.model_version].filter(Boolean).join(" ")}`,
      figures: m.figures,
    })),
  ];
  const setting: Fact = ["Setting", check.setting ? ceilingLabels[check.setting] : "Removed"];
  return (
    <li className="flex flex-col gap-2 py-3">
      <h3 className="text-sm font-medium">{check.check_name}</h3>
      <Facts facts={[setting, ...scores(check.figures)]} />
      {check.proving && <p className="text-sm text-muted-foreground">{check.proving}</p>}
      {(check.by_version.length > 1 || check.by_model.length > 1) && (
        <Collapsible className="flex flex-col gap-2">
          <DisclosureTrigger>By version and model</DisclosureTrigger>
          <CollapsibleContent className="flex flex-col gap-3">
            {parts.map((p) => (
              <section key={p.name} aria-label={p.name} className="flex flex-col gap-1">
                <h4 className="text-xs font-medium">{p.name}</h4>
                <Facts facts={scores(p.figures)} />
              </section>
            ))}
          </CollapsibleContent>
        </Collapsible>
      )}
    </li>
  );
}

/**
 * Each Check's figures from `get-check-accuracy`, read at now, under the sentence that says what
 * they count (docs/client-architecture.md, Checks (A), accuracy and health).
 */
export function CheckAccuracy({ projectId, processId }: Process) {
  const { data, error } = useQuery(checkAccuracy(projectId, processId));
  return (
    <Group
      level={2}
      title="Check accuracy"
      sentence="How often reviewers agreed with each check: a hit is a clear result that was accepted or a concern that was sent back; a miss a clear result sent back for the check; a false alarm a concern that was accepted."
    >
      {!data ? (
        <Pending error={error} what="check accuracy" />
      ) : data.checks.length ? (
        <ul aria-label="Checks" className="flex flex-col divide-y">
          {data.checks.map((c) => (
            <CheckRow key={c.check_id} check={c} />
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">No check has run on a case yet.</p>
      )}
    </Group>
  );
}

/** Each Requirement's hours, how many are open and overdue, and how often it was returned and for what. */
function RequirementRow({ r }: { r: Health["requirements"][number] }) {
  const { median, p90, longest } = r.open_hours;
  const returned =
    r.returned_share === null ? "None" : `${formatShare(r.returned_share)} of case requirements`;
  const facts: Fact[] = [
    [
      "Hours to satisfy, median and 90th",
      formatHours(r.hours_to_satisfy.median, r.hours_to_satisfy.p90),
    ],
    [
      "Hours to decide, median and 90th",
      formatHours(r.hours_to_decide.median, r.hours_to_decide.p90),
    ],
    ["Hours open, median, 90th, and longest", formatHours(median, p90, longest)],
    ["Open", r.open],
    ["Overdue", r.overdue],
    ...(r.returnable ? [["Returned after a submission", returned] as Fact] : []),
  ];
  return (
    <li className="flex flex-col gap-2 py-3">
      <h3 className="text-sm font-medium">{r.requirement_name}</h3>
      <Facts facts={facts} />
      {r.top_asks?.length ? (
        <section aria-label="Asked for most" className="flex flex-col gap-1 text-sm">
          <h4 className="text-xs text-muted-foreground">Asked for most</h4>
          <ul className="flex flex-col gap-0.5">
            {r.top_asks.map((a) => (
              <li key={a.label} className="flex items-baseline justify-between gap-3">
                <span className="text-pretty">{a.label}</span>
                <span className="text-muted-foreground tabular-nums">{a.count}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </li>
  );
}

/** Now, then what it was in the window before: "24 h, from 31 h", or "24 h, none before". */
const fromBefore = (now: string, before: string) =>
  before === "None" ? `${now}, none before` : `${now}, from ${before}`;
const draftsOf = (w: Window) =>
  new Intl.ListFormat("en").format(
    [w.drafts.sent_as_is, w.drafts.edited, w.drafts.discarded].map(String),
  );

/**
 * The process's measures over the last four weeks beside the four before (docs/assisted-submission.md,
 * Measures): each figure now, then what it was, plain, with no arrow or colour to read for it.
 */
function WhatChanged({ before, after }: { before: Window; after: Window }) {
  const facts: Fact[] = [
    ["Review and approval decisions", fromBefore(`${after.judgements}`, `${before.judgements}`)],
    [
      "Hours to decide, median",
      fromBefore(
        formatHours(after.hours_to_decide.median),
        formatHours(before.hours_to_decide.median),
      ),
    ],
    [
      "Hours to decide, 90th",
      fromBefore(formatHours(after.hours_to_decide.p90), formatHours(before.hours_to_decide.p90)),
    ],
    [
      "Cases returned",
      fromBefore(formatShare(after.returned_share), formatShare(before.returned_share)),
    ],
    [
      "Evidence opened before deciding",
      fromBefore(
        formatShare(after.opened_evidence_share),
        formatShare(before.opened_evidence_share),
      ),
    ],
    ["Decisions citing a page", fromBefore(`${after.citing_page}`, `${before.citing_page}`)],
    ["Drafts sent as is, edited, and discarded", fromBefore(draftsOf(after), draftsOf(before))],
  ];
  return (
    <section aria-labelledby="what-changed" className="flex flex-col gap-2">
      <h3 id="what-changed" className="text-sm font-medium">
        What changed in the last four weeks
      </h3>
      <Facts facts={facts} />
    </section>
  );
}

/**
 * The process's health from `get-process-health`, read at now: what changed in the last four
 * weeks, each requirement, then the stages.
 */
export function ProcessHealth({ projectId, processId }: Process) {
  const { data, error } = useQuery(processHealth(projectId, processId));
  const totals = data?.totals;
  return (
    <Group level={2} title="Process health">
      {data && totals?.cases ? (
        <WhatChanged before={data.changed.before} after={data.changed.after} />
      ) : null}
      {!totals ? (
        <Pending error={error} what="process health" />
      ) : totals.cases === 0 ? (
        <p className="text-sm text-muted-foreground">No case has started on this process yet.</p>
      ) : (
        <ul aria-label="Requirements" className="flex flex-col divide-y">
          {totals.requirements.map((r) => (
            <RequirementRow key={r.requirement_id} r={r} />
          ))}
        </ul>
      )}
      {totals?.cases && totals.stages.length ? (
        <section aria-label="Cases waiting" className="flex flex-col gap-1">
          <h3 className="text-sm font-medium">Cases waiting</h3>
          <Facts facts={totals.stages.map((s): Fact => [s.stage_name, s.cases_waiting])} />
        </section>
      ) : null}
    </Group>
  );
}
