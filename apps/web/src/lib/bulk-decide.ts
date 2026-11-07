import type { CaseDetail, RequirementEvaluation } from "@ofrecord/schemas";
import { shownConcerns } from "@ofrecord/schemas/concerns";
import type { DecideItem, DecideStatus } from "./bulk";
import type { Body } from "./command";
import { grouped, noun } from "./format";

// Deciding on many cases at once (docs/client/lists.md, Selection and bulk actions): which
// rows one panel may decide on, the Outcomes they share, and what it says once done. Each decision
// is still its own, previewed, confirmed, and attributed (product principle 4).

/** A row the reader selected to decide on: its case, the requirement, and what the panel shows. */
export interface BulkRow {
  id: string;
  projectId: string;
  caseId: string;
  caseNumber: number;
  title: string;
  /** The requirement it decides on; undefined where the row names none, as a case waiting on two. */
  requirementId: string | undefined;
  requirementName: string | undefined;
  /** The delegator whose row it is, decided for only one at a time (2). */
  onBehalfOf: string | null;
  /** The case's lead fact, its amount on a purchase. */
  fact: { label: string; text: string } | undefined;
}

type Outcome = RequirementEvaluation["outcomes"][number];

/**
 * Whether a row may be decided on with the others, and on what, with how many Checks found a
 * concern on it; else why not.
 */
export type Judged =
  | {
      ok: true;
      requirement: RequirementEvaluation;
      outcomes: Outcome[];
      /** The check runs whose concerns it was judged beside, which its decision names. */
      concerns: string[];
    }
  | { ok: false; reason: string };

/**
 * The check runs whose concerns the case shows, counted as the emailed page and the decide notice
 * count them (`shownConcerns`): on its current files and every step's own runs, each run once.
 */
export const concernsOf = (detail: CaseDetail): string[] =>
  shownConcerns(detail.evidence, detail.requirement_checks).map((c) => c.check_run_id);

/**
 * The rows the panel decides on, split as Ramp splits "ready to approve" from "needs review": those
 * no Check found a concern on, and those it did, which go only when the reader includes each.
 */
export function readiness<T extends { concerns: readonly string[] }>(judged: readonly T[]) {
  return {
    ready: judged.filter((j) => j.concerns.length === 0),
    flagged: judged.filter((j) => j.concerns.length > 0),
  };
}

/** Outcomes the panel never offers: a veto, and one that sets a condition, which needs its own text. */
const alone = new Set<string>(["vetoes", "satisfies_with_condition"]);
/** The Outcomes in the order a decision's row shows them: satisfying, Return, then the negative. */
const order: Record<string, number> = { satisfies: 0, returns: 1, rejects: 2 };

/**
 * Whether `row` may be decided on in the panel, by its case as read: only the reader's own
 * decision on a requirement still waiting on them, not one for a delegator, and not one that may
 * veto, each said why; `nameOf` names a delegator.
 */
export function judge(
  row: BulkRow,
  detail: CaseDetail | undefined,
  nameOf: (id: string) => string | null,
): Judged | undefined {
  const name = `Case ${row.caseNumber}`;
  if (row.requirementId === undefined)
    return {
      ok: false,
      reason: `${name} waits on you for more than one decision. Open it to decide.`,
    };
  if (row.onBehalfOf)
    return {
      ok: false,
      reason: `${name} is for ${nameOf(row.onBehalfOf) ?? "someone else"}. Decide for them one case at a time.`,
    };
  if (!detail) return undefined;
  const { evaluation } = detail;
  const requirement = evaluation.requirements.find((r) => r.id === row.requirementId);
  const decide = evaluation.actions.filter(
    (a) => a.command === "decide" && a.requirementId === row.requirementId,
  );
  const own = decide.find((a) => a.onBehalfOf === undefined);
  if (!requirement || !own) {
    const delegated = decide.find((a) => a.onBehalfOf !== undefined)?.onBehalfOf;
    return delegated
      ? {
          ok: false,
          reason: `${name} is for ${nameOf(delegated) ?? "someone else"}. Decide for them one case at a time.`,
        }
      : { ok: false, reason: `${name} does not wait on you.` };
  }
  const allowed = requirement.outcomes.filter((o) => own.outcomes?.includes(o.name));
  if (requirement.vetoedBy || allowed.some((o) => o.effect === "vetoes"))
    return { ok: false, reason: `${name} may be vetoed. Decide on it on its own.` };
  return {
    ok: true,
    requirement,
    outcomes: allowed.filter((o) => !alone.has(o.effect)),
    concerns: concernsOf(detail),
  };
}

/**
 * The Outcomes every row offers, by name, in the order a decision shows them; none when the rows
 * offer different ones.
 */
export function commonOutcomes(judged: readonly Judged[]): Outcome[] {
  const offered = judged.flatMap((j) => (j.ok ? [j.outcomes] : []));
  const [first, ...rest] = offered;
  if (!first) return [];
  return first
    .filter((o) => rest.every((outcomes) => outcomes.some((other) => other.name === o.name)))
    .sort((a, b) => (order[a.effect] ?? 3) - (order[b.effect] ?? 3));
}

/** Whether `outcome` needs a reason on any of the rows. */
export const needsReason = (judged: readonly Judged[], outcome: string) =>
  judged.some((j) => j.ok && j.outcomes.some((o) => o.name === outcome && o.rationaleRequired));

/**
 * What the panel says once every decision has answered: "Chose Approve on 6. 1 needs a look.", the
 * Outcome's name as its author gave it.
 */
export function decidedSentence(outcome: string, statuses: readonly DecideStatus[]): string {
  const done = statuses.filter((s) => s.state === "done").length;
  const refused = statuses.filter((s) => s.state === "refused").length;
  const parts = [
    done > 0 ? `Chose ${outcome} on ${grouped(done)}.` : "",
    refused > 0 ? `${grouped(refused)} ${noun(refused, "needs", "need")} a look.` : "",
  ];
  return parts.filter(Boolean).join(" ");
}

/** How a row whose case the panel never read stands: not sent, with no version to send it against. */
const unread: DecideStatus = {
  state: "refused",
  message: "Not sent: its case could not be read. Open it to decide.",
  changes: [],
  conflict: false,
};

/**
 * The decisions sent of the rows shown: one for each whose case is read, against the version the
 * reader saw; a row with none is marked refused with why, never dropped in silence.
 */
export function decisionsOf(
  rows: readonly BulkRow[],
  detailOf: (row: BulkRow) => Pick<CaseDetail, "case"> | undefined,
  bodyOf: (row: BulkRow) => Body<"decide">,
): { items: DecideItem[]; unsent: Map<string, DecideStatus> } {
  const items: DecideItem[] = [];
  const unsent = new Map<string, DecideStatus>();
  for (const row of rows) {
    const detail = detailOf(row);
    if (!detail) unsent.set(row.id, unread);
    else
      items.push({
        id: row.id,
        projectId: row.projectId,
        caseId: row.caseId,
        body: bodyOf(row),
        version: detail.case.version,
      });
  }
  return { items, unsent };
}
