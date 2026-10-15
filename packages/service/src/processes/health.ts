import { byCodeUnit, endOf, isPending, normalize } from "@ofrecord/engine";
import type {
  ProcessDefinition,
  RequirementStatus,
  ReturnAskAbout,
  Stage,
} from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/processes";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { documentLabel, keyOf } from "../checks/asks.ts";
import { definitionChecks } from "../checks/sources.ts";
import { invalid, notFound } from "../errors.ts";
import { implement } from "../registry/definition.ts";
import { one, type Tx } from "../session/index.ts";
import {
  asksFor,
  returnedBy,
  type ScanEntry,
  type ScanVersion,
  scanProcess,
  time,
} from "./history-scan.ts";
import {
  type CaseRun,
  type DraftCounts,
  decideSpans,
  draftCounts,
  hours,
  type KindOf,
  kindsOf,
  measuresOf,
  spread,
  type Window,
} from "./measures.ts";
import { resolveReferences } from "./references.ts";

/**
 * Process health (docs/assisted-submission.md, Process health): how long each Requirement takes to
 * satisfy and to decide, what is open and overdue, how often each is returned and for what, where
 * Cases wait, and the Process's measures now and over the weeks since `since` against as many
 * before, read from the history by `as_of` under the caller's row security, and pure after that.
 */
type Output = z.output<typeof contracts.getProcessHealth.output>;
type Health = Output["totals"];

/** What labels an ask, by what it is about. */
type LabelOf = (about: ReturnAskAbout) => string;

/** Four weeks: "What changed" by default compares them with the four before. */
const SINCE_MS = 28 * 24 * 3_600_000;

/** Statuses that drop an open span: it will never be satisfied as asked. */
const dropped = (s: RequirementStatus | undefined) =>
  s === "waived" || s === "withdrawn" || s === "not_applicable" || s === "vetoed" || s === "ended";

/**
 * A Requirement's spans on a Case, each from when it became open or awaiting reconfirmation with no
 * span open to when it became satisfied, and when the one still open last opened.
 */
function spansOf(entries: ScanEntry[], id: string) {
  const closed: number[] = [];
  let start: number | null = null;
  let opened: number | null = null;
  for (const e of entries) {
    const before = e.requirement_statuses_before[id];
    const after = e.requirement_statuses_after[id];
    if (after === undefined || after === before) continue;
    if (isPending(after)) {
      const at = e.detail.opened?.find((o) => o.requirement_id === id)?.at;
      opened = time(at ?? e.occurred_at);
      start ??= opened;
    } else if (after === "satisfied" && start !== null) {
      closed.push(time(e.occurred_at) - start);
      start = null;
    } else if (dropped(after)) start = null;
  }
  const now = entries.at(-1)?.requirement_statuses_after[id];
  const open = now !== undefined && isPending(now) ? opened : null;
  return { closed, open };
}

/** Each Requirement some Outcome returns, its default from `dependsOn` included, as the engine resolves it. */
const returnable = (definition: ProcessDefinition) =>
  [...normalize(definition).requirements.values()].flatMap((r) =>
    r.outcomes.flatMap((o) => o.returns),
  );

const aboutKey = (about: ReturnAskAbout) => ("other" in about ? "other" : keyOf(about));

/** The asks of a person's Returns of `id` that belong to it, counted by what each is about, the five most named. */
function topAsks(
  cases: CaseRun[],
  id: string,
  versions: Map<string, ScanVersion>,
  labelOf: LabelOf,
) {
  const counted = new Map<string, { about: ReturnAskAbout; label: string; count: number }>();
  for (const { entries } of cases)
    for (const e of entries.filter((x) => returnedBy(x, id)))
      for (const { about } of asksFor(e, id, versions)) {
        const key = aboutKey(about);
        const found = counted.get(key) ?? {
          about: "other" in about ? { other: true as const } : about,
          label: labelOf(about),
          count: 0,
        };
        counted.set(key, { ...found, count: found.count + 1 });
      }
  return [...counted.values()]
    .sort((a, b) => b.count - a.count || byCodeUnit(a.label, b.label))
    .slice(0, 5);
}

/** How often `id` was returned: of the Cases it was submitted on, those a person's Return reopened it on. */
function returnShare(
  cases: CaseRun[],
  id: string,
  versions: Map<string, ScanVersion>,
  labelOf: LabelOf,
) {
  const submitted = cases.filter((c) =>
    c.entries.some((e) => e.requirement_id === id && e.effect === "satisfies"),
  );
  const returned = submitted.filter((c) => c.entries.some((e) => returnedBy(e, id))).length;
  return {
    submitted: submitted.length,
    returned_at_least_once: returned,
    returned_share: submitted.length ? returned / submitted.length : null,
    top_asks: topAsks(submitted, id, versions, labelOf),
  };
}

/** A Requirement's deadline on a Case, as its history last recorded it. */
function deadlineOf(c: CaseRun, id: string): Date | undefined {
  const due = c.entries
    .flatMap((e) => e.detail.deadlines ?? [])
    .findLast((d) => d.requirement_id === id)?.due_at;
  return due ? new Date(due) : undefined;
}

/** One Requirement's figures over `cases`, as of `asOf`. */
function requirementHealth(
  cases: CaseRun[],
  id: string,
  at: {
    asOf: Date;
    name: string;
    returns: boolean;
    versions: Map<string, ScanVersion>;
    labelOf: LabelOf;
  },
) {
  const spans = cases.map((c) => ({ c, ...spansOf(c.entries, id) }));
  const satisfied = spans.flatMap((s) => s.closed.map(hours));
  const decided = cases.flatMap((c) =>
    c.spans.filter((s) => s.requirementId === id).map((s) => hours(s.ms)),
  );
  const open = spans.filter((s) => s.open !== null);
  const ages = open.map((o) => hours(at.asOf.getTime() - (o.open as number)));
  const overdue = open.filter(({ c }) => {
    const due = deadlineOf(c, id);
    return due !== undefined && due < at.asOf;
  });
  const none = { submitted: null, returned_at_least_once: null, returned_share: null };
  return {
    requirement_id: id,
    requirement_name: at.name,
    satisfied: satisfied.length,
    hours_to_satisfy: spread(satisfied),
    hours_to_decide: spread(decided),
    open: open.length,
    open_hours: { ...spread(ages), longest: ages.length ? Math.max(...ages) : null },
    overdue: overdue.length,
    returnable: at.returns,
    ...(at.returns ? returnShare(cases, id, at.versions, at.labelOf) : { ...none, top_asks: null }),
  };
}

/** Whether a Case waits in `stage` after its last entry: entered, not complete, and not ended by the engine's rule. */
function waitsIn(c: CaseRun, stage: Stage) {
  const reached = c.entries.at(-1)?.milestones_after ?? [];
  return (
    (!stage.entersWhen || reached.includes(stage.entersWhen)) &&
    !reached.includes(stage.completesAt) &&
    !endOf(c.entries.flatMap((e) => e.detail.changes))
  );
}

/** The figures of `cases`, over the Requirements and Stages of `definitions`, oldest first, the newest naming each. */
function healthOf(
  cases: CaseRun[],
  definitions: ProcessDefinition[],
  at: {
    asOf: Date;
    versions: Map<string, ScanVersion>;
    labelOf: LabelOf;
    kindOf: KindOf;
  },
  drafts: DraftCounts,
): Health {
  const returns = new Set(definitions.flatMap(returnable));
  const requirements = definitions.flatMap((d) => d.requirements.map((r) => [r.id, r] as const));
  const stages = definitions.flatMap((d) => (d.stages ?? []).map((s) => [s.id, s] as const));
  return {
    cases: cases.length,
    requirements: [...new Map(requirements).values()].map((r) =>
      requirementHealth(cases, r.id, { ...at, name: r.name, returns: returns.has(r.id) }),
    ),
    stages: [...new Map(stages).values()].map((s) => ({
      stage_id: s.id,
      stage_name: s.name,
      cases_waiting: cases.filter((c) => waitsIn(c, s)).length,
    })),
    measures: measuresOf(cases, drafts, {
      kindOf: at.kindOf,
      window: { from: -Infinity, to: at.asOf.getTime() },
    }),
  };
}

const caseIds = (cases: CaseRun[]) => cases.map((c) => c.entries[0]?.case_id as string);

/** The window from `since` to `asOf`, and as long a one just before, each with its measures. */
async function changedOf(
  tx: Tx,
  cases: CaseRun[],
  at: { kindOf: KindOf; since: Date; asOf: Date },
) {
  const since = at.since.getTime();
  const over = async (window: Window) => ({
    from: new Date(window.from).toISOString(),
    to: new Date(window.to).toISOString(),
    ...measuresOf(cases, await draftCounts(tx, caseIds(cases), window), {
      kindOf: at.kindOf,
      window,
    }),
  });
  return {
    since: at.since.toISOString(),
    before: await over({ from: 2 * since - at.asOf.getTime(), to: since }),
    after: await over({ from: since, to: at.asOf.getTime() }),
  };
}

export const getProcessHealth = implement(contracts.getProcessHealth, {
  scope: "project",
  async handler(ctx, input) {
    const process = await one<{ name: string; object_id: string }>(
      ctx.tx,
      sql`SELECT name, object_id FROM processes WHERE id = ${input.process_id} AND project_id = ${input.project_id}`,
    );
    if (!process) throw notFound("That process was not found.");
    const asOf = input.as_of ?? ctx.now;
    const since = input.since ?? new Date(asOf.getTime() - SINCE_MS);
    if (since >= asOf) throw invalid("Choose a since before as of.");
    const scan = await scanProcess(ctx.tx, {
      projectId: input.project_id,
      processId: input.process_id,
      asOf,
    });
    const cases: CaseRun[] = [...Map.groupBy(scan.entries, (e) => e.case_id).values()].map(
      (entries) => ({
        entries,
        version: scan.versions.get(entries.at(-1)?.process_version_id ?? "") as ScanVersion,
        spans: decideSpans(entries),
      }),
    );
    const kindOf = kindsOf(scan.versions);
    const oldestFirst = [...scan.versions.values()];
    const references = await resolveReferences(ctx.tx, {
      projectId: input.project_id,
      objectId: process.object_id,
      processId: input.process_id,
    });
    const intake = oldestFirst.at(-1)?.definition.intake;
    const checks = new Map(
      oldestFirst.flatMap((v) => definitionChecks(v.definition).map((c) => [c.id, c.name])),
    );
    const types = Object.fromEntries(references.documentTypes.map((t) => [t.slug, t.name]));
    const fields = references.formFields?.find((f) => f.slug === intake)?.fields ?? [];
    const labelOf: LabelOf = (about) =>
      "check" in about
        ? (checks.get(about.check) ?? about.check)
        : "document" in about
          ? documentLabel(about.document, about.role, types)
          : "field" in about
            ? (fields.find((f) => f.slug === about.field)?.label ?? about.field)
            : "Something else";
    const at = { asOf, versions: scan.versions, labelOf, kindOf };
    const whole: Window = { from: -Infinity, to: asOf.getTime() };
    const inUse = oldestFirst.filter((v) => cases.some((c) => c.version.id === v.id));
    const byVersion = [];
    for (const v of inUse) {
      const under = cases.filter((c) => c.version.id === v.id);
      byVersion.push({
        process_version_id: v.id,
        version_number: v.version_number,
        ...healthOf(under, [v.definition], at, await draftCounts(ctx.tx, caseIds(under), whole)),
      });
    }
    return {
      process_id: input.process_id,
      process_name: process.name,
      as_of: asOf.toISOString(),
      totals: healthOf(
        cases,
        inUse.map((v) => v.definition),
        at,
        await draftCounts(ctx.tx, caseIds(cases), whole),
      ),
      by_version: byVersion,
      changed: await changedOf(ctx.tx, cases, { kindOf, since, asOf }),
    };
  },
});
