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
  HistoryDetail,
  type ProcessDefinition,
  type Requirement,
  StoredProcessDefinition,
} from "@ofrecord/schemas";
import { type SQL, sql } from "drizzle-orm";
import { caseNotFound } from "../errors.ts";
import { labelled } from "../members.ts";
import {
  type AttributeDef,
  attributesOfObject,
  attributesOfProcess,
  effectiveValuesOf,
  factFormats,
  toLiteral,
} from "../records/values.ts";
import type { ServiceDefaults } from "../registry/definition.ts";
import { one, rows, type Tx } from "../session/index.ts";
import { textArray, uuidArray } from "../sql.ts";
import { caseRowAsOf } from "./as-of.ts";
import { RequirementCatalog } from "./catalog.ts";
import { delegationStands, type PartyFacts, resolveEligibility } from "./eligibility.ts";
import { caseColumns, historyColumns, historyCutAt } from "./rows.ts";
import { starterIdOf } from "./starter.ts";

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

/** A Case's row as `loadCase` reads it, with its Process's object, its name, and the stored title. */
type FoundCase = CaseRow & {
  started_at: Date;
  ended_at: Date | null;
  process_object_id: string;
  process_name: string;
  title: string;
  calendar: WorkingCalendar | null;
};

/** The transaction, the clock's instant, and the deployment's defaults a load reads with. */
type LoadDeps = { tx: Tx; now: Date; defaults?: ServiceDefaults | undefined };

/** How Cases are read: as of an instant, with the Organization's names already read, with every history column. */
interface LoadOptions {
  asOf: Date | null;
  names?: OrganizationNames | undefined;
  withHistory?: boolean | undefined;
}

/** The Cases' rows, the processes rows read, not locked; with `forUpdate`, the Cases' rows locked. */
const caseRowsOf = (tx: Tx, caseIds: readonly string[], forUpdate = false) =>
  rows<FoundCase>(
    tx,
    sql`SELECT ${caseColumns}, cases.title, cases.calendar, p.object_id AS process_object_id, p.name AS process_name FROM cases JOIN processes p ON p.id = cases.process_id
         WHERE cases.id = ANY(${uuidArray([...caseIds])}) ORDER BY cases.id ${forUpdate ? sql`FOR NO KEY UPDATE OF cases` : sql``}`,
  );

export async function loadCase(
  /**
   * The transaction, the clock's instant the Project's delegations are read at, unless `asOf`, and
   * the deployment's defaults, without participant links asking no Party's people (2); a read
   * outside an operation, as a projection report, passes none and reads them as on.
   */
  deps: LoadDeps,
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
  const [found] = await caseRowsOf(deps.tx, [input.caseId], input.forUpdate);
  if (!found || (input.projectId && found.project_id !== input.projectId)) {
    throw caseNotFound();
  }
  const asOf = input.asOf ?? null;
  // A Case read as of an instant before it started did not exist yet.
  if (asOf && asOf < found.started_at) throw caseNotFound();
  const [loaded] = await assembleCases(deps, [found], {
    asOf,
    names: input.names,
    withHistory: input.withHistory,
  });
  return loaded as LoadedCase;
}

/**
 * Many Cases now, as a list's page reads them, by id: each table read once for all of them, so a
 * page costs the statements of one Case plus each Case's eligibility. A Case not found is left out.
 */
export async function loadCases(
  deps: LoadDeps,
  caseIds: readonly string[],
  names?: OrganizationNames,
): Promise<Map<string, LoadedCase>> {
  if (caseIds.length === 0) return new Map();
  const found = await caseRowsOf(deps.tx, [...new Set(caseIds)]);
  const shared = names ?? (await organizationNames(deps.tx));
  const loaded = await assembleCases(deps, found, { asOf: null, names: shared });
  return new Map(loaded.map((l) => [l.row.id, l]));
}

/** What the Cases' own tables say, each read once for all of them, by Case id. */
interface CaseTables {
  history: Map<string, HistoryRow[]>;
  definitions: Map<string, { definition: ProcessDefinition; versionNumber: number }>;
  attributes: Map<string, AttributeDef[]>;
  requirementRows: Map<string, { id: string; requirement_id: string }[]>;
  decisions: Map<string, Decision[]>;
  evidence: Map<string, ReadEvidence>;
  values: Map<string, Record<string, unknown>>;
  /** The External Participants asked on each Case with no access code they can use (wave 7). */
  withoutCode: Map<string, string[]>;
}

/**
 * Of the External Participants an open Assignment on each Case asks, those with no current code a
 * wrong try has not locked, whose ask waits for one where its Requirement asks for a code (wave
 * 7; the engine reads only those); as of an instant, by the Assignments open and the codes in force
 * then, so a past read says what the page said.
 */
export async function readWithoutCode(
  tx: Tx,
  ids: readonly string[],
  asOf: Date | null | undefined,
): Promise<Map<string, string[]>> {
  const at = sql`${asOf ?? null}::timestamptz`;
  const found = await rows<{ of_case: string; actor_id: string }>(
    tx,
    sql`SELECT DISTINCT a.case_id AS of_case, a.assignee_actor_id AS actor_id
          FROM assignments a JOIN actors ac ON ac.id = a.assignee_actor_id
         WHERE a.case_id = ANY(${uuidArray([...ids])}) AND ac.kind = 'external_participant'
           AND (CASE WHEN ${at} IS NULL THEN a.status = 'open'
                     ELSE a.created_at <= ${at} AND (a.closed_at IS NULL OR a.closed_at > ${at}) END)
           AND NOT EXISTS (SELECT 1 FROM access_codes k WHERE k.case_id = a.case_id AND k.actor_id = a.assignee_actor_id
                            AND (${at} IS NULL OR k.created_at <= ${at})
                            AND (k.replaced_at IS NULL OR k.replaced_at > coalesce(${at}, 'infinity'))
                            AND (k.locked_at IS NULL OR k.locked_at > coalesce(${at}, 'infinity')))
         ORDER BY a.case_id, a.assignee_actor_id`,
  );
  const out = new Map<string, string[]>();
  for (const f of found) out.set(f.of_case, [...(out.get(f.of_case) ?? []), f.actor_id]);
  return out;
}

/** The state's `withoutCode`, absent when no one waits for a code. */
const withoutCodeOf = (ids: string[] | undefined) => (ids?.length ? { withoutCode: ids } : {});

/** Each Case's state from its rows, every table read once for all of them. */
async function assembleCases(
  deps: LoadDeps,
  found: readonly FoundCase[],
  options: LoadOptions,
): Promise<LoadedCase[]> {
  const tables = await readCaseTables(deps.tx, found, options);
  const delegations = new Map<string, Delegation[]>();
  const loaded: LoadedCase[] = [];
  for (const row of found) {
    if (!delegations.has(row.project_id)) {
      const held = await projectDelegations(deps.tx, row.project_id, options.asOf, deps.now);
      delegations.set(row.project_id, held);
    }
    loaded.push(
      await assembleCase(deps, row, tables, delegations.get(row.project_id) ?? [], options),
    );
  }
  return loaded;
}

/** The tables `assembleCases` reads, in one statement each however many Cases. */
async function readCaseTables(
  tx: Tx,
  found: readonly FoundCase[],
  options: LoadOptions,
): Promise<CaseTables> {
  const ids = found.map((f) => f.id);
  const history = await readHistories(tx, ids, options);
  const definitions = await readDefinitions(
    tx,
    found.map((f) => versionIdOf(f, history.get(f.id) ?? [], options.asOf)),
  );
  const attributes = await attributesOfCases(tx, found, options.asOf ?? null);
  const requirementRows = byCase(
    await rows<{ of_case: string; id: string; requirement_id: string }>(
      tx,
      sql`SELECT case_id AS of_case, id, requirement_id FROM case_requirements WHERE case_id = ANY(${uuidArray(ids)})`,
    ),
  );
  const last = new Map(found.map((f) => [f.id, history.get(f.id)?.at(-1)?.sequence ?? 0]));
  const decisions = await readDecisions(tx, last);
  const evidence = await readEvidence(tx, last, options.asOf);
  const read = await effectiveValuesOf(
    tx,
    found.map((row) => ({ row, attributes: attributes.get(row.id) ?? [] })),
    options.asOf,
  );
  const values = new Map(found.map((f, i) => [f.id, read[i] ?? {}]));
  const withoutCode = await readWithoutCode(tx, ids, options.asOf);
  return {
    history,
    definitions,
    attributes,
    requirementRows,
    decisions,
    evidence,
    values,
    withoutCode,
  };
}

/**
 * The history the Cases read, in order, each Case's own: as of an instant, the prefix up to the
 * last entry recorded by then, a cut by sequence, so the entries, Decisions, and Evidence read
 * after always agree with one another; with every column a public entry has, when the caller
 * prints the history too.
 */
async function readHistories(
  tx: Tx,
  ids: readonly string[],
  { asOf, withHistory }: LoadOptions,
): Promise<Map<string, HistoryRow[]>> {
  const columns = withHistory
    ? sql`${historyColumns}, h.case_requirement_id`
    : sql`h.id, h.sequence::int AS sequence, h.command, h.authority, h.process_version_id, h.case_requirement_id, h.occurred_at, h.detail`;
  // One Case is cut by its own id, which reads its last entry by then once; several by each entry's.
  const cut = historyCutAt(ids.length === 1 ? (ids[0] as string) : sql`h.case_id`, asOf);
  const found = await rows<HistoryRow & { of_case: string }>(
    tx,
    sql`SELECT ${columns}, a.slug AS attribute_slug, h.case_id AS of_case
          FROM case_history h
          LEFT JOIN case_requirements cr ON cr.id = h.case_requirement_id
          LEFT JOIN attribute_values v ON v.id = h.attribute_value_id
          LEFT JOIN attributes a ON a.id = v.attribute_id
         WHERE h.case_id = ANY(${uuidArray([...ids])}) AND ${cut}
         ORDER BY h.case_id, h.sequence`,
  );
  return byCase(found);
}

/** Rows read for many Cases, each Case's in the order read, without the column that named its Case. */
function byCase<T extends { of_case: string }>(
  found: readonly T[],
): Map<string, Omit<T, "of_case">[]> {
  const out = new Map<string, Omit<T, "of_case">[]>();
  for (const { of_case, ...row } of found) {
    const own = out.get(of_case) ?? [];
    own.push(row);
    out.set(of_case, own);
  }
  return out;
}

/**
 * The version a Case is read under: as of an instant, the one in force at the last entry by then,
 * not today's pointer, so a Case read as of before a migration shows the version it ran under.
 */
const versionIdOf = (row: FoundCase, history: readonly HistoryRow[], asOf: Date | null) => {
  const lastEntry = history.at(-1);
  return asOf && lastEntry ? lastEntry.process_version_id : row.process_version_id;
};

/** Each Process version's definition, by id, read and parsed once however many Cases run under it. */
async function readDefinitions(tx: Tx, versionIds: readonly string[]) {
  const found = await rows<{ id: string; definition: unknown; version_number: number }>(
    tx,
    sql`SELECT id, definition, version_number FROM process_versions WHERE id = ANY(${uuidArray([...new Set(versionIds)])})`,
  );
  return new Map(
    found.map((v) => [
      v.id,
      { definition: StoredProcessDefinition.parse(v.definition), versionNumber: v.version_number },
    ]),
  );
}

/** Each Case's Attributes, its Process's object's then its Process's own, each set read once. */
async function attributesOfCases(tx: Tx, found: readonly FoundCase[], asOf: Date | null) {
  const ofObject = new Map<string, AttributeDef[]>();
  const ofProcess = new Map<string, AttributeDef[]>();
  for (const f of found) {
    if (!ofObject.has(f.process_object_id))
      ofObject.set(f.process_object_id, await attributesOfObject(tx, f.process_object_id, asOf));
    if (!ofProcess.has(f.process_id))
      ofProcess.set(f.process_id, await attributesOfProcess(tx, f.process_id, asOf));
  }
  return new Map(
    found.map((f) => [
      f.id,
      [...(ofObject.get(f.process_object_id) ?? []), ...(ofProcess.get(f.process_id) ?? [])],
    ]),
  );
}

/** One Case's state from the tables read for it, with what the engine reads beside them. */
async function assembleCase(
  { tx, defaults }: LoadDeps,
  row: FoundCase,
  tables: CaseTables,
  delegations: Delegation[],
  { asOf, names }: LoadOptions,
): Promise<LoadedCase> {
  const {
    process_object_id: processObjectId,
    process_name: processName,
    title,
    calendar: caseCalendar,
    ...caseRow
  } = row;
  const history = tables.history.get(row.id) ?? [];
  const lastEntry = history.at(-1);
  const processVersionId = versionIdOf(row, history, asOf);
  const version = tables.definitions.get(processVersionId);
  if (!version) throw caseNotFound();
  const { definition } = version;
  const attributes = tables.attributes.get(row.id) ?? [];
  const lastSequence = lastEntry?.sequence ?? 0;
  const requirementRows = tables.requirementRows.get(row.id) ?? [];
  const requirementRowIds = new Map(requirementRows.map((r) => [r.requirement_id, r.id]));
  const definitionIdOf = new Map(requirementRows.map((r) => [r.id, r.requirement_id]));

  const { changes, openedAt, reassignments, factChanges } = readHistory(history, definitionIdOf);
  const calendar = await calendarAt(tx, history, { caseId: row.id, asOf, kept: caseCalendar });
  const { evidence, documentNames } = tables.evidence.get(row.id) ?? noEvidence();
  const values = tables.values.get(row.id) ?? {};
  const facts: CaseState["facts"] = Object.fromEntries(
    attributes.map((a) => [a.slug, toLiteral(a, values[a.slug] ?? null)]),
  );
  // The Member an App filed the Case for is its starter to its pools and its submitter (X-S8).
  const starter = starterIdOf(row);
  const context = await engineContext(
    tx,
    row.project_id,
    starter,
    definition,
    attributes,
    changes,
    { facts, links: defaults?.external_participant_links ?? true },
    documentNames,
    names,
    asOf,
  );
  const state: CaseState = {
    definition,
    facts,
    factChanges,
    evidence,
    decisions: tables.decisions.get(row.id) ?? [],
    changes,
    reassignments,
    openedAt,
    ...context,
    delegations,
    lastSequence,
    submitterId: starter,
    ...calendarPart(calendar),
    ...withoutCodeOf(tables.withoutCode.get(row.id)),
  };
  return {
    row: asOf
      ? caseRowAsOf(caseRow, {
          lastSequence,
          lastAt: lastEntry?.occurred_at ?? null,
          processVersionId,
          ended: endOf(changes),
        })
      : caseRow,
    title,
    projectId: row.project_id,
    definition,
    versionNumber: version.versionNumber,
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

/** Rows of many Cases each Case keeps through its last entry read, by Case. */
const throughLast = <T extends { of_case: string; sequence: unknown }>(
  found: readonly T[],
  last: ReadonlyMap<string, number>,
) => byCase(found.filter((r) => Number(r.sequence) <= (last.get(r.of_case) ?? 0)));

/** Each Case's Decisions through its last entry read, in entry order, as the engine reads them. */
async function readDecisions(
  tx: Tx,
  last: ReadonlyMap<string, number>,
): Promise<Map<string, Decision[]>> {
  const found = await rows<Record<string, unknown> & { of_case: string; sequence: number }>(
    tx,
    sql`SELECT d.id, h.sequence::int AS sequence, h.occurred_at AS at,
               CASE WHEN d.reconfirms_decision_id IS NULL THEN 'decide' ELSE 'reconfirm' END AS kind,
               cr.requirement_id AS "requirementId", d.actor_id AS "actorId",
               COALESCE(d.on_behalf_of_actor_id, d.actor_id) AS "deciderId", d.outcome, d.effect,
               NULLIF(d.rationale, '') AS rationale, d.evidence_ids AS "evidenceIds",
               d.policy_version_ids AS "policyVersionIds", d.due_at_snapshot AS "dueAt", d.authority,
               d.reconfirms_decision_id AS "reconfirmsDecisionId", d.case_id AS of_case,
               CASE WHEN jsonb_array_length(d.asks) > 0
                    THEN (SELECT jsonb_agg(x -> 'about' ORDER BY n) FROM jsonb_array_elements(d.asks) WITH ORDINALITY AS a(x, n))
               END AS asks
          FROM decisions d
          JOIN case_history h ON h.id = d.history_id
          JOIN case_requirements cr ON cr.id = d.case_requirement_id
         WHERE d.case_id = ANY(${uuidArray([...last.keys()])}) ORDER BY h.sequence`,
  );
  // The optional fields are absent, not null, as the engine's own Decisions leave them.
  const present = (d: Record<string, unknown>) =>
    Object.fromEntries(Object.entries(d).filter(([, v]) => v !== null)) as unknown as Decision;
  return new Map([...throughLast(found, last)].map(([caseId, own]) => [caseId, own.map(present)]));
}

/** A Case's Evidence, and the names of the Documents it binds, for the engine's sentences. */
interface ReadEvidence {
  evidence: EvidenceItem[];
  documentNames: Record<string, string>;
}

const noEvidence = (): ReadEvidence => ({ evidence: [], documentNames: {} });

/**
 * Each Case's Evidence through its last entry read, in entry order, with each Document's current
 * Version as of the instant; and the names of the Documents it binds, for the engine's sentences.
 */
async function readEvidence(
  tx: Tx,
  last: ReadonlyMap<string, number>,
  asOf: Date | null,
): Promise<Map<string, ReadEvidence>> {
  // A change at the source counts from when the poll saw it, so a read as of earlier ignores it.
  const until = sql`${asOf ?? sql`'infinity'`}::timestamptz`;
  const found = await rows<Record<string, unknown> & { of_case: string; sequence: number }>(
    tx,
    sql`SELECT e.id, h.sequence::int AS sequence, h.occurred_at AS at, e.kind, cr.requirement_id AS "requirementId",
               e.role, dv.document_id AS "documentId", e.document_version_id AS "documentVersionId",
               d.document_type_slug AS "documentTypeSlug", ${currentVersionAt(sql`d`, asOf)} AS "documentCurrentVersionId",
               CASE WHEN dv.source_changed_at <= ${until} THEN true END AS "sourceChanged",
               CASE WHEN d.archived_at <= ${until} THEN true END AS "documentArchived",
               fv.form_id AS "formId", f.slug AS "formSlug", e.form_response_id AS "formResponseId",
               h.actor_id AS "addedBy", d.name AS "documentName", e.case_id AS of_case,
               fl.sha256 AS "fileSha256"
          FROM evidence e
          JOIN case_history h ON h.id = e.history_id
          LEFT JOIN case_requirements cr ON cr.id = e.case_requirement_id
          LEFT JOIN document_versions dv ON dv.id = e.document_version_id
          LEFT JOIN files fl ON fl.id = dv.file_id
          LEFT JOIN documents d ON d.id = dv.document_id
          LEFT JOIN form_responses fr ON fr.id = e.form_response_id
          LEFT JOIN form_versions fv ON fv.id = fr.form_version_id
          LEFT JOIN forms f ON f.id = fv.form_id
         WHERE e.case_id = ANY(${uuidArray([...last.keys()])}) ORDER BY h.sequence`,
  );
  return new Map([...throughLast(found, last)].map(([caseId, own]) => [caseId, evidenceOf(own)]));
}

/** One Case's Evidence rows as the engine reads them, the optional fields absent, not null. */
function evidenceOf(found: readonly Record<string, unknown>[]): ReadEvidence {
  const documentNames: Record<string, string> = {};
  const evidence = found.map((row) => {
    const { documentName, ...e } = Object.fromEntries(
      Object.entries(row).filter(([, v]) => v !== null && v !== ""),
    );
    if (typeof e.documentId === "string" && typeof documentName === "string")
      documentNames[e.documentId] = documentName;
    return e as unknown as EvidenceItem;
  });
  return { evidence, documentNames };
}

/**
 * What the engine reads beside a Case's own rows, over the Requirements of the definition with
 * those added to it: the Policies they cite, who is eligible for each and whom each one's
 * escalation names, and the names its sentences use.
 * `starterId` is the Actor who started the Case, whom a Role pool asks as one who can read it,
 * `party` its values now, by which a `partyAttribute` policy finds its Party (2), and `asOf` the
 * instant a read is as of, whose grants in force resolve Role pools.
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
  asOf?: Date | null,
) {
  const requirements = RequirementCatalog.of(definition, added).all();
  const policies = await loadPolicies(tx, projectId, requirements);
  const { eligibility, plannable, escalationEligibility, fallbackEligibility, parties } =
    await resolveEligibility(tx, projectId, requirements, starterId, party, asOf);
  const shared = organization ?? (await organizationNames(tx));
  const project = shared.projects[projectId];
  const names: Names = {
    actors: shared.actors,
    attributes: Object.fromEntries(attributes.map((a) => [a.slug, a.name])),
    formats: factFormats(attributes),
    documentTypes: shared.documentTypes,
    documents: documentNames,
    forms: await formNames(tx, projectId, requirements),
    ...(project ? { project } : {}),
    ...(Object.keys(parties).length ? { parties } : {}),
  };
  return { policies, eligibility, plannable, escalationEligibility, fallbackEligibility, names };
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
    time_zone: string | null;
  }>(
    tx,
    sql`SELECT d.from_actor_id, d.to_actor_id, d.requirement_kinds, d.starts_at, d.ends_at, d.revoked_at, d.time_zone
          FROM delegations d WHERE d.project_id = ${projectId} AND ${delegationStands(asOf ?? now)} ORDER BY d.id`,
  );
  return found.map((d) => ({
    from: d.from_actor_id,
    to: d.to_actor_id,
    kinds: d.requirement_kinds,
    startsAt: d.starts_at,
    endsAt: d.ends_at,
    ...(d.revoked_at ? { revokedAt: d.revoked_at } : {}),
    ...(d.time_zone ? { timeZone: d.time_zone } : {}),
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
