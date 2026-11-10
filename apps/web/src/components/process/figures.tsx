import { Collapsible, CollapsibleContent } from "@ofrecord/ui/components/collapsible";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { DisclosureTrigger } from "@/components/disclosure-trigger";
import { Pending } from "@/components/error-message";
import { type Fact, Facts } from "@/components/facts";
import { textLink } from "@/components/tab-link";
import type { Output } from "@/lib/api";
import { ceilingLabels, formatHours, formatShare } from "@/lib/format";
import { useHeld } from "@/lib/pending";
import { checkAccuracy, processHealth } from "@/lib/tables";
import { Group } from "./definition-view";

type CheckFigures = Output<"get-check-accuracy">["checks"][number];
type Tally = CheckFigures["figures"];
type Health = Output<"get-process-health">["totals"];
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
      name: `${m.adapter}, ${[m.model?.name, m.model?.version].filter(Boolean).join(" ")}`,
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
 * they count (docs/client/checks.md, Checks, accuracy and health).
 */
export function CheckAccuracy({ projectId, processId }: Process) {
  const { data: read, error } = useQuery(checkAccuracy(projectId, processId));
  const data = useHeld(read);
  return (
    <Group
      level={2}
      title="Check accuracy"
      sentence="How often reviewers agreed with each check: a hit is a clear result that was accepted or a concern that was sent back; a miss a clear result sent back for the check; a false alarm a concern that was accepted."
    >
      {!data ? (
        <Pending error={error} what="check accuracy" lines={3} />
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
    r.returned_share === null ? "None" : `${formatShare(r.returned_share)} of case steps`;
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

/**
 * The process's health from `get-process-health`, read at now: each requirement, then the stages,
 * each stage's count a link to the cases waiting in it, which the case list filters by.
 */
export function ProcessHealth({
  projectId,
  processId,
  projectSlug,
}: Process & { projectSlug?: string }) {
  const { data, error } = useQuery(processHealth(projectId, processId));
  const totals = useHeld(data?.totals);
  return (
    <Group level={2} title="Process health">
      {!totals ? (
        <Pending error={error} what="process health" lines={3} />
      ) : totals.cases === 0 ? (
        <p className="text-sm text-muted-foreground">No case has started on this process yet.</p>
      ) : (
        <ul aria-label="Steps" className="flex flex-col divide-y">
          {totals.requirements.map((r) => (
            <RequirementRow key={r.requirement_id} r={r} />
          ))}
        </ul>
      )}
      {totals?.cases && totals.stages.length ? (
        <section aria-label="Cases waiting" className="flex flex-col gap-1">
          <h3 className="text-sm font-medium">Cases waiting</h3>
          <Facts
            facts={totals.stages.map(
              (s): Fact => [
                s.stage_name,
                projectSlug && s.cases_waiting > 0 ? (
                  <Link
                    key={s.stage_id}
                    to="/projects/$projectSlug/cases"
                    params={{ projectSlug }}
                    search={{ process_id: processId, stage_id: s.stage_id }}
                    className={textLink}
                  >
                    {s.cases_waiting}
                  </Link>
                ) : (
                  s.cases_waiting
                ),
              ],
            )}
          />
        </section>
      ) : null}
    </Group>
  );
}
