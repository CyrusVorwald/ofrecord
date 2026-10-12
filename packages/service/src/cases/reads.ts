import {
  asks,
  byCodeUnit,
  checkedFor,
  dueText,
  evaluate,
  evidenceStanding,
  explanationWithDue,
  type HistoryNameFields,
  joinNames,
  participantLabel,
  refusals,
  waitingOnPhrase,
} from "@ofrecord/engine";
import {
  type assignmentDueGroups,
  type assignmentSorts,
  type CaseRow,
  type caseGroups,
  type caseSorts,
  caseStates,
  type HistoryEntryPublic,
  ProcessDefinition,
  type Requirement,
  type requirementKinds,
} from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/index";
import { type SQL, sql } from "drizzle-orm";
import type { z } from "zod";
import { returnedAsks } from "../checks/asks-standing.ts";
import { caseChecks } from "../checks/case-checks.ts";
import { checksCeilingInForce } from "../checks/ceiling.ts";
import { checksOfType } from "../checks/sources.ts";
import { decideNotes } from "../checks/views.ts";
import { unreadCount } from "../comments/unread.ts";
import { notFound } from "../errors.ts";
import { actorNames, participantParties } from "../members.ts";
import { calendarOf } from "../organization/calendar.ts";
import {
  idKey,
  instantKey,
  type KeysetSort,
  pagedRows,
  pagedRowsBy,
  type SortKey,
  textKey,
} from "../pagination.ts";
import { implement, type OperationContext } from "../registry/definition.ts";
import { one, rows, type Tx } from "../session/index.ts";
import { textArray, uuidArray } from "../sql.ts";
import { actorFor } from "./actor.ts";
import { RequirementCatalog } from "./catalog.ts";
import {
  type AssignmentBase,
  caseDetail,
  DUE_SOON_HOURS,
  dueSoon,
  namedAssignment,
} from "./detail.ts";
import { caseReaders, delegatorOf, inMyWork, poolAsks, uuid, waitingOn } from "./eligibility.ts";
import {
  asShown,
  type EvidenceItemRow,
  evidenceItemSelect,
  evidenceItems,
  standingOf,
} from "./evidence-items.ts";
import { withHistorySentences } from "./history-names.ts";
import { loadCase, organizationNames } from "./load-state.ts";
import { assignmentColumns, caseColumnsOf, historyColumns, historyCutAt } from "./rows.ts";
import { caseFacts } from "./summary.ts";

/**
 * Case reads (docs/api-surface.md). `get-case` answers the one Case representation, CaseDetail
 * (detail.ts); lists answer table rows with the names a list shows beside their ids.
 */

/** A Case's state rank in `caseStates` order, active first: the `final_state` group's key. */
const stateRank = sql`array_position(${textArray(caseStates)}, COALESCE(c.final_state, 'active'))`;

/** The keys of a heading by name, its name and then its id, both ascending. */
export const nameKeys = (name: SQL, id: SQL): SortKey[] => [
  textKey(name, "asc"),
  { ...idKey(id, "asc"), cursor: { text: sql`${id}::text` } },
];

/** The keys a group heads each page with, always ascending, before the sort's own. */
function groupKeys(group: (typeof caseGroups)[number]): SortKey[] {
  if (group === "process") return nameKeys(sql`pr.name`, sql`pr.id`);
  if (group === "final_state") {
    return [
      {
        column: stateRank,
        cursor: { text: sql`${stateRank}::text` },
        parse: (v) => (/^\d{1,2}$/.test(v) ? sql`${Number(v)}::int` : null),
        direction: "asc",
      },
    ];
  }
  return [];
}

/** The Case number, unique in its Project. */
export const numberKey: SortKey = {
  column: sql`c.number`,
  cursor: { text: sql`c.number::text` },
  parse: (v) => (/^\d{1,9}$/.test(v) ? sql`${Number(v)}::int` : null),
};

/**
 * The keyset each `list-cases` order pages on, after its group's keys: `created` on the Case
 * number, unique in its Project; `updated` on the last change and the id. A cursor names the
 * group, the sort, and the direction.
 */
function caseSort(input: {
  sort: (typeof caseSorts)[number];
  direction: "asc" | "desc";
  group: (typeof caseGroups)[number];
}): KeysetSort {
  const { sort, direction, group } = input;
  const name = `${contracts.listCases.name}:${group}:${sort}:${direction}`;
  const keys: SortKey[] =
    sort === "created" ? [numberKey] : [instantKey(sql`c.updated_at`), idKey(sql`c.id`)];
  return { name, direction, keys: [...groupKeys(group), ...keys] };
}

/**
 * Whether open Assignment `a` of Case `c` asks anyone: it names an Actor, or its pool asks an
 * enabled Member it does not bar, by the rule eligibility uses. A pool that asks no one, on a Case
 * an administrator started for someone else, reads as the Case page reads it.
 */
const asksAnyone = sql`(a.assignee_actor_id IS NOT NULL OR EXISTS (
        SELECT 1 FROM members m JOIN actors ac ON ac.id = m.actor_id
         WHERE ac.disabled_at IS NULL AND NOT (m.actor_id = ANY(a.barred_actor_ids))
           AND ${poolAsks(sql`m.actor_id`, sql`a.assignee_role`, sql`a.project_id`, sql`c.created_by_actor_id`)}))`;

/**
 * Whether Case `c` has a delivery failure not yet sorted out (docs/api-surface.md, Notices): it has
 * not ended, and the acknowledgement raised for a failure is still open, or for one with none
 * raised, the Assignment whose notice failed is.
 */
const caseDeliveryFailed = sql`(c.final_state IS NULL AND EXISTS (SELECT 1 FROM delivery_failures df WHERE df.case_id = c.id AND CASE WHEN df.raised_requirement_id IS NULL THEN EXISTS (SELECT 1 FROM assignments a WHERE a.id = df.assignment_id AND a.status = 'open') ELSE EXISTS (SELECT 1 FROM case_requirements r WHERE r.case_id = c.id AND r.requirement_id = df.raised_requirement_id AND r.status = 'open') END))`;

/**
 * Whether Case `c` is overdue: it has not ended and a Requirement still to be worked is past its
 * deadline, as the evaluation reads one: open (blocked is stored as open) or awaiting
 * reconfirmation (stored as satisfied, with the flag beside it). One fragment for the row's summary
 * and the `overdue` filter.
 */
export const caseOverdue = (now: Date): SQL =>
  sql`(c.final_state IS NULL AND EXISTS (SELECT 1 FROM case_requirements r WHERE r.case_id = c.id AND (r.status = 'open' OR r.awaiting_reconfirmation) AND r.due_at < ${now}))`;

/**
 * A search (docs/api-surface.md, `list-cases`): a whole number is the Case with that number; any
 * other text is found in the title, whatever its case, the title stored on the Case. A `%`, `_`,
 * or backslash typed stays literal.
 */
export const caseSearch = (q: string | undefined): SQL => {
  if (q === undefined) return sql`true`;
  if (/^\d{1,9}$/.test(q)) return sql`c.number = ${Number(q)}`;
  return sql`c.title ILIKE ${`%${q.replace(/[\\%_]/g, "\\$&")}%`}`;
};

/** A count's group: the key and name of each group, as the page's rows are grouped. */
const groupCount = (group: (typeof caseGroups)[number]): SQL =>
  group === "process"
    ? sql`pr.id::text AS key, pr.name AS name`
    : group === "final_state"
      ? sql`COALESCE(c.final_state, 'active') AS key, '' AS name`
      : sql`'' AS key, '' AS name`;
const groupOrder = (group: (typeof caseGroups)[number]): SQL =>
  group === "process"
    ? sql`pr.name COLLATE "C", pr.id::text`
    : group === "final_state"
      ? stateRank
      : sql`1`;

/**
 * The state filter, built here rather than folded in SQL, so the planner sees `final_state IS NULL`
 * and walks the partial index of open Cases for the active list.
 */
const caseState = (state: (typeof caseStates)[number] | undefined): SQL =>
  state === undefined
    ? sql`true`
    : state === "active"
      ? sql`c.final_state IS NULL`
      : sql`c.final_state = ${state}`;

/** A state's name as a group heading reads it. */
export const stateNames: Record<(typeof caseStates)[number], string> = {
  active: "Active",
  approved: "Approved",
  closed: "Closed",
  rejected: "Rejected",
};

/** The definitions of a page's Process versions, read once per page. */
export async function definitionsOf(tx: Tx, versionIds: readonly string[]) {
  const ids = [...new Set(versionIds)];
  if (ids.length === 0) return new Map<string, ProcessDefinition>();
  const found = await rows<{ id: string; definition: unknown }>(
    tx,
    sql`SELECT id, definition FROM process_versions WHERE id = ANY(${uuidArray(ids)})`,
  );
  return new Map(found.map((v) => [v.id, ProcessDefinition.parse(v.definition)]));
}

/** The catalog of one Case Requirement row: its version's definition, then the spec it was added with. */
export const rowCatalog = (
  definition: ProcessDefinition | undefined,
  requirementId: string,
  spec: Requirement | null,
) => RequirementCatalog.of(definition, spec ? [{ kind: "added", requirementId, spec }] : []);

interface ListedCase {
  title: string;
  process_version_id: string;
  process_name: string;
  active_stages: { id: string; name: string }[];
  open_requirements: {
    id: string;
    spec: Requirement | null;
    due_at: string | null;
    actor_ids: string[];
    role: string | null;
    waiting_on_you: boolean;
    /** The Roles of its pools that ask someone: the policy's, and an escalation's. */
    roles: string[];
  }[];
  overdue: boolean;
  unread_comments: number;
}

/**
 * The Cases that name a Record (docs/api-surface.md, `list-cases` `party_record_id`): those whose
 * Record it is, or whose Record or Case holds it in a current reference value of an Attribute not
 * archived. One predicate for `list-cases` and `list-record-cases`; row-level security leaves out
 * what the reader cannot see.
 */
export const casesNaming = (recordId: string): SQL => {
  const naming = sql`FROM attribute_values v JOIN attributes ad ON ad.id = v.attribute_id AND ad.archived_at IS NULL WHERE v.active_until IS NULL AND v.reference_record_id = ${recordId}::uuid`;
  return sql`(c.record_id = ${recordId}::uuid OR c.id IN (SELECT v.case_id ${naming}) OR c.record_id IN (SELECT v.record_id ${naming}))`;
};

// A Stage is active when its entry Milestone is reached (or it has none), its completion Milestone
// is not, and the Case has not ended; the last history row's Milestones say which.
const lastEntry = sql`LEFT JOIN LATERAL (
           SELECT h.milestones_after FROM case_history h WHERE h.case_id = c.id ORDER BY h.sequence DESC LIMIT 1
         ) last ON true`;
const activeStages = sql`LEFT JOIN LATERAL (
           SELECT jsonb_agg(jsonb_build_object('id', st.stage->>'id', 'name', st.stage->>'name') ORDER BY st.ordinality) AS active_stages
             FROM process_versions pv, jsonb_array_elements(COALESCE(pv.definition->'stages', '[]'::jsonb)) WITH ORDINALITY AS st(stage, ordinality)
            WHERE pv.id = c.process_version_id AND c.final_state IS NULL
              AND (st.stage->>'entersWhen' IS NULL OR (st.stage->>'entersWhen') = ANY(COALESCE(last.milestones_after, '{}')))
              AND NOT ((st.stage->>'completesAt') = ANY(COALESCE(last.milestones_after, '{}')))
         ) s ON true`;

/**
 * A case list's rows with what each summary is built from, from the projections (docs/api-surface.md,
 * `list-cases`), in one query: the active Stages, and open Assignments grouped per Case Requirement
 * for what is waited on and by whom. `keys` follows the title in the SELECT list, and `joins` adds
 * what a list's order or filter reads.
 */
export const caseListRows = (ctx: OperationContext, keys: SQL, joins: SQL = sql``) =>
  sql`SELECT ${caseColumnsOf(sql`c`)}, c.title${keys}, pr.name AS process_name,
             COALESCE(s.active_stages, '[]'::jsonb) AS active_stages,
             COALESCE(o.open_requirements, '[]'::jsonb) AS open_requirements,
             ${caseOverdue(ctx.now)} AS overdue, ${unreadCount(ctx.actor.id, sql`c.id`)} AS unread_comments
        FROM cases c
        JOIN processes pr ON pr.id = c.process_id
        ${joins}
        ${lastEntry}
        ${activeStages}
        LEFT JOIN LATERAL (
          SELECT jsonb_agg(jsonb_build_object('id', q.requirement_id, 'spec', q.spec, 'due_at', q.due_at, 'actor_ids', q.actor_ids, 'role', q.role, 'waiting_on_you', q.waiting_on_you, 'roles', q.roles)) AS open_requirements
            FROM (
              SELECT cr.requirement_id, cr.spec, cr.due_at,
                     COALESCE(array_agg(a.assignee_actor_id) FILTER (WHERE a.assignee_actor_id IS NOT NULL), '{}') AS actor_ids,
                     max(a.assignee_role) AS role,
                     bool_or(COALESCE(${waitingOn(uuid(ctx.actor.id))}, false)) AS waiting_on_you,
                     COALESCE(array_agg(DISTINCT a.assignee_role) FILTER (WHERE a.assignee_role IS NOT NULL AND ${asksAnyone}), '{}') AS roles
                FROM assignments a JOIN case_requirements cr ON cr.id = a.case_requirement_id
               WHERE a.case_id = c.id AND a.status = 'open'
               GROUP BY cr.id, cr.requirement_id, cr.spec, cr.due_at
            ) q
        ) o ON true`;

/** Whether a Requirement's deadline is a day: counted from a fact or in business days. */
const endsDay = (spec: Pick<Requirement, "deadlineFrom" | "deadlineBusinessDays"> | undefined) =>
  spec?.deadlineFrom !== undefined || spec?.deadlineBusinessDays !== undefined;

export type ListedRow = z.input<typeof CaseRow> & ListedCase;

/** A page of case-list rows as the list answers them, each summary named for the caller. */
export async function caseListItems(ctx: OperationContext, found: ListedRow[]) {
  const definitions = await definitionsOf(
    ctx.tx,
    found.map((c) => c.process_version_id),
  );
  // The Actors the page's requirements wait on, named in one read for every row.
  const named = [...new Set(found.flatMap((c) => c.open_requirements.flatMap((q) => q.actor_ids)))];
  const actors = await actorNames(ctx.tx, named);
  const parties = await participantParties(ctx.tx, named);
  // A deadline that is a day is named in the Organization's zone (docs/process-definition.md).
  const zone =
    (await calendarOf(ctx.tx, { organizationId: ctx.session.organizationId }))?.timeZone ?? "UTC";
  // A participant by their name alone where the row's title already names their Party (2).
  const namesFor = (title: string | null) => {
    const shown = [...parties].filter(([, p]) => p.name !== null && p.name === title);
    return shown.length
      ? {
          ...actors,
          ...Object.fromEntries(
            shown.map(([id, p]) => [id, participantLabel(p.displayName, null)]),
          ),
        }
      : actors;
  };
  return found.map(({ process_name, active_stages, open_requirements, overdue, ...row }) => {
    const definition = definitions.get(row.process_version_id);
    const order = new Map(definition?.requirements.map((r, n) => [r.id, n]));
    const requirements = open_requirements.map((q) => {
      const dueAt = q.due_at ? new Date(q.due_at) : null;
      const actorIds = [...q.actor_ids].sort(byCodeUnit);
      const catalog = rowCatalog(definition, q.id, q.spec);
      return {
        id: q.id,
        name: catalog.name(q.id) ?? q.id,
        due_at: dueAt ? dueAt.toISOString() : null,
        due_text: dueAt ? dueText(dueAt, endsDay(catalog.spec(q.id)), zone) : null,
        overdue: dueAt !== null && dueAt.getTime() < ctx.now.getTime(),
        waiting_on_actor_ids: actorIds,
        waiting_on_role: q.role,
        waiting_on_you: q.waiting_on_you,
        waiting_on: waitingOnPhrase({
          actorIds,
          role: q.roles.length ? joinNames([...q.roles].sort(byCodeUnit), "or") : null,
          poolAsksReader: q.waiting_on_you,
          reader: ctx.actor.id,
          actors: namesFor(row.title),
        }),
      };
    });
    // In definition order, then the Requirements added by command by code unit.
    const rank = (id: string) => order.get(id) ?? Number.MAX_SAFE_INTEGER;
    requirements.sort((a, b) => rank(a.id) - rank(b.id) || byCodeUnit(a.id, b.id));
    return {
      ...row,
      process_name,
      summary: { active_stages, open_requirements: requirements, overdue },
    };
  });
}

/** What the case list filters on: a View's filters, the search, and a Process version. */
type CaseListFilter = z.infer<typeof contracts.caseListFilter> & {
  process_version_id?: string | undefined;
};

/**
 * The case list's filter over Case `c` (docs/api-surface.md, `list-cases`), read beside its active
 * Stages (`s`) and last entry (`last`), which `caseListJoins` adds when the filter reads them. One
 * predicate for `list-cases` and the Cases a package of several resolves.
 */
export function caseListWhere(ctx: OperationContext, projectId: string, input: CaseListFilter) {
  const assignee = input.assignee_actor_id === "me" ? ctx.actor.id : input.assignee_actor_id;
  const given = (value: unknown, condition: () => SQL) =>
    value === undefined ? sql`true` : condition();
  return sql`c.project_id = ${projectId}
             AND ${given(input.process_id, () => sql`c.process_id = ${input.process_id}::uuid`)}
             AND ${given(input.record_id, () => sql`c.record_id = ${input.record_id}::uuid`)}
             AND ${given(input.party_record_id, () => casesNaming(input.party_record_id as string))}
             AND ${given(input.process_version_id, () => sql`c.process_version_id = ${input.process_version_id}::uuid`)}
             AND ${caseState(input.final_state)}
             AND ${given(input.started_from, () => sql`c.started_at >= ${input.started_from}`)}
             AND ${given(input.started_until, () => sql`c.started_at < ${input.started_until}`)}
             AND ${given(input.requirement_id, () => sql`EXISTS (SELECT 1 FROM case_requirements cr WHERE cr.case_id = c.id AND cr.requirement_id = ${input.requirement_id}::text AND cr.status = 'open') AND c.final_state IS NULL`)}
             AND ${given(assignee, () => sql`EXISTS (SELECT 1 FROM assignments a WHERE a.case_id = c.id AND a.status = 'open' AND ${waitingOn(uuid(assignee as string))})`)}
             AND ${given(input.overdue, () => sql`${input.overdue}::boolean = ${caseOverdue(ctx.now)}`)}
             AND ${given(input.delivery_failed, () => sql`${input.delivery_failed}::boolean = ${caseDeliveryFailed}`)}
             AND ${caseSearch(input.q)}
             AND ${given(input.milestone_id, () => sql`${input.milestone_id}::text = ANY(COALESCE(last.milestones_after, '{}'))`)}
             AND ${given(input.stage_id, () => sql`EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(s.active_stages, '[]'::jsonb)) AS a(stage) WHERE a.stage->>'id' = ${input.stage_id}::text)`)}`;
}

/** The joins `caseListWhere` reads for a Milestone or a Stage, which only those filters need. */
export const caseListJoins = (input: CaseListFilter): SQL =>
  sql`${input.milestone_id !== undefined || input.stage_id !== undefined ? lastEntry : sql``}
      ${input.stage_id !== undefined ? activeStages : sql``}`;

const listCases = implement(contracts.listCases, {
  scope: "project",
  async handler(ctx, input) {
    const where = caseListWhere(ctx, input.project_id, input);
    const found = await pagedRowsBy<ListedRow>(
      ctx.tx,
      input,
      caseSort(input),
      (p) => sql`${caseListRows(ctx, p.keys)} WHERE ${where} AND ${p.after} ${p.tail}`,
    );
    const counts =
      input.cursor === undefined
        ? await rows<{ key: string; name: string; total: number }>(
            ctx.tx,
            sql`SELECT ${groupCount(input.group)}, count(*)::int AS total FROM cases c
                 JOIN processes pr ON pr.id = c.process_id
                 ${caseListJoins(input)}
                WHERE ${where} GROUP BY 1, 2 ORDER BY ${groupOrder(input.group)}`,
          )
        : null;
    return {
      ...found,
      total: counts ? counts.reduce((sum, g) => sum + g.total, 0) : null,
      group_totals:
        counts && input.group !== "none"
          ? counts.map((g) =>
              input.group === "final_state"
                ? { ...g, name: stateNames[g.key as (typeof caseStates)[number]] }
                : g,
            )
          : null,
      items: await caseListItems(ctx, found.items),
    };
  },
});

const getCase = implement(contracts.getCase, {
  scope: "project",
  async handler(ctx, input) {
    const asOf = input.as_of ?? null;
    const loaded = await loadCase(ctx, {
      caseId: input.case_id,
      projectId: input.project_id,
      ...(asOf ? { asOf } : {}),
    });
    return caseDetail(ctx, { loaded, asOf, at: asOf ?? ctx.now });
  },
});

const explainCase = implement(contracts.explainCase, {
  scope: "project",
  async handler(ctx, input) {
    const loaded = await loadCase(ctx, { caseId: input.case_id, projectId: input.project_id });
    const evaluation = evaluate(
      loaded.state,
      ctx.now,
      actorFor(ctx, input.project_id),
      ctx.actor.id,
    );
    return {
      blockers: evaluation.blockers,
      requirements: evaluation.requirements.map((r) => ({
        id: r.id,
        name: r.name,
        status: r.status,
        why_required: r.whyRequired,
        explanation: explanationWithDue(r),
        actions: evaluation.actions.filter((a) => a.requirementId === r.id).map((a) => a.command),
        why_you_may_act: r.whyYouMayAct,
      })),
      ended: evaluation.ended
        ? refusals.ended(evaluation.ended.state, new Date(evaluation.ended.at)).message
        : null,
    };
  },
});

/** The Case a read names in its Project, which the session sees, or not found. */
export async function caseIn(tx: Tx, input: { project_id: string; case_id: string }) {
  const c = await one<{ id: string }>(
    tx,
    sql`SELECT id FROM cases WHERE id = ${input.case_id} AND project_id = ${input.project_id}`,
  );
  if (!c) throw notFound("That case was not found.");
  return c;
}

const getCaseHistory = implement(contracts.getCaseHistory, {
  scope: "project",
  async handler(ctx, input) {
    const c = await caseIn(ctx.tx, input);
    const found = await pagedRows<
      Omit<z.input<typeof HistoryEntryPublic>, keyof HistoryNameFields | "sentence">
    >(
      ctx.tx,
      input,
      contracts.getCaseHistory.name,
      sql`h.id`,
      (
        p,
      ) => sql`SELECT ${historyColumns} FROM case_history h LEFT JOIN case_requirements cr ON cr.id = h.case_requirement_id
           WHERE h.case_id = ${c.id} AND ${historyCutAt(c.id, input.as_of ?? null)}
             AND ${p.after} ${p.tail}`,
    );
    // Addressed to the caller now; a read as of an instant, like an Audit package, names everyone.
    const reader = input.as_of ? undefined : ctx.actor.id;
    return {
      ...found,
      items: await withHistorySentences(ctx, c.id, found.items, reader, {
        asOf: input.as_of ?? null,
      }),
    };
  },
});

/** Who can read a Case, by name: whom a comment on it may mention (docs/api-surface.md, Cases). */
const listCaseReaders = implement(contracts.listCaseReaders, {
  scope: "project",
  async handler(ctx, input) {
    const c = await caseIn(ctx.tx, input);
    return pagedRowsBy<{ actor_id: string; display_name: string }>(
      ctx.tx,
      input,
      {
        name: contracts.listCaseReaders.name,
        direction: "asc",
        keys: [
          textKey(sql`r.display_name`),
          { ...idKey(sql`r.actor_id`), cursor: { field: "actor_id" } },
        ],
      },
      (p) =>
        sql`SELECT r.actor_id, r.display_name${p.keys} FROM ${caseReaders(c.id)} WHERE ${p.after} ${p.tail}`,
    );
  },
});

const listEvidence = implement(contracts.listEvidence, {
  scope: "project",
  async handler(ctx, input) {
    const loaded = await loadCase(ctx, { caseId: input.case_id, projectId: input.project_id });
    const found = await pagedRows<EvidenceItemRow>(
      ctx.tx,
      input,
      contracts.listEvidence.name,
      sql`e.id`,
      (p) =>
        sql`${evidenceItemSelect(ctx, null)} WHERE e.case_id = ${loaded.row.id} AND ${p.after} ${p.tail}`,
    );
    const checks = await caseChecks(ctx, loaded, null);
    return { ...found, items: asShown(found.items, loaded.state, checks) };
  },
});

const getEvidence = implement(contracts.getEvidence, {
  scope: "handler",
  async handler(ctx, input) {
    const item = await one<EvidenceItemRow>(
      ctx.tx,
      sql`${evidenceItemSelect(ctx, null)} WHERE e.id = ${input.evidence_id}`,
    );
    if (!item) throw notFound("That evidence was not found.");
    const loaded = await loadCase(ctx, { caseId: item.case_id });
    ctx.require("project.read", loaded.row.project_id);
    const checks = await caseChecks(ctx, loaded, null);
    return { ...standingOf(item, evidenceStanding(loaded.state)), checks: checks.of(item) };
  },
});

/** When open Assignment `a` opened, as the lateral join `opened` reads it (`assignmentOpenedAt`). */
const openedAt = sql`COALESCE(opened.occurred_at, a.created_at)`;

/**
 * The keyset `list-assignments` pages on, each ending in the id, so every order is total: by
 * creation, the id; by deadline, its Requirement's, those with one first, soonest first, then its
 * Requirement, then the id; by when it opened, then the id. `direction` turns every key; the cursor
 * names the order and the direction, so one from another is refused.
 */
function assignmentSort(input: {
  sort: (typeof assignmentSorts)[number];
  direction: "asc" | "desc";
}): KeysetSort {
  const { sort, direction } = input;
  const name = `${contracts.listAssignments.name}:${sort}:${direction}`;
  if (sort === "created") return { name, direction, keys: [idKey(sql`a.id`)] };
  if (sort === "opened") return { name, direction, keys: [instantKey(openedAt), idKey(sql`a.id`)] };
  return {
    name,
    direction,
    keys: [
      {
        column: sql`(cr.due_at IS NULL)`,
        cursor: { text: sql`(cr.due_at IS NULL)::text` },
        parse: (v) => (v === "true" || v === "false" ? sql`${v === "true"}::boolean` : null),
      },
      instantKey(sql`COALESCE(cr.due_at, 'epoch'::timestamptz)`),
      // By the requirement before the assignment, so a take or a release keeps the row's place.
      { ...idKey(sql`a.case_requirement_id`), cursor: { field: "case_requirement_id" } },
      idKey(sql`a.id`),
    ],
  };
}

/**
 * The Requirement's name as `rowCatalog` finds it: the spec its row was added with, then its
 * version's definition, then its id.
 */
const requirementName = sql`COALESCE(cr.spec->>'name',
  (SELECT r->>'name' FROM process_versions pv, jsonb_array_elements(pv.definition->'requirements') r
    WHERE pv.id = c.process_version_id AND r->>'id' = cr.requirement_id LIMIT 1),
  cr.requirement_id)`;

/** Hours before a deadline an open Assignment is due soon, as `dueSoon` counts them. */
const dueSoonEnd = (now: Date) => new Date(now.getTime() + DUE_SOON_HOURS * 3_600_000);

/** The deadline group, as the row's `overdue` and `due_soon` read it at `now`. */
const dueGroup = (group: (typeof assignmentDueGroups)[number], now: Date): SQL => {
  if (group === "overdue") return sql`cr.due_at < ${now}`;
  if (group === "due_soon") return sql`cr.due_at >= ${now} AND cr.due_at <= ${dueSoonEnd(now)}`;
  return sql`(cr.due_at IS NULL OR cr.due_at > ${dueSoonEnd(now)})`;
};

type AssignmentFilters = z.output<(typeof contracts.listAssignments)["input"]>;

/** The filters `list-assignments` takes, over `a`, `cr`, and `c`; the requirement's own left out with `facet`. */
function assignmentWhere(ctx: OperationContext, input: AssignmentFilters, facet = false): SQL {
  return sql.join(
    [
      sql`a.status = 'open'`,
      ctx.permissions.projectFilter("project.read", sql`a.project_id`),
      input.case_id ? sql`a.case_id = ${input.case_id}::uuid` : sql`true`,
      input.project_id ? sql`a.project_id = ${input.project_id}::uuid` : sql`true`,
      input.process_id ? sql`c.process_id = ${input.process_id}::uuid` : sql`true`,
      input.due ? dueGroup(input.due, ctx.now) : sql`true`,
      input.requirement_name && !facet
        ? sql`${requirementName} = ${input.requirement_name}`
        : sql`true`,
      input.mine ? inMyWork(ctx.actor.id, ctx.now) : sql`true`,
    ],
    sql` AND `,
  );
}

type ListedAssignment = AssignmentBase & {
  project_id: string;
  requirement_kind: (typeof requirementKinds)[number];
  spec: Requirement | null;
  case_number: number;
  case_title: string;
  process_version_id: string;
  process_id: string;
  process_name: string;
  since: string;
  unread_comments: number;
  on_behalf_of: string | null;
};

/** An Assignment `a`, its Requirement's row `cr`, and its Case `c`. */
const assignmentTables = sql`assignments a
        JOIN case_requirements cr ON cr.id = a.case_requirement_id
        JOIN cases c ON c.id = a.case_id`;

/**
 * The rows `list-assignments` reads, `keys` after the columns: with `mine`, whose Assignment the caller would decide for under a delegation in force (2).
 */
const assignmentRows = (ctx: OperationContext, mine: boolean, keys: SQL = sql``) =>
  sql`SELECT ${assignmentColumns}${keys}, a.project_id, cr.kind AS requirement_kind, cr.spec,
             c.number AS case_number, c.title AS case_title, c.process_version_id, ${openedAt} AS since,
             c.process_id, pr.name AS process_name,
             ${unreadCount(ctx.actor.id, sql`a.case_id`)} AS unread_comments,
             ${mine ? sql`CASE WHEN ${waitingOn(uuid(ctx.actor.id))} THEN NULL ELSE ${delegatorOf(ctx.actor.id, ctx.now)} END` : sql`NULL::uuid`} AS on_behalf_of
        FROM ${assignmentTables}
        JOIN processes pr ON pr.id = c.process_id
        LEFT JOIN LATERAL (SELECT h.occurred_at FROM case_history h
          WHERE h.case_id = a.case_id AND h.created_at = a.created_at ORDER BY h.sequence LIMIT 1) opened ON true`;

/**
 * Assignment rows as `list-assignments` answers them: what each asks of the reader and its case's
 * lead facts, each case read once, with the Organization's names read once for all of them.
 */
async function assignmentItems(ctx: OperationContext, found: ListedAssignment[]) {
  const definitions = await definitionsOf(
    ctx.tx,
    found.map((a) => a.process_version_id),
  );
  const names = found.length ? await organizationNames(ctx.tx) : undefined;
  const read = new Map<
    string,
    { asks: ReturnType<typeof asks>; facts: { label: string; text: string }[] }
  >();
  for (const row of found) {
    if (read.has(row.case_id)) continue;
    const loaded = await loadCase(ctx, { caseId: row.case_id, ...(names ? { names } : {}) });
    // Which facts lead is later a Process's choice; for now the first two besides the title.
    const facts = (await caseFacts(ctx.tx, loaded))
      .slice(0, 2)
      .map((f) => ({ label: f.label, text: f.value }));
    read.set(row.case_id, {
      asks: asks(loaded.state, ctx.now, actorFor(ctx, row.project_id)),
      facts,
    });
  }
  return found.map(
    ({
      project_id,
      requirement_kind,
      spec,
      case_number,
      case_title,
      process_version_id,
      process_id,
      process_name,
      since,
      unread_comments,
      on_behalf_of,
      ...row
    }) => {
      const ofCase = read.get(row.case_id);
      const asked = ofCase?.asks.get(row.requirement_id);
      return {
        ...namedAssignment(
          row,
          {
            project_id,
            case_number,
            case_title,
            requirement_name:
              rowCatalog(definitions.get(process_version_id), row.requirement_id, spec).name(
                row.requirement_id,
              ) ?? row.requirement_id,
            requirement_kind,
          },
          ctx.now,
        ),
        process_id,
        process_name,
        ask: asked?.ask ?? null,
        facts: ofCase?.facts ?? [],
        since,
        due_sentence: asked?.dueSentence ?? null,
        due_soon: dueSoon(row, ctx.now),
        unread_comments,
        claimable: asked?.claimable ?? false,
        claimed_by: asked?.claimedBy ?? null,
        on_behalf_of,
      };
    },
  );
}

/**
 * Assignments by id as `list-assignments` answers them with `mine`, open or closed, those the caller
 * cannot read left out (ADR 0012, the delta).
 */
export async function assignmentsByIds(ctx: OperationContext, ids: readonly string[]) {
  if (ids.length === 0) return [];
  const found = await rows<ListedAssignment>(
    ctx.tx,
    sql`${assignmentRows(ctx, true)}
         WHERE a.id = ANY(${uuidArray([...ids])}) AND ${ctx.permissions.projectFilter("project.read", sql`a.project_id`)}
         ORDER BY a.id`,
  );
  return assignmentItems(ctx, found);
}

/** Cases by id as `list-cases` answers them, those the caller cannot read left out (ADR 0012). */
export async function casesByIds(ctx: OperationContext, ids: readonly string[]) {
  if (ids.length === 0) return [];
  const found = await rows<ListedRow>(
    ctx.tx,
    sql`${caseListRows(ctx, sql``)}
         WHERE c.id = ANY(${uuidArray([...ids])}) AND ${ctx.permissions.projectFilter("project.read", sql`c.project_id`)}
         ORDER BY c.id`,
  );
  return caseListItems(ctx, found);
}

export const listAssignments = implement(contracts.listAssignments, {
  scope: "handler",
  async handler(ctx, input) {
    const where = assignmentWhere(ctx, input);
    const found = await pagedRowsBy<ListedAssignment>(
      ctx.tx,
      input,
      assignmentSort(input),
      (p) =>
        sql`${assignmentRows(ctx, input.mine === true, p.keys)} WHERE ${where} AND ${p.after} ${p.tail}`,
    );
    const first = input.cursor === undefined;
    return {
      ...found,
      total: first ? await assignmentCount(ctx, where) : null,
      requirement_names: first ? await requirementNames(ctx, input) : null,
      items: await assignmentItems(ctx, found.items),
    };
  },
});

async function assignmentCount(ctx: OperationContext, where: SQL) {
  const counted = await one<{ total: number }>(
    ctx.tx,
    sql`SELECT count(*)::int AS total FROM ${assignmentTables} WHERE ${where}`,
  );
  return counted?.total ?? 0;
}

/** The requirement names every filter but the requirement's own keeps, by code unit. */
async function requirementNames(ctx: OperationContext, input: AssignmentFilters) {
  const found = await rows<{ name: string }>(
    ctx.tx,
    sql`SELECT n.name FROM (SELECT DISTINCT ${requirementName} AS name FROM ${assignmentTables}
         WHERE ${assignmentWhere(ctx, input, true)}) n ORDER BY n.name COLLATE "C"`,
  );
  return found.map((r) => r.name);
}

/**
 * The Checks a submission runs, the Requirement's own then each document type's it asks for, each
 * once; none for another kind of Requirement or while Checks are off.
 */
async function submissionChecks(
  ctx: OperationContext,
  definition: ProcessDefinition,
  requirement: { id: string; kind: string },
) {
  if (requirement.kind !== "submission") return [];
  const { ceiling } = await checksCeilingInForce(ctx.tx, ctx, ctx.session.organizationId);
  if (ceiling === "off") return [];
  const spec = definition.requirements.find((r) => r.id === requirement.id);
  const checks = [
    ...(spec?.checks ?? []),
    ...(spec?.requires?.documents ?? []).flatMap((d) => checksOfType(definition, d.type)),
  ];
  return [...new Map(checks.map((c) => [c.id, { check_id: c.id, name: c.name }])).values()];
}

const getAssignment = implement(contracts.getAssignment, {
  scope: "handler",
  async handler(ctx, input) {
    const a = await one<AssignmentBase & { project_id: string; case_title: string }>(
      ctx.tx,
      sql`SELECT ${assignmentColumns}, a.project_id, c.title AS case_title FROM assignments a
            JOIN case_requirements cr ON cr.id = a.case_requirement_id JOIN cases c ON c.id = a.case_id
           WHERE a.id = ${input.assignment_id}`,
    );
    if (!a) throw notFound("That assignment was not found.");
    ctx.require("project.read", a.project_id);
    const loaded = await loadCase(ctx, { caseId: a.case_id });
    const evaluation = evaluate(loaded.state, ctx.now, actorFor(ctx, a.project_id), ctx.actor.id);
    const requirement = evaluation.requirements.find((r) => r.id === a.requirement_id);
    if (!requirement) throw notFound("That assignment was not found.");
    const { project_id, case_title, ...row } = a;
    const checks = await submissionChecks(ctx, loaded.definition, requirement);
    const ran = await caseChecks(ctx, loaded, null);
    return {
      assignment: namedAssignment(
        row,
        {
          project_id,
          case_number: loaded.row.number,
          case_title,
          requirement_name: requirement.name,
          requirement_kind: requirement.kind,
        },
        ctx.now,
      ),
      case: loaded.row,
      requirement,
      evidence: await evidenceItems(
        ctx,
        {
          caseId: a.case_id,
          state: loaded.state,
          asOf: null,
          requirementRowId: a.case_requirement_id,
        },
        ran,
      ),
      checks,
      checked_for: checkedFor(checks.map((c) => c.name)),
      check_note:
        (await decideNotes(ctx, loaded.state, [requirement], ran.runs))[requirement.id] ?? null,
      returned_asks:
        (await returnedAsks(ctx.tx, loaded, null, ctx.actor.id))[a.requirement_id] ?? null,
    };
  },
});

export const caseReadOperations = [
  listCases,
  getCase,
  explainCase,
  getCaseHistory,
  listCaseReaders,
  listEvidence,
  getEvidence,
  listAssignments,
  getAssignment,
];
