import { timelinessWords } from "@ofrecord/schemas/query";
import { NoOneCanAct, Overdue } from "@/components/status";
import type { Output } from "@/lib/api";
import { formatAge, requirementStatusLabels } from "@/lib/format";

// The rows of the Requirements and Decisions lists (wave 7, CL-6): what the row is about leads,
// and its case follows at the end, quieter, so a case's title no longer leads row after row.

type RequirementItem = Output<"list-requirements">["items"][number];
type DecisionItem = Output<"list-decisions">["items"][number];

/**
 * What a screen reader hears of a Requirements row, its link's name: the requirement, its status,
 * whom it waits on in full, why no one can act where no one can (for whoever manages assignments),
 * and its case: "Budget review, Open, waiting on you and Sam Lee, on Case 12".
 */
export function requirementLabel(r: RequirementItem): string {
  const status =
    requirementStatusLabels[r.status as keyof typeof requirementStatusLabels] ?? r.status;
  return [
    r.requirement_name,
    status,
    ...(r.waiting_on ? [r.waiting_on] : []),
    ...(r.no_one_able_reason ? [r.no_one_able_reason.replace(/\.$/, "")] : []),
    `on Case ${r.case_number}`,
  ].join(", ");
}

/**
 * "Budget review · Open · Overdue · Finance role · opened 3d", then, quieter at the end, "Case 12
 * Harbor Office Supply": the requirement leads, with its status, so one not started does not read
 * as open, and the case it is on follows (CL-6).
 */
export function RequirementLine({ requirement: r }: { requirement: RequirementItem }) {
  const open = r.status === "open" || r.status === "needs_reconfirmation";
  // How it stands against its due time, while open or once decided; an ended case's says nothing.
  const timely = open || r.timeliness === "on_time" || r.timeliness === "late";
  const overdue = open && r.timeliness === "overdue";
  const parts = [
    requirementStatusLabels[r.status as keyof typeof requirementStatusLabels] ?? r.status,
    ...(timely && !overdue ? [timelinessWords[r.timeliness]] : []),
    ...(r.waiting_on_short ? [r.waiting_on_short] : []),
    ...(r.closed_at
      ? [`closed ${formatAge(r.closed_at)}`]
      : r.opened_at
        ? [`opened ${formatAge(r.opened_at)}`]
        : []),
  ];
  return (
    <>
      <span className="min-w-0 truncate font-medium md:max-w-80 md:shrink-0">
        {r.requirement_name}
      </span>
      <span className="flex min-w-0 items-baseline gap-x-2 text-muted-foreground">
        {overdue && <Overdue />}
        {r.no_one_able_reason && <NoOneCanAct />}
        <span className="truncate">{parts.join(" · ")}</span>
      </span>
      <OnCase number={r.case_number} title={r.case_title} />
    </>
  );
}

/**
 * "Budget review · Approve by Rowan Reviewer · 2d · opened 2 of 3 evidence · draft edited" (design
 * 4.5), then, quieter at the end, "Case 1042 Quote approval".
 */
export function DecisionLine({ decision: d }: { decision: DecisionItem }) {
  const parts = [
    `${d.outcome} by ${d.decided_by.name}${d.on_behalf_of ? ` for ${d.on_behalf_of.name}` : ""}`,
    formatAge(d.decided_at),
    d.evidence_named
      ? `opened ${d.evidence_opened} of ${d.evidence_named} evidence`
      : "no evidence named",
    ...(d.draft ? [d.draft === "sent_edited" ? "draft edited" : "draft sent as is"] : []),
    ...(d.how_identified === "agent" ? ["by an agent"] : []),
  ];
  return (
    <>
      <span className="min-w-0 truncate font-medium md:max-w-80 md:shrink-0">
        {d.requirement_name}
      </span>
      <span className="min-w-0 truncate text-muted-foreground">{parts.join(" · ")}</span>
      <OnCase number={d.case_number} title={d.case_title} />
    </>
  );
}

/** The case a row is on, at its end: "Case 12 Harbor Office Supply". */
function OnCase({ number, title }: { number: number; title: string }) {
  return (
    <span className="ml-auto flex min-w-0 shrink items-baseline gap-2 text-muted-foreground max-md:ml-0 max-md:w-full">
      <span className="shrink-0 tabular-nums">Case {number}</span>
      <span className="truncate">{title}</span>
    </span>
  );
}
