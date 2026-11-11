import { z } from "zod";
import { identificationMethodEnum } from "../actors.ts";
import { filterFor, QueryCoverage, QueryFilter } from "../case-query.ts";
import { PermissionBasis } from "../drafts.ts";
import { Channel } from "../history.ts";
import { answeredInstant, instant, optionalInstant, rowId } from "../inputs.ts";
import {
  chartKinds,
  defaultPercentiles,
  insightBuckets,
  insightMeasures,
  insightPercentiles,
} from "../insights.ts";
import { permissionNames } from "../lists.ts";
import { page, pageInput } from "../pagination.ts";
import { querySubjects, timelinessValues } from "../query.ts";
import { contract } from "../registry.ts";
import { InsightSetting } from "../views.ts";
import { caseListFilter } from "./cases.ts";

/**
 * Insights, the Decisions list, and Query runs (docs/api-surface.md, Insights; wave 6, slice V2): a
 * reading of the rows a list's case query keeps, computed by the server and cached by a hash that
 * names who may see it; the Decisions a drill lands on; and the stored, replayable run behind a
 * number that leaves the screen.
 */

/** A percentile a query string carries as its digits. */
const percentileValue = z.coerce
  .number<number | string>()
  .refine((p) => (insightPercentiles as readonly number[]).includes(p), {
    error: "Choose the 25th, 50th, 75th, 90th, or 95th percentile.",
  });

/** A stage of the Project's processes, by id. */
const stageId = z.string().min(1).max(100);

/** A reading of the list (design 3.6, `InsightSpec`): measure, slice, segment, bucket, percentiles, window. */
const {
  display: _display,
  percentiles: _percentiles,
  log: _log,
  ...reading
} = InsightSetting.shape;
const insightSpec = {
  ...reading,
  /** The percentiles a duration reads, as a query string carries them; the median and the 90th unless named. */
  percentiles: z
    .union([percentileValue, z.array(percentileValue).min(1).max(5)])
    .transform((p) => [...new Set(Array.isArray(p) ? p : [p])].sort((a, b) => a - b))
    .optional(),
  /** Only rows dated after this instant: a duration by the event that ends it, a count by its own date. */
  since: optionalInstant,
  /** The stages time in stage reads, as a query string carries one or several (CMP-9). */
  stages: z
    .union([stageId, z.array(stageId).min(1).max(50)])
    .transform((s) => [...new Set(Array.isArray(s) ? s : [s])])
    .optional(),
};

/**
 * A drill: a filter over the measure's subject, whose fields the service checks once it knows the
 * measure; as a query string carries it, its JSON text.
 */
const drillFilter = z.union([
  QueryFilter,
  z
    .string()
    .max(8000)
    .transform((text, ctx) => {
      try {
        return JSON.parse(text) as unknown;
      } catch {
        ctx.addIssue({ code: "custom", message: "Send the drill as JSON.", continue: false });
        return z.NEVER;
      }
    })
    .pipe(QueryFilter),
]);

/** The list's filter, its instant, and the reading: what an Insight and a Query run hold. */
export const insightQuery = z.strictObject({
  project_id: rowId,
  ...caseListFilter.shape,
  as_of: optionalInstant,
  ...insightSpec,
  /** A drill (design 3.6): a filter over the measure's subject, joined with AND, such as a slice's value. */
  drill: drillFilter.optional(),
});

const Named = z.object({ key: z.string(), name: z.string() });

const PercentileValue = z.object({ p: z.int(), value: z.number().nullable() });

const InsightGroup = Named.extend({
  count: z.int(),
  /**
   * A mark's drill (Linear's `computeFilters`), the engine's `markDrill`: the filter over the
   * measure's subject that, joined with AND to the reading's own, keeps exactly this mark's rows.
   */
  drill: QueryFilter,
  segments: z.array(Named.extend({ count: z.int(), drill: QueryFilter })),
  /** For a duration: each percentile's hours. */
  percentiles: z.array(PercentileValue),
  /** How many rows lie at or under each percentile, and over the highest. */
  under: z.array(z.object({ p: z.int(), count: z.int() })),
  over: z.int(),
});

/** One row behind the reading: its Case, its groups, its segment, and its hours for a duration. */
const InsightPoint = z.object({
  id: z.string(),
  case_id: z.string(),
  case_number: z.int(),
  case_title: z.string(),
  /** The Requirement it is about, for a Requirement or a Decision. */
  requirement: z.string().nullable(),
  groups: z.array(z.string()),
  segment: z.string().nullable(),
  value: z.number().nullable(),
  /** When it is dated: decided, opened, resolved, or started. */
  at: answeredInstant,
});

export const Insight = z
  .object({
    measure: z.enum(insightMeasures),
    subject: z.enum(querySubjects).exclude(["records"]),
    chart: z.enum(chartKinds),
    /** The slice and segment read, by field key and name; null for none. */
    slice: Named.nullable(),
    segment: Named.nullable(),
    bucket: z.enum(insightBuckets).nullable(),
    percentiles: z.array(z.int()),
    /** Each group, in the slice's order. */
    groups: z.array(InsightGroup),
    /** Every segment value, in order, with its name. */
    segments: z.array(Named),
    /** The percentiles over every row, the lines across a duration's chart. */
    lines: z.array(PercentileValue),
    /** A burn-up: each bucket, and how many had opened and closed by its end. */
    series: z.array(Named.extend({ opened: z.int(), closed: z.int() })),
    /** The rows behind it, at most 2,000; `points_truncated` when there are more. */
    points: z.array(InsightPoint),
    points_truncated: z.boolean(),
    /** Rows counted. */
    total: z.int(),
    /** The reading as one number: the count, or a duration's median hours. */
    number: z.number().nullable(),
    coverage: QueryCoverage,
    /** Why it reads nothing, when it cannot (a measure that arrives later). */
    note: z.string().nullable(),
    /** The instant it is about, and when it was computed. */
    as_of: answeredInstant,
    computed_at: answeredInstant,
    /** The hash of the query and of who may see it, which the server's cache keys by. */
    query_hash: z.string(),
    /** The hash of the numbers and rows, which a replay compares. */
    result_hash: z.string(),
    /** The stored run, when the reading left the screen (an agent's, an App's, or the API's). */
    query_run_id: z.string().nullable(),
  })
  .meta({ id: "Insight" });

export const getInsight = contract({
  name: "get-insight",
  group: "insights",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/projects/{project_id}/insight",
  input: insightQuery,
  output: Insight,
  permissions: ["project.read"],
  description: `A reading of the cases a list's filters keep: a measure (cases; steps by timeliness; decisions; time to decide; time open; returns; draft outcomes; evidence opened before deciding; decided by an agent; sampled and disagreed; opened and closed over time) sliced by a field and split by another, with the median and the 90th percentile (${defaultPercentiles.join(" and ")} unless chosen), the rows behind it, and a coverage line, counted over what the caller can read, as of a time. Read by anyone but a person on OfRecord's pages, it is kept as a query run that can be replayed.`,
});

/** A list of a subject's rows: the case query over it (a list's Cases as `{field: "case", op: "matches", value}`), an instant, and a page. */
const subjectListInput = (subject: "decisions" | "requirements") =>
  z.strictObject({
    project_id: rowId,
    filter: filterFor(subject).optional(),
    as_of: optionalInstant,
    ...pageInput,
  });

/** A page of a subject's rows; on the first, the count, the coverage, and the filter in words, each id named. */
const subjectListOutput = <T extends z.ZodType>(item: T) =>
  page(item).extend({
    total: z.int().nullable(),
    coverage: QueryCoverage.nullable(),
    filter_words: z.string().nullable(),
  });

/** A row about one Requirement of a Case: its id, its Case's number and title, and the Requirement's name. */
const onACase = {
  id: z.string(),
  case_id: z.string(),
  case_number: z.int(),
  case_title: z.string(),
  requirement_id: z.string(),
  requirement_name: z.string(),
};

/** One Decision as the Decisions list shows it. */
export const DecisionListItem = z
  .object({
    ...onACase,
    outcome: z.string(),
    effect: z.string(),
    decided_by: z.object({ id: z.string(), name: z.string() }),
    on_behalf_of: z.object({ id: z.string(), name: z.string() }).nullable(),
    decided_at: answeredInstant,
    channel: Channel,
    how_identified: identificationMethodEnum,
    /** Documents it names as Evidence, and how many of them its decider opened before deciding. */
    evidence_named: z.int(),
    evidence_opened: z.int(),
    /** What became of the Draft it was sent from, or null when no Draft. */
    draft: z.enum(["sent_as_is", "sent_edited"]).nullable(),
  })
  .meta({ id: "DecisionListItem" });

export const listDecisions = contract({
  name: "list-decisions",
  group: "insights",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/projects/{project_id}/decisions",
  input: subjectListInput("decisions"),
  output: subjectListOutput(DecisionListItem),
  permissions: ["project.read"],
  description:
    "The decisions on a project's cases that a filter keeps, newest first, each with its case, step, outcome, who decided and how, the evidence it named and opened, and the draft it came from, counted over what the caller can read, as of a time.",
});

/** One case Requirement as the Requirements list shows it. */
export const RequirementListItem = z
  .object({
    ...onACase,
    kind: z.string(),
    /** Its status at the list's instant. */
    status: z.string(),
    opened_at: answeredInstant.nullable(),
    due_at: answeredInstant.nullable(),
    closed_at: answeredInstant.nullable(),
    timeliness: z.enum(timelinessValues),
    /** Whom an open one waits on, from the engine, short: "Finance role"; null once it is not open. */
    waiting_on_short: z.string().nullable(),
    /** The same in full, as a screen reader hears it: "waiting on you or Sam Lee"; null once not open. */
    waiting_on: z.string().nullable(),
    /** Whether no one can act on it, the engine's verdict as the case list reads it (CL-1). */
    no_one_able: z.boolean(),
    /** Why no one can act, in the engine's words; null where someone can. */
    no_one_able_reason: z.string().nullable(),
  })
  .meta({ id: "RequirementListItem" });

export const listRequirements = contract({
  name: "list-requirements",
  group: "insights",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/projects/{project_id}/requirements",
  input: subjectListInput("requirements"),
  output: subjectListOutput(RequirementListItem),
  permissions: ["project.read"],
  description:
    "The case steps a filter keeps, the open overdue ones first, then the open ones by due time, then those not started, then the closed, the most recently closed first, each with its case, name, kind, status, when it opened, was due, and closed, how it stands against its due time, and whom an open one waits on, counted over what the caller can read, as of a time. Where a drill on steps lands.",
});

/** Why a run was kept: a number left the screen (owner, 2026-10-15). */
export const queryRunReasons = ["kept", "copied", "exported", "cited", "agent"] as const;

/**
 * A query run's stored query (`query_runs.spec`), every part named, null where it was not given:
 * read back through this, never cast, as a View's definition is read (`readViewDefinition`).
 */
export const StoredQuerySpec = z.strictObject({
  project_id: z.string(),
  /** The list's filter as one tree, an empty `and` for none. */
  filter: QueryFilter,
  q: z.string().nullable(),
  measure: z.enum(insightMeasures),
  slice: z.string().nullable(),
  segment: z.string().nullable(),
  bucket: z.enum(insightBuckets).nullable(),
  percentiles: z.array(z.int()),
  since: answeredInstant.nullable(),
  drill: QueryFilter.nullable(),
  /** Time in stage's stages; absent for every other measure, so their hashes stay as they were. */
  stages: z.array(z.string()).optional(),
});
export type StoredQuerySpec = z.infer<typeof StoredQuerySpec>;

/** A stored run, as `get-query-run` answers it. */
export const QueryRun = z
  .object({
    id: z.string(),
    project_id: z.string(),
    actor: z.object({ id: z.string(), name: z.string() }),
    channel: Channel,
    why: z.enum(queryRunReasons),
    /** The query, canonical: the list's filter as one tree, the search, the reading, and the instant. */
    spec: StoredQuerySpec,
    spec_hash: z.string(),
    /** The list's filter in words. */
    filter_words: z.string(),
    as_of: answeredInstant,
    /** What allowed the read: the permissions in force, and whether every case or only one's own. */
    basis: z.object({
      permissions: z.array(z.enum(permissionNames)),
      read: z.enum(["all", "own"]),
      /** Whose access it was read under: the runner's, a replay's the person who replayed it. */
      actor_id: z.string(),
    }),
    /** The permission rule that let an outside client read, when one did. */
    permission: PermissionBasis.nullable(),
    row_ids: z.array(z.string()),
    result: Insight,
    result_hash: z.string(),
    code_version: z.string(),
    replays_run_id: z.string().nullable(),
    computed_at: answeredInstant,
  })
  .meta({ id: "QueryRun" });

export const keepQueryRun = contract({
  name: "keep-query-run",
  group: "insights",
  kind: "write",
  tier: 1,
  method: "POST",
  status: 201,
  path: "/projects/{project_id}/query-runs",
  input: insightQuery.extend({
    /** The instant the reading shown was about; the run is computed at it. */
    as_of: instant.transform((d) => new Date(d)),
    why: z.enum(queryRunReasons).default("kept"),
  }),
  output: QueryRun,
  // Kept to be exported (`why: exported`), it also needs project.export, which the handler checks.
  permissions: ["project.read"],
  // A run reads a Project as it stood; keeping one changes no record.
  archived: "allowed",
  description:
    "Keeps a reading as a query run: computes it again at the instant it was about, under the caller's access, and stores the query, the rows it counted, the numbers, and their hashes, so it can be replayed. Kept when a number leaves the screen: copied, exported, cited, or read by an agent. Kept to be exported, it needs project.export too.",
});

export const getQueryRun = contract({
  name: "get-query-run",
  group: "insights",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/projects/{project_id}/query-runs/{query_run_id}",
  input: z.strictObject({ project_id: rowId, query_run_id: rowId }),
  output: QueryRun,
  permissions: ["project.read"],
  description:
    "A stored query run: who ran it, from where, the query and its instant, the access it was read under, the rows it counted, the numbers, and their hashes. Readable by whoever ran it and by those who can read every case of the project.",
});

export const replayQueryRun = contract({
  name: "replay-query-run",
  group: "insights",
  kind: "write",
  tier: 1,
  method: "POST",
  status: 201,
  path: "/projects/{project_id}/query-runs/{query_run_id}/replay",
  input: z.strictObject({ project_id: rowId, query_run_id: rowId }),
  output: z.object({
    run: QueryRun,
    same_rows: z.boolean(),
    same_numbers: z.boolean(),
    /** The rows counted by one run and not the other. */
    added: z.array(z.string()),
    removed: z.array(z.string()),
    /** Of the removed, those the runner can no longer read, and those they read that no longer match. */
    unreadable: z.array(z.string()),
    no_longer_match: z.array(z.string()),
    /** "Replayed: same 47 cases, same numbers." or what changed: "2 cases counted then are not readable now". */
    sentence: z.string(),
  }),
  permissions: ["project.read"],
  archived: "allowed",
  description:
    "Replays a stored query run: reads its query again at its instant, as the caller with the access they hold now, keeps the replay as a new run naming the one it replays, and compares it with the stored run, which stays the proof: the rows counted then that the caller cannot read, those that no longer match, those that match now, and whether the numbers are the same.",
});

export const insightContracts = [
  getInsight,
  listDecisions,
  listRequirements,
  keepQueryRun,
  getQueryRun,
  replayQueryRun,
];
