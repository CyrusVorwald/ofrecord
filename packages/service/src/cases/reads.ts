import {
  asks,
  byCodeUnit,
  checkedFor,
  codeHoldWords,
  dueShort,
  dueText,
  evaluate,
  evidenceStanding,
  explanationWithDue,
  type HistoryNameFields,
  joinNames,
  participantLabel,
  pendingOf,
  permissions,
  refusals,
  waitingOnPhrase,
  waitingOnShort,
} from "@ofrecord/engine";
import {
  type assignmentDueGroups,
  type assignmentSorts,
  type CaseRow,
  type caseStates,
  type HistoryEntryPublic,
  type ProcessDefinition,
  type Requirement,
  type RequirementKind,
  StoredProcessDefinition,
} from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/index";
import type { caseTimeliness } from "@ofrecord/schemas/lists";
import { allOf, legacyCaseFilter } from "@ofrecord/schemas/query";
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
import { followedCases } from "../notifications/follow.ts";
import { calendarOf } from "../organization/calendar.ts";
import {
  idKey,
  idPage,
  instantKey,
  type KeysetSort,
  pagedRows,
  pagedRowsBy,
  textKey,
} from "../pagination.ts";
import { caseIn } from "../projects.ts";
import { assignmentOpenAt, endedAt, overdueAt } from "../query/case-fields.ts";
import type { QueryTime } from "../query/compile.ts";
import { coverageOf, queryWhere } from "../query/index.ts";
import { displayNameOf, mayBeNamed } from "../records/display-name.ts";
import { PARTY } from "../records/party.ts";
import { implement, type OperationContext } from "../registry/definition.ts";
import { one, rows, type Tx } from "../session/index.ts";
import { containing, startingWith, uuidArray } from "../sql.ts";
import { actorFor } from "./actor.ts";
import { RequirementCatalog, requirementNameOf } from "./catalog.ts";
import {
  type AssignmentBase,
  caseDetail,
  DUE_SOON_HOURS,
  dueSoon,
  namedAssignment,
} from "./detail.ts";
import {
  asksAnyone,
  caseReaders,
  decidedOn,
  delegatorOf,
  inMyWork,
  uuid,
  waitingOn,
} from "./eligibility.ts";
import {
  asShown,
  type EvidenceItemRow,
  evidenceItemSelect,
  evidenceItems,
  shownEvidenceItem,
} from "./evidence-items.ts";
import { withHistorySentences } from "./history-names.ts";
import { columnValues } from "./list-columns.ts";
import { caseListDisplay } from "./list-display.ts";
import { loadCase, loadCases, readWithoutCode } from "./load-state.ts";
import { causeActorIds, causeSentence, type StoredCause } from "./no-one.ts";
import {
  assignmentColumns,
  assignmentOpenedAt,
  caseColumnsOf,
  historyColumns,
  historyCutAt,
} from "./rows.ts";
import { starterOf } from "./starter.ts";
import { caseFactsOf, keyFactsOf } from "./summary.ts";
import { unattendedAt, unattendedCauseAt } from "./unattended-at.ts";

/**
 * Case reads (docs/api-surface.md). `get-case` answers the one Case representation, CaseDetail
 * (detail.ts); lists answer table rows with the names a list shows beside their ids.
 */

/**
 * A case's own title search (docs/api-surface.md, `list-cases`; static review A7): a whole number is
 * the Case with that number; any other text is found in the title stored on the Case, whatever its
 * case, as typed or as its words in any order (the title's `search_vector`). A `%`, `_`, or
 * backslash typed stays literal. Ended cases offered as context search their titles alone.
 */
export const caseTitleSearch = (q: string | undefined): SQL => {
  if (q === undefined) return sql`true`;
  if (/^\d{1,9}$/.test(q)) return sql`c.number = ${Number(q)}`;
  return sql`(c.title ILIKE ${containing(q)} OR c.search_vector @@ websearch_to_tsquery('english', ${q}))`;
};

/**
 * What searching Cases means, the one meaning a Project's case list, the palette and the search page
 * share (wave 7, CL-7): `caseTitleSearch`, and the Parties a case names, by their display names now;
 * its open requirements' names; and whom they wait on, a person an open assignment names or the Role
 * of its pool, as Linear's list search covers an issue's content. Each set is read once, not per
 * case, and only in the Projects `within` allows (a Party may be the Organization's), so its cost is
 * the reader's own Projects': the names and Roles by their trigram indexes (0126), Project first.
 * Everything is read under the caller's row security, so a row they cannot read never matches,
 * counts, or ranks.
 */
async function caseSearch(
  ctx: OperationContext,
  q: string | undefined,
  within: (project: SQL) => SQL,
): Promise<SQL> {
  if (q === undefined || /^\d{1,9}$/.test(q)) return caseTitleSearch(q);
  const like = containing(q);
  // The Parties named so, read once for the request and passed by id: a list's page and its
  // counts then seek cases and values by uuid, leakproof, so through their indexes under row
  // security (end of wave 7; a subquery here was planned as a nested loop of every value by every
  // Party, 31 s at 20,000 cases).
  const parties = (
    await rows<{ id: string }>(
      ctx.tx,
      sql`SELECT r.id FROM records r JOIN objects o ON o.id = r.object_id AND o.is_builtin AND o.slug = ${PARTY.slug}
           WHERE (r.project_id IS NULL OR ${within(sql`r.project_id`)}) AND r.id IN ${mayBeNamed(like, sql`SELECT o.id FROM objects o WHERE o.is_builtin AND o.slug = ${PARTY.slug}`)}
             AND ${displayNameOf(sql`r.id`, null)} ILIKE ${like}`,
    )
  ).map((r) => r.id);
  const named = uuidArray(parties);
  const naming = parties.length
    ? sql`(c.record_id = ANY(${named})
      OR c.id IN (SELECT v.case_id FROM attribute_values v WHERE v.active_until IS NULL AND v.case_id IS NOT NULL AND v.reference_record_id = ANY(${named}))
      OR c.record_id IN (SELECT v.record_id FROM attribute_values v WHERE v.active_until IS NULL AND v.record_id IS NOT NULL AND v.reference_record_id = ANY(${named})))`
    : sql`false`;
  const requirement = sql`c.id IN (SELECT r.case_id FROM case_requirements r
      WHERE ${within(sql`r.project_id`)} AND r.status = 'open' AND r.name ILIKE ${like})`;
  const waited = sql`c.id IN (SELECT a.case_id FROM assignments a
      WHERE ${within(sql`a.project_id`)} AND a.status = 'open'
        AND (a.assignee_role ILIKE ${like} OR a.assignee_actor_id IN (SELECT ac.id FROM actors ac WHERE ac.display_name ILIKE ${like})))`;
  return sql`(${caseTitleSearch(q)} OR ${naming} OR ${requirement} OR ${waited})`;
}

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
  return new Map(found.map((v) => [v.id, StoredProcessDefinition.parse(v.definition)]));
}

/** The catalog of one Case Requirement row: its version's definition, then the spec it was added with. */
export const rowCatalog = (
  definition: ProcessDefinition | undefined,
  requirementId: string,
  spec: Requirement | null,
) => RequirementCatalog.of(definition, spec ? [{ kind: "added", requirementId, spec }] : []);

interface ListedCase {
  title: string;
  /** The Member an App filed the case for, whom its Role pools ask as its starter. */
  requested_for_actor_id: string | null;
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
    /** Its name as the evaluation stored it. */
    name: string | null;
    /** Whether no one can act on it at the list's instant, the engine's stored verdict, and why. */
    unattended: boolean;
    cause: StoredCause | null;
    /** How many have decided it in a way that counts, each person once. */
    decided: number;
  }[];
  overdue: boolean;
  unread_comments: number;
  following: boolean;
}

// A Stage is active when its entry Milestone is reached (or it has none), its completion Milestone
// is not, and the Case has not ended; the last history row at the list's instant says which.
const lastEntryJoin = (env: ListEnv) => sql`LEFT JOIN LATERAL (
           SELECT h.milestones_after, h.process_version_id FROM case_history h
            WHERE h.case_id = c.id${env.asOf ? sql` AND h.occurred_at <= ${env.at}::timestamptz` : sql``}
            ORDER BY h.sequence DESC LIMIT 1
         ) last ON true`;
const activeStages = (env: ListEnv) => sql`LEFT JOIN LATERAL (
           SELECT jsonb_agg(jsonb_build_object('id', st.stage->>'id', 'name', st.stage->>'name') ORDER BY st.ordinality) AS active_stages
             FROM process_versions pv, jsonb_array_elements(COALESCE(pv.definition->'stages', '[]'::jsonb)) WITH ORDINALITY AS st(stage, ordinality)
            WHERE pv.id = ${env.asOf ? sql`COALESCE(last.process_version_id, c.process_version_id)` : sql`c.process_version_id`} AND NOT ${endedAt(env)}
              AND (st.stage->>'entersWhen' IS NULL OR (st.stage->>'entersWhen') = ANY(COALESCE(last.milestones_after, '{}')))
              AND NOT ((st.stage->>'completesAt') = ANY(COALESCE(last.milestones_after, '{}')))
         ) s ON true`;

/** The instant a case list reads: now, or `as_of`. */
export type ListEnv = QueryTime;
export const nowEnv = (ctx: OperationContext): ListEnv => ({ at: ctx.now, asOf: false });

/**
 * A Case's columns at the list's instant: now, the row as it stands; as of an earlier instant, its
 * state, end, version, Process version, and last change as they were, from the history.
 */
const caseColumnsAt = (env: ListEnv) => {
  if (!env.asOf) return caseColumnsOf(sql`c`);
  const at = sql`${env.at}::timestamptz`;
  return sql`c.id, c.project_id, c.process_id, COALESCE(last.process_version_id, c.process_version_id) AS process_version_id, c.record_id, c.intake_form_response_id, c.number,
    (SELECT COALESCE(max(h.sequence), 0)::int FROM case_history h WHERE h.case_id = c.id AND h.occurred_at <= ${at}) AS version,
    CASE WHEN ${endedAt(env)} THEN c.final_state END AS final_state, c.started_at, CASE WHEN ${endedAt(env)} THEN c.ended_at END AS ended_at, c.created_at,
    COALESCE((SELECT max(h.occurred_at) FROM case_history h WHERE h.case_id = c.id AND h.occurred_at <= ${at}), c.created_at) AS updated_at, c.created_by_actor_id, c.requested_for_actor_id, ${starterOf(sql`c`)} AS started_by_actor_id,
    CASE WHEN c.external_source IS NULL THEN NULL ELSE jsonb_build_object('source', c.external_source, 'id', c.external_id, 'url', c.external_url, 'app', c.external_app) END AS external_ref`;
};

/**
 * A case list's rows with what each summary is built from, from the projections (docs/api-surface.md,
 * `list-cases`), in one query: the active Stages, and open Assignments grouped per Case Requirement
 * for what is waited on and by whom. `keys` follows the title in the SELECT list, and `joins` adds
 * what a list's order or filter reads.
 */
export const caseListRows = (
  ctx: OperationContext,
  keys: SQL,
  joins: SQL = sql``,
  env: ListEnv = nowEnv(ctx),
) =>
  sql`SELECT ${caseColumnsAt(env)}, c.title${keys}, pr.name AS process_name,
             COALESCE(s.active_stages, '[]'::jsonb) AS active_stages,
             COALESCE(o.open_requirements, '[]'::jsonb) AS open_requirements,
             ${overdueAt(env)} AS overdue,
             ${env.asOf ? sql`0` : unreadCount(ctx.actor.id, sql`c.id`)} AS unread_comments,
             ${env.asOf ? sql`false` : sql`(c.id IN ${followedCases(ctx.actor.id)})`} AS following
        FROM cases c
        JOIN processes pr ON pr.id = c.process_id
        ${lastEntryJoin(env)}
        ${activeStages(env)}
        ${joins}
        LEFT JOIN LATERAL (
          SELECT jsonb_agg(jsonb_build_object('id', q.requirement_id, 'spec', q.spec, 'due_at', q.due_at, 'actor_ids', q.actor_ids, 'role', q.role, 'waiting_on_you', q.waiting_on_you, 'roles', q.roles, 'name', q.name, 'unattended', q.unattended, 'cause', q.cause, 'decided', q.decided)) AS open_requirements
            FROM (
              SELECT cr.requirement_id, cr.spec, cr.due_at, cr.name,
                     ${unattendedAt(env.asOf ? env.at : undefined)} AS unattended,
                     ${unattendedCauseAt(env.asOf ? env.at : undefined)} AS cause,
                     COALESCE(array_agg(a.assignee_actor_id) FILTER (WHERE a.assignee_actor_id IS NOT NULL), '{}') AS actor_ids,
                     max(a.assignee_role) AS role,
                     bool_or(COALESCE(${waitingOn(uuid(ctx.actor.id))}, false)) AS waiting_on_you,
                     COALESCE(array_agg(DISTINCT a.assignee_role) FILTER (WHERE a.assignee_role IS NOT NULL AND ${asksAnyone}), '{}') AS roles,
                     ${decidedOn(env.at)} AS decided
                FROM assignments a JOIN case_requirements cr ON cr.id = a.case_requirement_id
               WHERE a.case_id = c.id AND ${assignmentOpenAt(env)}
               GROUP BY cr.id
            ) q
        ) o ON true`;

/** Whether a Requirement's deadline is a day: counted from a fact or in business days. */
const endsDay = (spec: Pick<Requirement, "deadlineFrom" | "deadlineBusinessDays"> | undefined) =>
  spec?.deadlineFrom !== undefined || spec?.deadlineBusinessDays !== undefined;

export type ListedRow = z.input<typeof CaseRow> & ListedCase;

/**
 * One open requirement of a list row as the list answers it: its name, its deadline in the
 * engine's words, and whom it waits on, in full and short, or why no one can act on it.
 */
function listedRequirement(
  q: ListedCase["open_requirements"][number],
  env: {
    catalog: ReturnType<typeof rowCatalog>;
    reader: string;
    actors: Record<string, string>;
    /** Whether the reader manages assignments where the case is, who alone is told why (CL-1). */
    manages: boolean;
    zone: string;
    at: Date;
    /** While every person it asks waits for their access code: who sets it (wave 7). */
    held?: { setters: string[] } | undefined;
  },
) {
  const { catalog, zone, at, held } = env;
  const dueAt = q.due_at ? new Date(q.due_at) : null;
  const day = endsDay(catalog.spec(q.id));
  // No one can act by the engine's verdict, so whom it waits on is no one, whatever the pools say.
  const noOne = q.unattended;
  const asked = noOne ? [] : [...q.actor_ids].sort(byCodeUnit);
  // An ask held for its code waits on whoever sets it, as the case page's headline says.
  const actorIds = held ? [...held.setters].sort(byCodeUnit) : asked;
  const waiting = {
    actorIds,
    role: !noOne && q.roles.length ? joinNames([...q.roles].sort(byCodeUnit), "or") : null,
    poolAsksReader: !noOne && q.waiting_on_you,
    reader: env.reader,
    actors: env.actors,
    // The decisions it still needs, which join whom it waits on as the case page does.
    pending: pendingOf(catalog.spec(q.id)?.satisfiedBy, q.decided),
  };
  return {
    id: q.id,
    name: requirementNameOf(q.name, catalog, q.id),
    due_at: dueAt?.toISOString() ?? null,
    due_text: dueAt && dueText(dueAt, day, zone),
    due_short: dueAt && dueShort(dueAt, day, zone, at),
    overdue: dueAt !== null && dueAt.getTime() < at.getTime(),
    waiting_on_actor_ids: actorIds,
    waiting_on_role: q.role,
    waiting_on_you: held ? held.setters.includes(env.reader) : q.waiting_on_you,
    waiting_on: held
      ? `waiting on ${codeHoldWords({ held: asked, setters: held.setters, actors: env.actors, reader: env.reader })}`
      : waitingOnPhrase(waiting),
    waiting_on_short: waitingOnShort(waiting),
    no_one_able: noOne,
    // Why is for whoever can fix it; everyone else reads that it waits on no one.
    no_one_able_reason: noOne && q.cause && env.manages ? causeSentence(q.cause, env.actors) : null,
  };
}

/**
 * Of a row's open requirements, those asking for an access code whose every person waits for it,
 * each with who sets it: the people the open task to set it asks (wave 7; engine `heldWords`).
 */
function heldAsks(
  open: ListedCase["open_requirements"],
  definition: ProcessDefinition | undefined,
  withoutCode: readonly string[],
): Map<string, { setters: string[] }> {
  const specOf = (q: (typeof open)[number]) => rowCatalog(definition, q.id, q.spec).spec(q.id);
  const setters = new Map<string, string[]>();
  for (const q of open) {
    const target = specOf(q)?.completedBy?.setAccessCode;
    if (target) setters.set(target, [...(setters.get(target) ?? []), ...q.actor_ids]);
  }
  const out = new Map<string, { setters: string[] }>();
  for (const q of open) {
    const people = q.actor_ids;
    if (!specOf(q)?.requireAccessCode || !people.length) continue;
    if (!people.every((id) => withoutCode.includes(id))) continue;
    out.set(q.id, { setters: [...new Set(people.flatMap((id) => setters.get(id) ?? []))] });
  }
  return out;
}

/** A page of case-list rows as the list answers them, each summary named for the caller. */
export async function caseListItems(ctx: OperationContext, found: ListedRow[], at = ctx.now) {
  const definitions = await definitionsOf(
    ctx.tx,
    found.map((c) => c.process_version_id),
  );
  // The Actors the page's requirements wait on, and the starters of cases only a starter could
  // act on, named in one read for every row.
  const named = [
    ...new Set(
      found.flatMap((c) => [
        ...c.open_requirements.flatMap((q) => q.actor_ids),
        ...c.open_requirements.flatMap((q) => causeActorIds(q.cause ?? null)),
      ]),
    ),
  ];
  const actors = await actorNames(ctx.tx, named);
  const parties = await participantParties(ctx.tx, named);
  // A deadline that is a day is named in the Organization's zone (docs/process-definition.md).
  const zone =
    (await calendarOf(ctx.tx, { organizationId: ctx.session.organizationId }))?.timeZone ?? "UTC";
  // Who on each case waits for their access code, as the engine reads it (wave 7).
  const withoutCode = await readWithoutCode(
    ctx.tx,
    found.map((c) => c.id),
    null,
  );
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
  return found.map(
    ({ process_name, active_stages, open_requirements, overdue, following, ...row }) => {
      const definition = definitions.get(row.process_version_id);
      const order = new Map(definition?.requirements.map((r, n) => [r.id, n]));
      const held = heldAsks(open_requirements, definition, withoutCode.get(row.id) ?? []);
      const requirements = open_requirements.map((q) =>
        listedRequirement(q, {
          catalog: rowCatalog(definition, q.id, q.spec),
          reader: ctx.actor.id,
          actors: namesFor(row.title),
          manages: ctx.permissions.project(row.project_id).has(permissions.manageAssignments),
          zone,
          at,
          held: held.get(q.id),
        }),
      );
      // In definition order, then the Requirements added by command by code unit.
      const rank = (id: string) => order.get(id) ?? Number.MAX_SAFE_INTEGER;
      requirements.sort((a, b) => rank(a.id) - rank(b.id) || byCodeUnit(a.id, b.id));
      return {
        ...row,
        process_name,
        summary: { active_stages, open_requirements: requirements, overdue, following },
      };
    },
  );
}

/** What the case list filters on: a View's filters, the tree, the search, and a Process version. */
type CaseListFilter = z.infer<typeof contracts.caseListFilter> & {
  process_version_id?: string | undefined;
};

/**
 * The case list's filter over Case `c` (docs/api-surface.md, `list-cases`): the flat filters,
 * which name conditions of the case query (`legacyCaseFilter`), and the filter tree, compiled by
 * the one case query at the list's instant, with the search. One predicate for `list-cases` and
 * the Cases a package of several resolves.
 */
export async function caseListWhere(
  ctx: OperationContext,
  projectId: string,
  input: CaseListFilter,
  asOf: Date | null = null,
) {
  const query = await queryWhere(ctx, {
    subject: "cases",
    place: { projectId },
    filters: [
      { filter: allOf(...legacyCaseFilter(input)), path: [] },
      ...(input.filter ? [{ filter: input.filter, path: ["filter"] }] : []),
    ],
    asOf,
  });
  return {
    ...query,
    where: sql`c.project_id = ${projectId} AND ${query.where} AND ${await caseSearch(ctx, input.q, (p) => sql`${p} = ${projectId}`)}`,
  };
}

/** A Case's timeliness as a group heading reads it. */
const timelinessNames: Record<(typeof caseTimeliness)[number], string> = {
  overdue: "Overdue",
  due_within_day: "Due within a day",
  due_within_week: "Due within a week",
  not_due: "Not due yet",
  no_due: "Nothing due",
};

/** A group's name as a heading reads it: a state's or a timeliness's words, or the name the query read. */
const groupName = (grouping: string, key: string, name: string) =>
  grouping === "final_state"
    ? (stateNames[key as (typeof caseStates)[number]] ?? name)
    : grouping === "timeliness"
      ? (timelinessNames[key as (typeof caseTimeliness)[number]] ?? name)
      : name;

type GroupCount = { key: string; name: string; total: number; shared: number };
type SubGroupCount = GroupCount & { sub_key: string; sub_name: string };

/**
 * How many Cases each group, and each sub-group within it, holds, in the list's group order, with
 * how many of them also show in another group (a grouping by a field of several values places a
 * Case in each), and how many Cases the list holds, each once; read on the first page alone.
 */
async function groupCounts(
  ctx: OperationContext,
  where: SQL,
  env: ListEnv,
  display: ReturnType<typeof caseListDisplay>,
) {
  const { group, subGroup } = display;
  // Each heading's order keys selected once, so grouping and ordering read the same columns.
  const groupRanks = (group?.keys ?? []).map((k) => k.column);
  const subRanks = (subGroup?.keys ?? []).map((k) => k.column);
  const ranks = [...groupRanks, ...subRanks];
  const named = ranks.map((_, i) => sql.raw(`r${i}`));
  const rankColumns = ranks.map((rank, i) => sql`, ${rank} AS ${named[i]}`);
  const placed = sql`WITH p AS (
          SELECT c.id AS case_id, ${group?.key ?? sql`''`} AS key, ${group?.name ?? sql`''`} AS name,
                 ${subGroup?.key ?? sql`''`} AS sub_key, ${subGroup?.name ?? sql`''`} AS sub_name${sql.join(rankColumns, sql``)}
            FROM cases c JOIN processes pr ON pr.id = c.process_id ${lastEntryJoin(env)} ${display.joins}
           WHERE ${where}),
        n AS (SELECT case_id, count(DISTINCT key) AS groups FROM p GROUP BY case_id),
        m AS (SELECT case_id, key, count(DISTINCT sub_key) AS subs FROM p GROUP BY case_id, key)`;
  const by = (list: SQL[]) =>
    sql.join(
      list.map((n) => sql`, ${n}`),
      sql``,
    );
  const order = (list: SQL[]) => (list.length ? sql.join(list, sql`, `) : sql`1`);
  const groupNamed = named.slice(0, groupRanks.length);
  const groups = await rows<GroupCount>(
    ctx.tx,
    sql`${placed}
        SELECT key, name, count(DISTINCT p.case_id)::int AS total,
               count(DISTINCT p.case_id) FILTER (WHERE n.groups > 1)::int AS shared
          FROM p JOIN n USING (case_id)
         GROUP BY key, name${by(groupNamed)} ORDER BY ${order(groupNamed)}`,
  );
  const subs = subGroup
    ? await rows<SubGroupCount>(
        ctx.tx,
        sql`${placed}
            SELECT key, name, sub_key, sub_name, count(DISTINCT p.case_id)::int AS total,
                   count(DISTINCT p.case_id) FILTER (WHERE m.subs > 1)::int AS shared
              FROM p JOIN m USING (case_id, key)
             GROUP BY key, name, sub_key, sub_name${by(named)} ORDER BY ${order(named)}`,
      )
    : null;
  const [counted] = await rows<{ total: number }>(
    ctx.tx,
    sql`${placed} SELECT count(DISTINCT case_id)::int AS total FROM p`,
  );
  return { groups, subs, total: counted?.total ?? 0 };
}

/** The group totals a grouped list answers, each group once, and its sub-groups, in order. */
function totalsOf(
  input: { group: string; sub_group?: string | undefined },
  counts: Awaited<ReturnType<typeof groupCounts>>,
) {
  const sub = input.sub_group;
  return {
    group_totals:
      input.group === "none"
        ? null
        : counts.groups.map((g) => ({ ...g, name: groupName(input.group, g.key, g.name) })),
    sub_group_totals:
      sub === undefined || input.group === "none" || !counts.subs
        ? null
        : counts.subs.map((c) => ({
            group_key: c.key,
            key: c.sub_key,
            name: groupName(sub, c.sub_key, c.sub_name),
            total: c.total,
            shared: c.shared,
          })),
  };
}

const listCases = implement(contracts.listCases, {
  scope: "project",
  handler: (ctx, input) => readCaseList(ctx, input),
});

/**
 * The case list as `list-cases` answers it, and, for a list's export of a selection (wave 7,
 * RL-1), only the cases `only` names among those it would answer.
 */
export async function readCaseList(
  ctx: OperationContext,
  input: z.output<typeof contracts.listCases.input>,
  only?: readonly string[],
): Promise<z.input<typeof contracts.listCases.output>> {
  // Without JIT, as `list-records` reads (DECISIONS.md): the summaries' many subqueries push the
  // planner's estimate past `jit_above_cost`, and compiling them cost 2.3 s a page of 200 that runs
  // in 43 ms (end of wave 7, 20,000 cases).
  await ctx.tx.execute(sql`SET LOCAL jit = off`);
  const asOf = input.as_of ?? null;
  const listed = await caseListWhere(ctx, input.project_id, input, asOf);
  const { env, catalog } = listed;
  const where = only ? sql`${listed.where} AND c.id = ANY(${uuidArray([...only])})` : listed.where;
  const display = caseListDisplay(input, env, catalog, contracts.listCases.name);
  const groupColumns = sql`, ${display.group?.key ?? sql`NULL`} AS group_key, ${display.subGroup?.key ?? sql`NULL`} AS sub_group_key`;
  // The page first, by its keys alone, then the summaries of its own cases: a page costs its rows,
  // not every row after its cursor, which an order the index cannot give (as of an instant, or by
  // a value) otherwise built them all for (end of wave 7: 8.7 s a page of 500 as of an instant).
  const paged = await pagedRowsBy<{
    id: string;
    group_key: string | null;
    sub_group_key: string | null;
  }>(
    ctx.tx,
    input,
    display.sort,
    (p) =>
      sql`SELECT c.id${p.keys}${groupColumns} FROM cases c JOIN processes pr ON pr.id = c.process_id
           ${lastEntryJoin(env)} ${display.joins} WHERE ${where} AND ${p.after} ${p.tail}`,
  );
  const ids = [...new Set(paged.items.map((row) => row.id))];
  const built = ids.length
    ? await rows<ListedRow>(
        ctx.tx,
        sql`${caseListRows(ctx, sql``, sql``, env)} WHERE c.id = ANY(${uuidArray(ids)})`,
      )
    : [];
  const byId = new Map(built.map((row) => [row.id, row]));
  const found = {
    ...paged,
    items: paged.items.flatMap((row) => {
      const listed = byId.get(row.id);
      return listed
        ? [{ ...listed, group_key: row.group_key, sub_group_key: row.sub_group_key }]
        : [];
    }),
  };
  const counts = input.cursor === undefined ? await groupCounts(ctx, where, env, display) : null;
  const total = counts ? counts.total : null;
  const items = await caseListItems(
    ctx,
    found.items.map(({ group_key: _g, sub_group_key: _s, ...row }) => row),
    env.at,
  );
  const keysBy = (key: "group_key" | "sub_group_key") =>
    Object.fromEntries(found.items.map((row) => [row.id, row[key] ?? ""]));
  const columns = input.columns?.length
    ? Object.fromEntries(await columnValues(ctx, found.items, input.columns, catalog, asOf))
    : null;
  return {
    ...found,
    total,
    coverage: total === null ? null : coverageOf("cases", total, asOf, env.timeZone),
    ...(counts ? totalsOf(input, counts) : { group_totals: null, sub_group_totals: null }),
    group_keys: display.group ? keysBy("group_key") : null,
    sub_group_keys: display.subGroup ? keysBy("sub_group_key") : null,
    // A Case is a row in each of its groups: each row's group, in the page's order.
    placements: display.many
      ? found.items.map((row) => ({
          id: row.id,
          group_key: row.group_key ?? "",
          sub_group_key: row.sub_group_key ?? "",
        }))
      : null,
    column_values: columns,
    items,
  };
}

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
        ? refusals.ended(
            evaluation.ended.state,
            new Date(evaluation.ended.at),
            loaded.state.calendar?.timeZone,
          ).message
        : null,
    };
  },
});

const getCaseHistory = implement(contracts.getCaseHistory, {
  scope: "project",
  async handler(ctx, input) {
    const c = await caseIn(ctx.tx, input);
    const found = await idPage<
      Omit<z.input<typeof HistoryEntryPublic>, keyof HistoryNameFields | "sentence">
    >(
      ctx.tx,
      input,
      contracts.getCaseHistory.name,
      sql`${historyColumns} FROM case_history h LEFT JOIN case_requirements cr ON cr.id = h.case_requirement_id`,
      sql`h.case_id = ${c.id} AND ${historyCutAt(c.id, input.as_of ?? null)}`,
      sql`h.id`,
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
    return {
      ...shownEvidenceItem(item, evidenceStanding(loaded.state), loaded.state.names.actors),
      checks: checks.of(item),
    };
  },
});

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
  if (sort === "opened")
    return { name, direction, keys: [instantKey(assignmentOpenedAt), idKey(sql`a.id`)] };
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
 * The Requirement's name as its row keeps it, as `rowCatalog` finds it (the spec its row was added
 * with, then its version's definition), then its id.
 */
const requirementName = sql`COALESCE(cr.name, cr.requirement_id)`;

/** Hours before a deadline an open Assignment is due soon, as `dueSoon` counts them. */
const dueSoonEnd = (now: Date) => new Date(now.getTime() + DUE_SOON_HOURS * 3_600_000);

/** The deadline group, as the row's `overdue` and `due_soon` read it at `now`; a paused deadline is later. */
const dueGroup = (group: (typeof assignmentDueGroups)[number], now: Date): SQL => {
  const running = sql`cr.paused_at IS NULL AND`;
  if (group === "overdue") return sql`(${running} cr.due_at < ${now})`;
  if (group === "due_soon")
    return sql`(${running} cr.due_at >= ${now} AND cr.due_at <= ${dueSoonEnd(now)})`;
  return sql`(cr.paused_at IS NOT NULL OR cr.due_at IS NULL OR cr.due_at > ${dueSoonEnd(now)})`;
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
      input.whose
        ? input.whose === "shared"
          ? sql`a.assignee_actor_id IS NULL`
          : sql`a.assignee_actor_id IS NOT NULL`
        : sql`true`,
      input.mine ? inMyWork(ctx.actor.id, ctx.now) : sql`true`,
    ],
    sql` AND `,
  );
}

type ListedAssignment = AssignmentBase & {
  project_id: string;
  requirement_kind: RequirementKind;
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
             c.number AS case_number, c.title AS case_title, c.process_version_id, ${assignmentOpenedAt} AS since,
             c.process_id, pr.name AS process_name,
             ${unreadCount(ctx.actor.id, sql`a.case_id`)} AS unread_comments,
             ${mine ? sql`CASE WHEN ${waitingOn(uuid(ctx.actor.id))} THEN NULL ELSE ${delegatorOf(ctx.actor.id, ctx.now)} END` : sql`NULL::uuid`} AS on_behalf_of
        FROM ${assignmentTables}
        JOIN processes pr ON pr.id = c.process_id`;

/**
 * Assignment rows as `list-assignments` answers them: what each asks of the reader, the day its
 * deadline names, and its case's lead facts, the page's cases read together, each table once.
 */
async function assignmentItems(ctx: OperationContext, found: ListedAssignment[]) {
  const loaded = await loadCases(
    ctx,
    found.map((a) => a.case_id),
  );
  const cases = [...loaded.values()];
  // The Process's key facts lead, as its notices and emailed pages show them (INB-X2); without
  // them the first facts besides the title. A row shows two.
  const facts = await caseFactsOf(ctx.tx, cases);
  const read = new Map(
    cases.map((l, i) => [
      l.row.id,
      {
        asks: asks(l.state, ctx.now, actorFor(ctx, l.projectId)),
        // The key facts first, then the rest, so a process naming one key fact still shows two (review N5).
        facts: (({ key, rest }) => [...key, ...rest])(
          keyFactsOf(facts[i] ?? [], l.definition.keyFacts),
        )
          .slice(0, 2)
          .map((f) => ({ label: f.label, text: f.value })),
      },
    ]),
  );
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
              rowCatalog(loaded.get(row.case_id)?.definition, row.requirement_id, spec).name(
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
        due_on: asked?.dueOn ?? null,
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
 * cannot read left out (ADR 0011, the delta).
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

/** Cases by id as `list-cases` answers them, those the caller cannot read left out (ADR 0011). */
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

/**
 * How well a case matches `q`, lowest first, the one order `search-cases` ranks by across Projects:
 * the number typed, a title starting with the text, a title holding it, the words in any order,
 * then a match in what it names or waits on.
 */
const searchRank = (q: string): SQL => {
  if (/^\d{1,9}$/.test(q)) return sql`0`;
  return sql`CASE WHEN c.title ILIKE ${startingWith(q)} THEN 1 WHEN c.title ILIKE ${containing(q)} THEN 2
    WHEN ${caseTitleSearch(q)} THEN 3 ELSE 4 END`;
};

const searchCases = implement(contracts.searchCases, {
  scope: "handler",
  async handler(ctx, input) {
    await ctx.tx.execute(sql`SET LOCAL jit = off`);
    // The cases of this Organization's open Projects the reader can read: what the palette and
    // the search page can draw, so the count is what they could show (an archived Project's cases
    // are read by address).
    const where = sql`c.organization_id = ${ctx.session.organizationId}
      AND ${ctx.permissions.projectFilter("project.read", sql`c.project_id`)}
      AND EXISTS (SELECT 1 FROM projects p WHERE p.id = c.project_id AND p.archived_at IS NULL)
      AND ${await caseSearch(ctx, input.q, (p) => ctx.permissions.projectFilter("project.read", p))}`;
    // Ranked and cut to the page first, so the summaries are built for the rows answered alone.
    const best = await rows<{ id: string; search_rank: number }>(
      ctx.tx,
      sql`SELECT c.id, ${searchRank(input.q)} AS search_rank FROM cases c WHERE ${where}
           ORDER BY search_rank, (c.final_state IS NOT NULL), c.updated_at DESC, c.id
           LIMIT ${input.limit}`,
    );
    const ids = best.map((b) => b.id);
    const found = ids.length
      ? await rows<ListedRow>(
          ctx.tx,
          sql`${caseListRows(ctx, sql``)} WHERE c.id = ANY(${uuidArray(ids)})`,
        )
      : [];
    const byId = new Map(found.map((row) => [row.id, row]));
    const counted = await one<{ total: number }>(
      ctx.tx,
      sql`SELECT count(*)::int AS total FROM cases c WHERE ${where}`,
    );
    return {
      items: await caseListItems(
        ctx,
        ids.flatMap((id) => byId.get(id) ?? []),
      ),
      total: counted?.total ?? 0,
    };
  },
});

export const caseReadOperations = [listCases, searchCases];

/** The reads of one Case and of its rows, after `count-case-values` (value-counts.ts). */
export const caseRowReadOperations = [
  getCase,
  explainCase,
  getCaseHistory,
  listCaseReaders,
  listEvidence,
  getEvidence,
  listAssignments,
  getAssignment,
];
