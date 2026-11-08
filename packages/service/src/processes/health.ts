import {
  addMeasures,
  type CaseRun,
  coverageNote,
  type DraftFate,
  hours,
  type KindOf,
  kindsOf,
  type MeasureTally,
  measuresFrom,
  measureTally,
  normalize,
  returnedBy,
  runsOf,
  type ScanVersion,
  satisfySpans,
  spread,
  type Window,
} from "@ofrecord/engine";
import type { ProcessDefinition, ReturnAskAbout, Stage } from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/processes";
import { byCodeUnit } from "@ofrecord/schemas/order";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { documentLabel, keyOf } from "../checks/asks.ts";
import { definitionChecks } from "../checks/sources.ts";
import { invalid, notFound } from "../errors.ts";
import { implement } from "../registry/definition.ts";
import { one, rows, type Tx } from "../session/index.ts";
import { asksFor, processVersions, scanProcess } from "./history-scan.ts";
import { draftFates } from "./measures.ts";
import { resolveDocumentReferences } from "./references.ts";

/** Whose Decisions the measures judge. */
const JUDGED = "Decisions by people on review and approval steps.";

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

/** Each Requirement some Outcome returns, its default from `dependsOn` included, as the engine resolves it. */
const returnable = (definition: ProcessDefinition) =>
  [...normalize(definition).requirements.values()].flatMap((r) =>
    r.outcomes.flatMap((o) => o.returns),
  );

const aboutKey = (about: ReturnAskAbout) => ("other" in about ? "other" : keyOf(about));

/** What a Return's asks of a Requirement count, by what each is about. */
type Asks = Map<string, { about: ReturnAskAbout; label: string; count: number }>;

/**
 * What one Requirement's figures are made of over the Cases read so far: the hours behind each
 * spread, and the counts, so a page of Cases adds to the pages before it (quality service H-13).
 */
interface RequirementTally {
  satisfied: number[];
  decided: number[];
  ages: number[];
  overdue: number;
  /** Of the Cases it was submitted on, those a person's Return reopened it on, and their asks. */
  submitted: number;
  returned: number;
  asks: Asks;
}

/** A Requirement's deadline on a Case, as its history last recorded it. */
function deadlineOf(c: CaseRun, id: string): Date | undefined {
  const due = c.entries
    .flatMap((e) => e.detail.deadlines ?? [])
    .findLast((d) => d.requirement_id === id)?.due_at;
  return due ? new Date(due) : undefined;
}

/** One page's tally of Requirement `id` over `cases`, as of `asOf`. */
function requirementTally(
  cases: CaseRun[],
  id: string,
  at: { asOf: Date; versions: Map<string, ScanVersion>; labelOf: LabelOf },
): RequirementTally {
  const spans = cases.map((c) => ({ c, ...satisfySpans(c.entries, id) }));
  const open = spans.filter((s) => s.open !== null);
  const submitted = cases.filter((c) =>
    c.entries.some((e) => e.requirement_id === id && e.effect === "satisfies"),
  );
  const asks: Asks = new Map();
  for (const { entries } of submitted)
    for (const e of entries.filter((x) => returnedBy(x, id)))
      for (const { about } of asksFor(e, id, at.versions)) {
        const key = aboutKey(about);
        const found = asks.get(key) ?? {
          about: "other" in about ? { other: true as const } : about,
          label: at.labelOf(about),
          count: 0,
        };
        asks.set(key, { ...found, count: found.count + 1 });
      }
  return {
    satisfied: spans.flatMap((s) => s.closed.map(hours)),
    decided: cases.flatMap((c) =>
      c.spans.filter((s) => s.requirementId === id).map((s) => hours(s.ms)),
    ),
    ages: open.map((o) => hours(at.asOf.getTime() - (o.open as number))),
    overdue: open.filter(({ c }) => {
      const due = deadlineOf(c, id);
      return due !== undefined && due < at.asOf;
    }).length,
    submitted: submitted.length,
    returned: submitted.filter((c) => c.entries.some((e) => returnedBy(e, id))).length,
    asks,
  };
}

/** A Requirement's tally over no Cases. */
const NONE: RequirementTally = {
  satisfied: [],
  decided: [],
  ages: [],
  overdue: 0,
  submitted: 0,
  returned: 0,
  asks: new Map(),
};

/** Two Requirement tallies as one, the asks counted in the order first named. */
function addRequirement(a: RequirementTally, b: RequirementTally): RequirementTally {
  const asks: Asks = new Map(a.asks);
  for (const [key, ask] of b.asks) {
    const found = asks.get(key);
    asks.set(key, found ? { ...found, count: found.count + ask.count } : ask);
  }
  return {
    satisfied: [...a.satisfied, ...b.satisfied],
    decided: [...a.decided, ...b.decided],
    ages: [...a.ages, ...b.ages],
    overdue: a.overdue + b.overdue,
    submitted: a.submitted + b.submitted,
    returned: a.returned + b.returned,
    asks,
  };
}

/** One Requirement's figures from its tally; how often it was returned only where some Outcome returns it. */
function requirementHealth(t: RequirementTally, id: string, name: string, returns: boolean) {
  const none = { submitted: null, returned_at_least_once: null, returned_share: null };
  const topAsks = [...t.asks.values()]
    .sort((a, b) => b.count - a.count || byCodeUnit(a.label, b.label))
    .slice(0, 5);
  return {
    requirement_id: id,
    requirement_name: name,
    satisfied: t.satisfied.length,
    hours_to_satisfy: spread(t.satisfied),
    hours_to_decide: spread(t.decided),
    open: t.ages.length,
    open_hours: {
      ...spread(t.ages),
      longest: t.ages.length ? t.ages.reduce((m, x) => Math.max(m, x)) : null,
    },
    overdue: t.overdue,
    returnable: returns,
    ...(returns
      ? {
          submitted: t.submitted,
          returned_at_least_once: t.returned,
          returned_share: t.submitted ? t.returned / t.submitted : null,
          top_asks: topAsks,
        }
      : { ...none, top_asks: null }),
  };
}

/** Whether a Case waits in `stage` after its last entry: active there, as the engine stored it. */
const waitsIn = (c: CaseRun, stage: Stage) =>
  c.entries.at(-1)?.stages_after.includes(stage.id) ?? false;

/**
 * What one set of Cases' health is made of over the pages read so far: how many, each
 * Requirement's tally, the Cases waiting in each Stage by each version's Stage of that id (the
 * newest version in use, which names it, is known only once every page is read), and the measures.
 */
interface HealthTally {
  cases: number;
  requirements: Map<string, RequirementTally>;
  /** By Stage id, then by the id of the version whose Stage it is. */
  stages: Map<string, Map<string, number>>;
  measures: MeasureTally;
}

/** One page's tally of `cases`, over the Requirements and Stages of `versions`. */
function healthTally(
  cases: CaseRun[],
  versions: ScanVersion[],
  at: { asOf: Date; versions: Map<string, ScanVersion>; labelOf: LabelOf; kindOf: KindOf },
  fates: DraftFate[],
): HealthTally {
  const ids = new Set(versions.flatMap((v) => v.definition.requirements.map((r) => r.id)));
  const stages = new Map<string, Map<string, number>>();
  for (const v of versions)
    for (const stage of v.definition.stages ?? [])
      stages.set(
        stage.id,
        new Map(stages.get(stage.id)).set(v.id, cases.filter((c) => waitsIn(c, stage)).length),
      );
  return {
    cases: cases.length,
    requirements: new Map([...ids].map((id) => [id, requirementTally(cases, id, at)])),
    stages,
    measures: measureTally(cases, fatesOn(cases, fates), {
      kindOf: at.kindOf,
      window: { from: -Infinity, to: at.asOf.getTime() },
    }),
  };
}

/** Two tallies as one, as if their Cases were read together. */
function addHealth(a: HealthTally, b: HealthTally): HealthTally {
  const requirements = new Map(a.requirements);
  for (const [id, t] of b.requirements) {
    const found = requirements.get(id);
    requirements.set(id, found ? addRequirement(found, t) : t);
  }
  const stages = new Map(a.stages);
  for (const [id, counts] of b.stages) {
    const sum = new Map(stages.get(id));
    for (const [version, n] of counts) sum.set(version, (sum.get(version) ?? 0) + n);
    stages.set(id, sum);
  }
  return {
    cases: a.cases + b.cases,
    requirements,
    stages,
    measures: addMeasures(a.measures, b.measures),
  };
}

/** The figures a tally makes over the Requirements and Stages of `inUse`, oldest first, the newest naming each. */
function healthOf(t: HealthTally, inUse: ScanVersion[]): Health {
  const definitions = inUse.map((v) => v.definition);
  const returns = new Set(definitions.flatMap(returnable));
  const requirements = definitions.flatMap((d) => d.requirements.map((r) => [r.id, r] as const));
  const stages = inUse.flatMap((v) =>
    (v.definition.stages ?? []).map((s) => [s.id, { version: v.id, name: s.name }] as const),
  );
  return {
    cases: t.cases,
    requirements: [...new Map(requirements).values()].map((r) =>
      requirementHealth(t.requirements.get(r.id) ?? NONE, r.id, r.name, returns.has(r.id)),
    ),
    stages: [...new Map(stages)].map(([id, { version, name }]) => ({
      stage_id: id,
      stage_name: name,
      cases_waiting: t.stages.get(id)?.get(version) ?? 0,
    })),
    measures: measuresFrom(t.measures),
  };
}

const caseIds = (cases: CaseRun[]) => cases.map((c) => c.entries[0]?.case_id as string);

/** The Drafts on `cases`. */
const fatesOn = (cases: CaseRun[], fates: DraftFate[]) => {
  const ids = new Set(caseIds(cases));
  return fates.filter((f) => ids.has(f.case_id));
};

/** The first instant an input takes (`instantOf`), and so the earliest a window may start. */
const YEAR_ONE = Date.parse("0001-01-01T00:00:00Z");

/**
 * The windows "What changed" compares: from `since` to `asOf`, and as long a one just before, cut at
 * year 1, the bound every instant an input takes is held to, since an answer's instant cannot be
 * earlier (diff review 4).
 */
const windowsOf = (since: Date, asOf: Date) => ({
  before: { from: Math.max(YEAR_ONE, 2 * since.getTime() - asOf.getTime()), to: since.getTime() },
  after: { from: since.getTime(), to: asOf.getTime() },
});

/** The window and its measures, as "What changed" says each. */
const changedIn = (window: Window, t: MeasureTally) => ({
  from: new Date(window.from).toISOString(),
  to: new Date(window.to).toISOString(),
  ...measuresFrom(t),
});

/**
 * How many Cases each scan reads, as checks/accuracy.ts pages the same scan, so a Process's whole
 * history is never held at once: each page is reduced to its tally before the next is read.
 */
const CASES_PER_SCAN = 60;

/** What labels each ask: a Check by its name, a document by its type, a field by its label. */
async function askLabels(
  tx: Tx,
  at: { projectId: string },
  oldestFirst: ScanVersion[],
): Promise<LabelOf> {
  const references = await resolveDocumentReferences(tx, at);
  const intake = oldestFirst.at(-1)?.definition.intake;
  const checks = new Map(
    oldestFirst.flatMap((v) => definitionChecks(v.definition).map((c) => [c.id, c.name])),
  );
  const types = Object.fromEntries(references.documentTypes.map((t) => [t.slug, t.name]));
  const fields = references.formFields?.find((f) => f.slug === intake)?.fields ?? [];
  return (about) =>
    "check" in about
      ? (checks.get(about.check) ?? about.check)
      : "document" in about
        ? documentLabel(about.document, about.role, types)
        : "field" in about
          ? (fields.find((f) => f.slug === about.field)?.label ?? about.field)
          : "Something else";
}

/**
 * Every page's tallies added: the totals, each version's, and each window's measures. The Cases
 * are those the scan reads, in its order, under the caller's row security, `casesPerScan` at a time.
 */
async function tallies(
  tx: Tx,
  input: { project_id: string; process_id: string },
  at: { asOf: Date; versions: Map<string, ScanVersion>; labelOf: LabelOf; kindOf: KindOf },
  windows: { before: Window; after: Window },
  casesPerScan: number,
) {
  const oldestFirst = [...at.versions.values()];
  const all = await rows<{ id: string }>(
    tx,
    sql`SELECT c.id FROM cases c
         WHERE c.process_id = ${input.process_id} AND c.project_id = ${input.project_id}
           AND EXISTS (SELECT 1 FROM case_history h WHERE h.case_id = c.id AND h.occurred_at <= ${at.asOf})
         ORDER BY c.id`,
  );
  const measured = (cases: CaseRun[], fates: DraftFate[], window: Window) =>
    measureTally(cases, fates, { kindOf: at.kindOf, window });
  let totals = healthTally([], oldestFirst, at, []);
  let before = measured([], [], windows.before);
  let after = measured([], [], windows.after);
  const byVersion = new Map<string, HealthTally>();
  for (let from = 0; from < all.length; from += casesPerScan) {
    const caseIdsOf = all.slice(from, from + casesPerScan).map((r) => r.id);
    const scan = await scanProcess(tx, {
      projectId: input.project_id,
      processId: input.process_id,
      asOf: at.asOf,
      caseIds: caseIdsOf,
      versions: at.versions,
    });
    const cases = runsOf(scan);
    const fates = await draftFates(tx, caseIds(cases), at.asOf);
    totals = addHealth(totals, healthTally(cases, oldestFirst, at, fates));
    for (const v of oldestFirst) {
      const on = cases.filter((c) => c.version.id === v.id);
      const page = healthTally(on, [v], at, fates);
      const found = byVersion.get(v.id);
      if (on.length) byVersion.set(v.id, found ? addHealth(found, page) : page);
    }
    before = addMeasures(before, measured(cases, fates, windows.before));
    after = addMeasures(after, measured(cases, fates, windows.after));
  }
  return { totals, byVersion, before, after };
}

/**
 * Process health as `get-process-health` answers it, reading the Process's Cases `casesPerScan` at a
 * time (quality service H-13); the page size is an argument only so a test can split a few Cases.
 */
export async function processHealth(
  ctx: { tx: Tx; now: Date },
  input: z.output<typeof contracts.getProcessHealth.input>,
  casesPerScan = CASES_PER_SCAN,
): Promise<Output> {
  const process = await one<{ name: string }>(
    ctx.tx,
    sql`SELECT name FROM processes WHERE id = ${input.process_id} AND project_id = ${input.project_id}`,
  );
  if (!process) throw notFound("That process was not found.");
  const asOf = input.as_of ?? ctx.now;
  const since = input.since ?? new Date(asOf.getTime() - SINCE_MS);
  if (since >= asOf) throw invalid("Choose a since before as of.");
  const versions = await processVersions(ctx.tx, input.process_id);
  const oldestFirst = [...versions.values()];
  const labelOf = await askLabels(ctx.tx, { projectId: input.project_id }, oldestFirst);
  const windows = windowsOf(since, asOf);
  const at = { asOf, versions, labelOf, kindOf: kindsOf(versions) };
  const { totals, byVersion, before, after } = await tallies(
    ctx.tx,
    input,
    at,
    windows,
    casesPerScan,
  );
  const inUse = oldestFirst.filter((v) => byVersion.has(v.id));
  return {
    process_id: input.process_id,
    process_name: process.name,
    as_of: asOf.toISOString(),
    // The one coverage sentence every case query answer carries (Insights words it the same).
    coverage: `${coverageNote({ subject: "cases", counted: totals.cases, asOf })} ${JUDGED}`,
    totals: healthOf(totals, inUse),
    by_version: inUse.map((v) => ({
      process_version_id: v.id,
      version_number: v.version_number,
      ...healthOf(byVersion.get(v.id) as HealthTally, [v]),
    })),
    changed: {
      since: since.toISOString(),
      before: changedIn(windows.before, before),
      after: changedIn(windows.after, after),
    },
  };
}

export const getProcessHealth = implement(contracts.getProcessHealth, {
  scope: "project",
  handler: (ctx, input) => processHealth(ctx, input),
});
