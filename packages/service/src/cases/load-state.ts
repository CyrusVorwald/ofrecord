import type {
  CaseState,
  Change,
  Decision,
  Delegation,
  EvidenceItem,
  Names,
  PolicyVersion,
  Reassignment,
} from "@ofrecord/engine";
import { endOf, historyCommand, type WorkingCalendar } from "@ofrecord/engine";
import {
  type CaseRow,
  type EvidenceKind,
  HistoryDetail,
  ProcessDefinition,
  type Requirement,
} from "@ofrecord/schemas";
import { type SQL, sql } from "drizzle-orm";
import { notFound } from "../errors.ts";
import { labelled } from "../members.ts";
import {
  type AttributeDef,
  attributesOfObject,
  attributesOfProcess,
  effectiveValues,
  toLiteral,
} from "../records/values.ts";
import type { ServiceDefaults } from "../registry/definition.ts";
import { one, rows, type Tx } from "../session/index.ts";
import { textArray } from "../sql.ts";
import { caseRowAsOf } from "./as-of.ts";
import { RequirementCatalog } from "./catalog.ts";
import { delegationStands, type PartyFacts, resolveEligibility } from "./eligibility.ts";
import { caseColumns, historyColumns, historyCutAt } from "./rows.ts";

/**
 * Everything the engine reads about one Case, assembled from the tables (docs/case-model.md,
 * Evaluation; docs/data-model.md rule 4): changes and openings from the history detail, never from
 * the projection columns; supersession derived by the engine, never read from the pointers.
 */
export interface LoadedCase {
  row: CaseRow;
  /** The title stored on the Case now (docs/data-model.md: a projection of its Record's display name). */
  title: string;
  projectId: string;
  definition: ProcessDefinition;
  versionNumber: number;
  processObjectId: string;
  processName: string;
  attributes: AttributeDef[];
  /** Each Attribute's value, by slug, as the Case holds it at the instant read. */
  values: Record<string, unknown>;
  state: CaseState;
  /** Definition Requirement id to the `case_requirements` row id. */
  requirementRowIds: Map<string, string>;
  /** The history read, in order: with every public column when loaded `withHistory`. */
  history: readonly unknown[];
}

interface HistoryRow {
  id: string;
  sequence: number;
  command: string;
  authority: string;
  process_version_id: string;
  case_requirement_id: string | null;
  occurred_at: Date;
  detail: unknown;
  attribute_slug: string | null;
}

/** The case's working calendar as the state carries it: absent when it counts in UTC, every day. */
const calendarPart = (calendar: WorkingCalendar | null) => (calendar ? { calendar } : {});

export async function loadCase(
  /**
   * The transaction, the clock's instant the Project's delegations are read at, unless `asOf`, and
   * the deployment's defaults, without participant links asking no Party's people (2); a read
   * outside an operation, as a projection report, passes none and reads them as on.
   */
  { tx, now, defaults }: { tx: Tx; now: Date; defaults?: ServiceDefaults | undefined },
  input: {
    caseId: string;
    projectId?: string;
    forUpdate?: boolean;
    asOf?: Date;
    /** The Organization's names, when a read of several Cases has read them once for all. */
    names?: OrganizationNames;
    /** Reads every column of the history, which `history` answers, for the Audit package. */
    withHistory?: boolean;
  },
): Promise<LoadedCase> {
  // The processes row is read, not locked.
  const found = await one<
    CaseRow & {
      started_at: Date;
      ended_at: Date | null;
      process_object_id: string;
      process_name: string;
      title: string;
      calendar: WorkingCalendar | null;
    }
  >(
    tx,
    sql`SELECT ${caseColumns}, cases.title, cases.calendar, p.object_id AS process_object_id, p.name AS process_name FROM cases JOIN processes p ON p.id = cases.process_id
         WHERE cases.id = ${input.caseId} ${input.forUpdate ? sql`FOR UPDATE OF cases` : sql``}`,
  );
  if (!found || (input.projectId && found.project_id !== input.projectId)) {
    throw notFound("That case was not found.");
  }
  const {
    process_object_id: processObjectId,
    process_name: processName,
    title,
    calendar: caseCalendar,
    ...row
  } = found;
  const asOf = input.asOf ?? null;
  // A Case read as of an instant before it started did not exist yet.
  if (asOf && asOf < row.started_at) throw notFound("That case was not found.");
  // As of an instant, the history is the prefix up to the last entry recorded by then: a cut by
  // sequence, so the entries, Decisions, and Evidence read below always agree with one another.
  // With every column a public entry has, when the caller prints the history too.
  const columns = input.withHistory
    ? sql`${historyColumns}, h.case_requirement_id`
    : sql`h.id, h.sequence::int AS sequence, h.command, h.authority, h.process_version_id, h.case_requirement_id, h.occurred_at, h.detail`;
  const history = await rows<HistoryRow>(
    tx,
    sql`SELECT ${columns}, a.slug AS attribute_slug
          FROM case_history h
          LEFT JOIN case_requirements cr ON cr.id = h.case_requirement_id
          LEFT JOIN attribute_values v ON v.id = h.attribute_value_id
          LEFT JOIN attributes a ON a.id = v.attribute_id
         WHERE h.case_id = ${row.id} AND ${historyCutAt(row.id, asOf)}
         ORDER BY h.sequence`,
  );
  const lastEntry = history[history.length - 1];
  // As of an instant, the definition is the one in force at the last entry by then, not today's
  // pointer, so a Case read as of before a migration shows the version it ran under.
  const processVersionId =
    asOf && lastEntry ? lastEntry.process_version_id : row.process_version_id;
  const version = await one<{ definition: unknown; version_number: number }>(
    tx,
    sql`SELECT definition, version_number FROM process_versions WHERE id = ${processVersionId}`,
  );
  if (!version) throw notFound("That case was not found.");
  const definition = ProcessDefinition.parse(version.definition);
  const attributes = [
    ...(await attributesOfObject(tx, processObjectId)),
    ...(await attributesOfProcess(tx, row.process_id)),
  ];

  const lastSequence = lastEntry?.sequence ?? 0;
  const requirementRows = await rows<{ id: string; requirement_id: string }>(
    tx,
    sql`SELECT id, requirement_id FROM case_requirements WHERE case_id = ${row.id}`,
  );
  const requirementRowIds = new Map(requirementRows.map((r) => [r.requirement_id, r.id]));
  const definitionIdOf = new Map(requirementRows.map((r) => [r.id, r.requirement_id]));

  const { changes, openedAt, reassignments, factChanges } = readHistory(history, definitionIdOf);
  const calendar = await calendarAt(tx, history, { caseId: row.id, asOf, kept: caseCalendar });
  const decisions = await readDecisions(tx, row.id, lastSequence);
  const { evidence, documentNames } = await readEvidence(tx, row.id, lastSequence, asOf);
  const values = await effectiveValues(tx, row, attributes, asOf);
  const facts: CaseState["facts"] = Object.fromEntries(
    attributes.map((a) => [a.slug, toLiteral(a, values[a.slug] ?? null)]),
  );
  const { policies, eligibility, plannable, escalationEligibility, names } = await engineContext(
    tx,
    row.project_id,
    row.created_by_actor_id,
    definition,
    attributes,
    changes,
    { facts, links: defaults?.external_participant_links ?? true },
    documentNames,
    input.names,
  );

  const delegations = await projectDelegations(tx, row.project_id, asOf, now);
  const ended = endOf(changes);
  const state: CaseState = {
    definition,
    facts,
    factChanges,
    evidence,
    decisions,
    changes,
    reassignments,
    openedAt,
    policies,
    eligibility,
    plannable,
    escalationEligibility,
    delegations,
    names,
    lastSequence,
    submitterId: row.created_by_actor_id,
    ...calendarPart(calendar),
  };
  return {
    row: asOf
      ? caseRowAsOf(row, {
          lastSequence,
          lastAt: lastEntry?.occurred_at ?? null,
          processVersionId,
          ended,
        })
      : row,
    title,
    projectId: row.project_id,
    definition,
    versionNumber: version.version_number,
    processObjectId,
    processName,
    attributes,
    values,
    state,
    requirementRowIds,
    history,
  };
}

/** A recount onto another working calendar, as an entry's detail records it; null is UTC, every day. */
type Recount = NonNullable<HistoryDetail["calendar"]>;

/**
 * The working calendar in force at the end of the history read (docs/process-definition.md,
 * Deadlines): the one its latest recount moved the Case onto; before any, what the first recount
 * after the cut moved it from; with none at all, the one the Case keeps. Only a read as of an
 * instant can have a recount after its cut.
 */
async function calendarAt(
  tx: Tx,
  history: readonly HistoryRow[],
  { caseId, asOf, kept }: { caseId: string; asOf: Date | null; kept: WorkingCalendar | null },
): Promise<WorkingCalendar | null> {
  const latest = history.findLast((h) => h.command === "reevaluate" && hasCalendar(h.detail));
  if (latest) return (HistoryDetail.parse(latest.detail).calendar as Recount).to;
  if (!asOf) return kept;
  const first = await one<{ calendar: Recount }>(
    tx,
    sql`SELECT detail->'calendar' AS calendar FROM case_history
         WHERE case_id = ${caseId} AND command = 'reevaluate' AND detail ? 'calendar'
         ORDER BY sequence LIMIT 1`,
  );
  return first ? first.calendar.from : kept;
}

const hasCalendar = (detail: unknown): boolean =>
  typeof detail === "object" && detail !== null && "calendar" in detail;

/**
 * What the history says beyond its rows, folded in order: every change and opening from the detail,
 * each reassignment, and each fact change with the entry that made it.
 */
function readHistory(
  history: readonly HistoryRow[],
  definitionIdOf: ReadonlyMap<string, string>,
): Pick<CaseState, "changes" | "openedAt" | "reassignments" | "factChanges"> {
  const changes: Change[] = [];
  const openedAt: Record<string, Date> = {};
  const reassignments: Reassignment[] = [];
  const factChanges: CaseState["factChanges"] = [];
  for (const h of history) {
    const detail = HistoryDetail.parse(h.detail);
    for (const c of detail.changes) changes.push({ ...c, at: new Date(c.at) });
    for (const o of detail.opened ?? []) openedAt[o.requirement_id] = new Date(o.at);
    if (h.command === historyCommand("reassign") && detail.reassignment && h.case_requirement_id) {
      reassignments.push({
        requirementId: definitionIdOf.get(h.case_requirement_id) as string,
        actorIds: detail.reassignment.actor_ids,
        byClaim: h.authority === "eligibility",
        sequence: h.sequence,
        at: h.occurred_at,
      });
    }
    if (h.command === historyCommand("set-fact") && h.attribute_slug) {
      factChanges.push({ attribute: h.attribute_slug, sequence: h.sequence, at: h.occurred_at });
    }
    for (const slug of detail.changed_attributes ?? []) {
      factChanges.push({ attribute: slug, sequence: h.sequence, at: h.occurred_at });
    }
  }
  return { changes, openedAt, reassignments, factChanges };
}

/** The Case's Decisions through an entry, in entry order, as the engine reads them. */
async function readDecisions(tx: Tx, caseId: string, lastSequence: number): Promise<Decision[]> {
  const decisionRows = await rows<{
    id: string;
    sequence: number;
    occurred_at: Date;
    requirement_id: string;
    actor_id: string;
    on_behalf_of_actor_id: string | null;
    outcome: string;
    effect: string;
    rationale: string | null;
    evidence_ids: string[];
    policy_version_ids: string[];
    due_at_snapshot: Date | null;
    authority: Decision["authority"];
    reconfirms_decision_id: string | null;
  }>(
    tx,
    sql`SELECT d.id, h.sequence::int AS sequence, h.occurred_at, cr.requirement_id, d.actor_id, d.on_behalf_of_actor_id, d.outcome, d.effect, d.rationale,
               d.evidence_ids, d.policy_version_ids, d.due_at_snapshot, d.authority, d.reconfirms_decision_id
          FROM decisions d
          JOIN case_history h ON h.id = d.history_id
          JOIN case_requirements cr ON cr.id = d.case_requirement_id
         WHERE d.case_id = ${caseId} AND h.sequence <= ${lastSequence} ORDER BY h.sequence`,
  );
  return decisionRows.map((d) => ({
    id: d.id,
    sequence: d.sequence,
    at: d.occurred_at,
    kind: d.reconfirms_decision_id ? ("reconfirm" as const) : ("decide" as const),
    requirementId: d.requirement_id,
    actorId: d.actor_id,
    deciderId: d.on_behalf_of_actor_id ?? d.actor_id,
    outcome: d.outcome,
    effect: d.effect as Decision["effect"],
    ...(d.rationale ? { rationale: d.rationale } : {}),
    evidenceIds: d.evidence_ids,
    policyVersionIds: d.policy_version_ids,
    ...(d.due_at_snapshot ? { dueAt: d.due_at_snapshot } : {}),
    authority: d.authority,
    ...(d.reconfirms_decision_id ? { reconfirmsDecisionId: d.reconfirms_decision_id } : {}),
  }));
}

/**
 * The Case's Evidence through an entry, in entry order, with each Document's current Version as of
 * the instant; and the names of the Documents it binds, for the engine's sentences.
 */
async function readEvidence(
  tx: Tx,
  caseId: string,
  lastSequence: number,
  asOf: Date | null,
): Promise<{ evidence: EvidenceItem[]; documentNames: Record<string, string> }> {
  const evidenceRows = await rows<{
    id: string;
    sequence: number;
    occurred_at: Date;
    kind: EvidenceKind;
    requirement_id: string | null;
    role: string | null;
    document_version_id: string | null;
    document_id: string | null;
    document_type_slug: string | null;
    document_current_version_id: string | null;
    document_name: string | null;
    document_archived: boolean | null;
    source_changed_at: Date | null;
    form_response_id: string | null;
    form_id: string | null;
    form_slug: string | null;
    added_by: string;
  }>(
    tx,
    sql`SELECT e.id, h.sequence::int AS sequence, h.occurred_at, h.actor_id AS added_by, e.kind, cr.requirement_id, e.role, e.document_version_id, dv.document_id,
               d.document_type_slug, ${currentVersionAt(sql`d`, asOf)} AS document_current_version_id, d.name AS document_name,
               d.archived_at IS NOT NULL AS document_archived, dv.source_changed_at, e.form_response_id, fv.form_id, f.slug AS form_slug
          FROM evidence e
          JOIN case_history h ON h.id = e.history_id
          LEFT JOIN case_requirements cr ON cr.id = e.case_requirement_id
          LEFT JOIN document_versions dv ON dv.id = e.document_version_id
          LEFT JOIN documents d ON d.id = dv.document_id
          LEFT JOIN form_responses fr ON fr.id = e.form_response_id
          LEFT JOIN form_versions fv ON fv.id = fr.form_version_id
          LEFT JOIN forms f ON f.id = fv.form_id
         WHERE e.case_id = ${caseId} AND h.sequence <= ${lastSequence} ORDER BY h.sequence`,
  );
  const documentNames: Record<string, string> = {};
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: baseline 2026-10-05 (tools/quality-baseline.json)
  const evidence: EvidenceItem[] = evidenceRows.map((e) => {
    if (e.document_id && e.document_name) documentNames[e.document_id] = e.document_name;
    // A change at the source counts from when the poll saw it, so a read as of earlier ignores it.
    const sourceChanged =
      e.source_changed_at !== null && (asOf === null || e.source_changed_at <= asOf);
    return {
      id: e.id,
      sequence: e.sequence,
      at: e.occurred_at,
      kind: e.kind,
      ...(e.requirement_id ? { requirementId: e.requirement_id } : {}),
      ...(e.role ? { role: e.role } : {}),
      ...(e.document_id ? { documentId: e.document_id } : {}),
      ...(e.document_version_id ? { documentVersionId: e.document_version_id } : {}),
      ...(e.document_type_slug ? { documentTypeSlug: e.document_type_slug } : {}),
      ...(e.document_current_version_id
        ? { documentCurrentVersionId: e.document_current_version_id }
        : {}),
      ...(sourceChanged ? { sourceChanged: true as const } : {}),
      ...(e.document_archived ? { documentArchived: true as const } : {}),
      ...(e.form_id ? { formId: e.form_id } : {}),
      ...(e.form_slug ? { formSlug: e.form_slug } : {}),
      ...(e.form_response_id ? { formResponseId: e.form_response_id } : {}),
      addedBy: e.added_by,
    };
  });
  return { evidence, documentNames };
}

/**
 * What the engine reads beside a Case's own rows: the Requirements of the definition with those
 * added to it, the Policies they cite, who is eligible for each and whom each one's escalation
 * names, and the names its sentences use.
 * `starterId` is the Actor who started the Case, whom a Role pool asks as one who can read it, and
 * `party` its values now, by which a `partyAttribute` policy finds its Party (2).
 */
export async function engineContext(
  tx: Tx,
  projectId: string,
  starterId: string,
  definition: ProcessDefinition,
  attributes: AttributeDef[],
  added: readonly Change[],
  party: PartyFacts,
  documentNames: Record<string, string> = {},
  organization?: OrganizationNames,
) {
  const requirements = RequirementCatalog.of(definition, added).all();
  const policies = await loadPolicies(tx, projectId, requirements);
  const { eligibility, plannable, escalationEligibility, parties } = await resolveEligibility(
    tx,
    projectId,
    requirements,
    starterId,
    party,
  );
  const shared = organization ?? (await organizationNames(tx));
  const project = shared.projects[projectId];
  const names: Names = {
    actors: shared.actors,
    attributes: Object.fromEntries(attributes.map((a) => [a.slug, a.name])),
    documentTypes: shared.documentTypes,
    documents: documentNames,
    forms: await formNames(tx, projectId, requirements),
    ...(project ? { project } : {}),
    ...(Object.keys(parties).length ? { parties } : {}),
  };
  return { requirements, policies, eligibility, plannable, escalationEligibility, names };
}

/**
 * The Project's delegations that can hold at the instant read, `asOf` or else `now`, or later (2):
 * the engine decides by `now` which hold, so a read as of an instant sees those in force then. A
 * delegation never starts before it was made, so none made later can hold earlier.
 */
async function projectDelegations(
  tx: Tx,
  projectId: string,
  asOf: Date | null,
  now: Date,
): Promise<Delegation[]> {
  const found = await rows<{
    from_actor_id: string;
    to_actor_id: string;
    requirement_kinds: Delegation["kinds"];
    starts_at: Date;
    ends_at: Date;
    revoked_at: Date | null;
  }>(
    tx,
    sql`SELECT d.from_actor_id, d.to_actor_id, d.requirement_kinds, d.starts_at, d.ends_at, d.revoked_at
          FROM delegations d WHERE d.project_id = ${projectId} AND ${delegationStands(asOf ?? now)} ORDER BY d.id`,
  );
  return found.map((d) => ({
    from: d.from_actor_id,
    to: d.to_actor_id,
    kinds: d.requirement_kinds,
    startsAt: d.starts_at,
    endsAt: d.ends_at,
    ...(d.revoked_at ? { revokedAt: d.revoked_at } : {}),
  }));
}

/**
 * A Document's current Version as of an instant: the highest version number made ready by then, as
 * the processing job moves the pointer only forward; without an instant, the pointer itself.
 */
export const currentVersionAt = (document: SQL, asOf: Date | null): SQL =>
  asOf
    ? sql`(SELECT cv.id FROM document_versions cv
            WHERE cv.document_id = ${document}.id AND cv.ready_at IS NOT NULL AND cv.ready_at <= ${asOf}
            ORDER BY cv.version_number DESC LIMIT 1)`
    : sql`${document}.current_version_id`;

async function loadPolicies(
  tx: Tx,
  projectId: string,
  requirements: Requirement[],
): Promise<PolicyVersion[]> {
  const slugs = [...new Set(requirements.flatMap((r) => r.cites ?? []))];
  if (slugs.length === 0) return [];
  const found = await rows<{
    slug: string;
    name: string;
    project_id: string | null;
    version_id: string;
    version_number: number;
    effective_from: string;
    effective_until: string | null;
  }>(
    tx,
    sql`SELECT p.slug, p.name, p.project_id, pv.id AS version_id, pv.version_number, pv.effective_from::text AS effective_from, pv.effective_until::text AS effective_until
          FROM policies p JOIN policy_versions pv ON pv.policy_id = p.id
         WHERE p.slug = ANY(${textArray(slugs)}) AND (p.project_id IS NULL OR p.project_id = ${projectId})`,
  );
  // A Project-level Policy wins over an Organization-level one with the same slug.
  const projectLevel = new Set(found.filter((f) => f.project_id !== null).map((f) => f.slug));
  return found
    .filter((f) => f.project_id !== null || !projectLevel.has(f.slug))
    .map((f) => ({
      slug: f.slug,
      name: f.name,
      versionId: f.version_id,
      versionNumber: f.version_number,
      effectiveFrom: new Date(`${f.effective_from}T00:00:00Z`),
      ...(f.effective_until ? { effectiveUntil: new Date(`${f.effective_until}T00:00:00Z`) } : {}),
    }));
}

/** The name of each Form the Requirements ask for, by slug; the Project's own wins its slug, as start-case finds it. */
async function formNames(
  tx: Tx,
  projectId: string,
  requirements: Requirement[],
): Promise<Record<string, string>> {
  const slugs = [...new Set(requirements.flatMap((r) => r.requires?.forms ?? []))];
  if (slugs.length === 0) return {};
  const found = await rows<{ slug: string; name: string }>(
    tx,
    sql`SELECT DISTINCT ON (slug) slug, name FROM forms WHERE slug = ANY(${textArray(slugs)})
          AND (project_id IS NULL OR project_id = ${projectId}) ORDER BY slug, project_id NULLS LAST`,
  );
  return Object.fromEntries(found.map((f) => [f.slug, f.name]));
}

/** The names every Case of an Organization shares: its Projects, Actors, and document types. */
export interface OrganizationNames {
  projects: Record<string, string>;
  actors: Record<string, string>;
  documentTypes: Record<string, string>;
}

/** The Organization's names, in three statements, however many Cases a read then loads. */
export async function organizationNames(tx: Tx): Promise<OrganizationNames> {
  const byId = (found: { id: string; name: string }[]) =>
    Object.fromEntries(found.map((f) => [f.id, f.name]));
  return {
    projects: byId(await rows(tx, sql`SELECT id, name FROM projects`)),
    actors: await labelled(tx, await rows(tx, sql`SELECT id, display_name, kind FROM actors`)),
    documentTypes: byId(await rows(tx, sql`SELECT slug AS id, name FROM document_types`)),
  };
}

/** The state with one more Document name known to the engine's sentences; the input is untouched. */
export const withDocumentName = (
  state: CaseState,
  documentId: string,
  name: string,
): CaseState => ({
  ...state,
  names: { ...state.names, documents: { ...state.names.documents, [documentId]: name } },
});
