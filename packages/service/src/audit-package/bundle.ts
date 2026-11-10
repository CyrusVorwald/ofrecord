import { caseLabel, evaluate, explanationWithDue, sentenceActorIds } from "@ofrecord/engine";
import {
  AUDIT_BUNDLE_SCHEMA_VERSION,
  AuditBundle,
  type AuditCase,
  type AuditDisposal,
  type AuditEvidence,
  type AuditFilterTerm,
  type AuditLegalHold,
  type AuditRequirement,
  type FinalState,
  type FormSchema,
  HistoryDetail,
  type HistoryEntryPublic,
  StoredProcessDefinition,
} from "@ofrecord/schemas";
import { mentionIds } from "@ofrecord/schemas/comment-markdown";
import { byCodeUnit } from "@ofrecord/schemas/order";
import { sql } from "drizzle-orm";
import { assignmentsAsOf, decisionsAsOf } from "../cases/as-of.ts";
import { RequirementCatalog } from "../cases/catalog.ts";
import { type LoadedCase, loadCase } from "../cases/load-state.ts";
import { evidenceColumns } from "../cases/rows.ts";
import { starterIdOf } from "../cases/starter.ts";
import { returnedAsks } from "../checks/asks-standing.ts";
import {
  hidden,
  type Row,
  recordedBy,
  runColumns,
  runsFrom,
  suggestionShown,
  viewOf,
} from "../checks/views.ts";
import { commentResolutionsAsOf, commentsAsOf, commentVersionsAsOf } from "../comments/reads.ts";
import { notFound } from "../errors.ts";
import { participantParties } from "../members.ts";
import { clientNames } from "../oauth/client-names.ts";
import { grantsInForce } from "../permissions.ts";
import { citedVersions } from "../policies/cited.ts";
import { recordNames } from "../records/display-name.ts";
import { recordValueHistory } from "../records/index.ts";
import { type AttributeDef, valueTexter } from "../records/values.ts";
import type { ServiceDefaults } from "../registry/definition.ts";
import { serialize } from "../serialize.ts";
import { one, rows, type Tx } from "../session/index.ts";
import { uuidArray } from "../sql.ts";

/**
 * The Audit package's bundle for one Case as of an instant (docs/audit-package.md): everything the
 * PDF, the CSVs, and `package.json` show, read once under share locks on the Record, the Case, and
 * the Documents its Evidence names, so no write lands halfway through. The caller holds that lock only for this read: the job commits
 * before it renders. Nothing recorded after the instant is read, and nothing that changed after it
 * shows its later state. Names with no snapshot (Organization, Project, Process, Object, Document,
 * document type, Form, Policy, Attribute, and Actor) are today's. Every list has a fixed order that compares strings by
 * UTF-16 code unit, never by locale, so the same inputs give the same bytes.
 */
interface BuildInput {
  caseId: string;
  projectId: string;
  asOf: Date;
  /** The deployment's, whose participant links decide whom a Party's Requirement asks (2). */
  defaults?: ServiceDefaults;
}

type Key = string | number | null;

/** Two keys in order: numbers numerically, strings by code unit, null first. */
const compareKey = (x: Key, y: Key): number =>
  x === y
    ? 0
    : x === null
      ? -1
      : y === null
        ? 1
        : typeof x === "number" && typeof y === "number"
          ? x - y
          : byCodeUnit(String(x), String(y));

/** Orders by each key in turn. */
function compareBy<T>(...keys: ((item: T) => Key | undefined)[]) {
  return (a: T, b: T): number => {
    for (const key of keys) {
      const order = compareKey(key(a) ?? null, key(b) ?? null);
      if (order !== 0) return order;
    }
    return 0;
  };
}

/**
 * The orders a bundle keeps its Actors, connected clients, Policy versions, and Process versions in.
 */
const byActorName = compareBy<{ display_name: string; id: string }>(
  (a) => a.display_name,
  (a) => a.id,
);
const byChannel = compareBy<{ channel: string }>((c) => c.channel);
const byPolicyVersion = compareBy<{ policy: { name: string }; version_number: number; id: string }>(
  (v) => v.policy.name,
  (v) => v.version_number,
  (v) => v.id,
);
const byVersion = compareBy<{ version_number: number; id: string }>(
  (v) => v.version_number,
  (v) => v.id,
);

const iso = (d: Date | string | null | undefined): string | null =>
  d === null || d === undefined ? null : typeof d === "string" ? d : d.toISOString();

/** Whether the history, its sequences in history order, holds every number from 1 to the last. */
export function sequenceIntegrity(sequences: readonly number[]) {
  const last = sequences.at(-1) ?? null;
  const present = new Set(sequences);
  const missing: number[] = [];
  for (let n = 1; last !== null && n <= last; n++) if (!present.has(n)) missing.push(n);
  const duplicated = present.size !== sequences.length;
  return {
    first_sequence: sequences[0] ?? null,
    last_sequence: last,
    contiguous: missing.length === 0 && !duplicated,
    missing_sequences: missing,
  };
}

/**
 * Share locks on the Record, then the Case, then the Documents its Evidence names, so a write
 * waits until the package is read. The order is the one writers use: `update-record` and
 * `start-case` lock the Record before its Cases, and processing and the source check lock a Version
 * before its Document, never a Case. An instant a writer records is read after it holds its lock
 * (DECISIONS.md), so a package read before the write never shows it and one read after shows it
 * with an instant later than any `as_of` asked for before.
 */
async function lockForRead(tx: Tx, input: BuildInput): Promise<void> {
  // A Case never changes its Record, so the id is read without a lock and then locked in order.
  const found = await one<{ record_id: string }>(
    tx,
    sql`SELECT record_id FROM cases WHERE id = ${input.caseId} AND project_id = ${input.projectId}`,
  );
  if (!found) throw notFound("That case was not found.");
  await tx.execute(sql`SELECT id FROM records WHERE id = ${found.record_id} FOR SHARE`);
  const locked = await one<{ id: string }>(
    tx,
    sql`SELECT id FROM cases WHERE id = ${input.caseId} AND project_id = ${input.projectId} FOR SHARE`,
  );
  if (!locked) throw notFound("That case was not found.");
  // No Evidence can be added while the Case is share locked, so this set is complete.
  await tx.execute(
    sql`SELECT d.id FROM documents d
         WHERE d.id IN (SELECT v.document_id FROM evidence e JOIN document_versions v ON v.id = e.document_version_id
                         WHERE e.case_id = ${input.caseId})
         ORDER BY d.id FOR SHARE OF d`,
  );
}

type History = Omit<HistoryEntryPublic, "sentence" | "client_name">[];
type DecisionAsOf = Awaited<ReturnType<typeof decisionsAsOf>>[number];
type Details = { entry: History[number]; detail: HistoryDetail }[];

/** The names the cover and every section print: the Organization, Project, Process, and Object. */
async function loadHeading(tx: Tx, projectId: string, processId: string) {
  const row = await one<
    Record<`${"org" | "project" | "process" | "object"}_${"id" | "name"}`, string>
  >(
    tx,
    sql`SELECT o.id AS org_id, o.name AS org_name, p.id AS project_id, p.name AS project_name, pr.id AS process_id, pr.name AS process_name, ob.id AS object_id, ob.name AS object_name
          FROM projects p JOIN organizations o ON o.id = p.organization_id JOIN processes pr ON pr.id = ${processId} JOIN objects ob ON ob.id = pr.object_id
         WHERE p.id = ${projectId}`,
  );
  if (!row) throw notFound("That case was not found.");
  return {
    organization: { id: row.org_id, name: row.org_name },
    project: { id: row.project_id, name: row.project_name },
    process: { id: row.process_id, name: row.process_name },
    object: { id: row.object_id, name: row.object_name },
  };
}

/**
 * The history by the instant, as the Case was loaded with it, named by the version in force at each
 * entry; every Process version the Case ran under by then, oldest first; and a Requirement's name as
 * of an entry.
 */
async function bundleHistory(tx: Tx, loaded: LoadedCase) {
  const row = loaded.row;
  // Loaded `withHistory`, so each row carries every column a public entry has.
  const historyRows = loaded.history as Omit<
    HistoryEntryPublic,
    | "requirement_name"
    | "open_requirements_after"
    | "milestone_names_after"
    | "client_name"
    | "sentence"
  >[];
  const versionIds = [
    ...new Set([...historyRows.map((h) => h.process_version_id), row.process_version_id]),
  ];
  const processVersionRows = await rows<{
    id: string;
    process_id: string;
    version_number: number;
    definition: unknown;
    definition_schema_version: number;
    verification_report: unknown;
    source: Record<string, unknown> | null;
    saved_by_actor_id: string;
    created_at: Date;
  }>(
    tx,
    sql`SELECT id, process_id, version_number, definition, definition_schema_version, verification_report, source, created_by_actor_id AS saved_by_actor_id, created_at
          FROM process_versions WHERE id = ANY(${uuidArray(versionIds)})`,
  );
  processVersionRows.sort(byVersion);
  const definitions = new Map(
    processVersionRows.map((v) => [v.id, StoredProcessDefinition.parse(v.definition)]),
  );
  // Each entry is named by its own version's definition and the specs added by it or before.
  const changes: HistoryDetail["changes"] = [];
  const catalogAt = RequirementCatalog.growing();
  const details: Details = historyRows.map((h) => {
    const detail = HistoryDetail.parse(h.detail);
    changes.push(...detail.changes);
    const names = catalogAt(definitions.get(h.process_version_id), detail.changes);
    return { entry: { ...h, ...names.historyNames(h) }, detail };
  });
  const history = details.map((d) => d.entry);
  const bySequence = new Map(history.map((h) => [h.sequence, h]));
  // Each version's catalog with every change, and each definition alone, the Case's own first.
  const withChanges = (id: string | undefined) =>
    RequirementCatalog.of(id ? definitions.get(id) : undefined, changes);
  const inForce = new Map(processVersionRows.map((v) => [v.id, withChanges(v.id)]));
  const alone = [row.process_version_id, ...definitions.keys()].map((id) =>
    RequirementCatalog.of(definitions.get(id), []),
  );
  /** A Requirement's name in the version in force at an entry, else in any version the Case had. */
  const requirementNameAt = (sequence: number | null, id: string): string => {
    const entry = sequence === null ? undefined : bySequence.get(sequence);
    const catalog = (entry && inForce.get(entry.process_version_id)) ?? withChanges(undefined);
    return (
      catalog.name(id) ??
      alone.map((c) => c.name(id)).find(Boolean) ??
      "A step no longer in any version"
    );
  };
  return { history, details, processVersionRows, requirementNameAt };
}

/** Evidence by the instant, with the Document, Version, and File it names, in entry order. */
async function bundleEvidence(
  tx: Tx,
  caseId: string,
  lastSequence: number,
  requirementNameAt: (sequence: number | null, id: string) => string,
) {
  type Document = NonNullable<AuditEvidence["document"]>;
  const evidenceRows = await rows<
    Record<string, unknown> & {
      id: string;
      requirement_id: string | null;
      form_response_id: string | null;
      created_by_actor_id: string;
      channel: string;
      sequence: number;
      document: Document | null;
    }
  >(
    tx,
    sql`SELECT ${evidenceColumns}, h.sequence::int AS sequence,
               CASE WHEN d.id IS NOT NULL AND f.id IS NOT NULL THEN json_build_object(
                 'id', d.id, 'name', d.name, 'document_type_slug', d.document_type_slug,
                 'document_type_name', COALESCE(dt.name, d.document_type_slug),
                 'version', json_build_object('id', dv.id, 'version_number', dv.version_number),
                 'file', json_build_object('id', f.id, 'sha256', f.sha256, 'size_bytes', f.size_bytes::float8,
                   'content_type', f.content_type, 'original_name', dv.original_name),
                 'bytes_included', false, 'bytes_path', NULL, 'bytes_left_out', 'not_asked') END AS document
          FROM evidence e
          LEFT JOIN case_requirements cr ON cr.id = e.case_requirement_id
          JOIN case_history h ON h.id = e.history_id
          LEFT JOIN document_versions dv ON dv.id = e.document_version_id
          LEFT JOIN documents d ON d.id = dv.document_id
          LEFT JOIN document_types dt ON dt.slug = d.document_type_slug
          LEFT JOIN files f ON f.id = dv.file_id
         WHERE e.case_id = ${caseId} AND h.sequence <= ${lastSequence}`,
  );
  return evidenceRows
    .map((e) => ({
      ...e,
      requirement_name: e.requirement_id ? requirementNameAt(e.sequence, e.requirement_id) : null,
    }))
    .sort(
      compareBy(
        (e) => e.sequence,
        (e) => e.id,
      ),
    );
}
type BundledEvidence = Awaited<ReturnType<typeof bundleEvidence>>;

/** The intake response and every response bound as Evidence by the instant, with their Forms. */
async function bundleFormResponses(
  tx: Tx,
  intakeResponseId: string | null,
  evidence: BundledEvidence,
) {
  const responseIds = [
    ...new Set(
      [intakeResponseId, ...evidence.map((e) => e.form_response_id)].filter(
        (id): id is string => typeof id === "string",
      ),
    ),
  ];
  if (responseIds.length === 0) return [];
  return rows<{
    id: string;
    project_id: string;
    form_version_id: string;
    values: Record<string, unknown>;
    submitted_by_actor_id: string;
    channel: string;
    submitted_at: Date;
    created_at: Date;
    form_id: string;
    form_name: string;
    version_number: number;
    schema: FormSchema;
  }>(
    tx,
    sql`SELECT r.id, r.project_id, r.form_version_id, r.values, r.created_by_actor_id AS submitted_by_actor_id, r.channel, r.submitted_at, r.created_at,
               f.id AS form_id, f.name AS form_name, v.version_number, v.schema
          FROM form_responses r JOIN form_versions v ON v.id = r.form_version_id JOIN forms f ON f.id = v.form_id
         WHERE r.id = ANY(${uuidArray(responseIds)})`,
  );
}
type ResponseRows = Awaited<ReturnType<typeof bundleFormResponses>>;

/**
 * Attribute values of the Record and this Case by the instant, and the Attributes that existed then:
 * those created by the last entry by then, judged by the database's clock as that entry recorded
 * it, since `attributes.created_at` is the database's time, and any that held a value by then. One
 * added later is not in the package.
 */
async function attributesAt(tx: Tx, loaded: LoadedCase, lastSequence: number, asOf: Date) {
  const row = loaded.row;
  const valueRows = await recordValueHistory(tx, {
    recordId: row.record_id,
    caseId: row.id,
    asOf,
  });
  const held = new Set(valueRows.map((v) => v.attribute_id));
  const existing = new Set(
    (
      await rows<{ id: string }>(
        tx,
        sql`SELECT a.id FROM attributes a
             WHERE a.id = ANY(${uuidArray(loaded.attributes.map((x) => x.id))})
               AND a.created_at <= (SELECT h.created_at FROM case_history h WHERE h.case_id = ${row.id} AND h.sequence = ${lastSequence})`,
      )
    ).map((a) => a.id),
  );
  const attributesAsOf = loaded.attributes.filter((a) => existing.has(a.id) || held.has(a.id));
  const attributeById = new Map(attributesAsOf.map((a) => [a.id, a]));
  return { valueRows, attributesAsOf, attributeById };
}
type ValueRows = Awaited<ReturnType<typeof attributesAt>>["valueRows"];
type Texter = Awaited<ReturnType<typeof valueTexter>>;

/**
 * The Comments as the package prints them (docs/audit-package.md, section 10): an edited one with
 * `edited_at` and its earlier bodies, oldest first, and the rest without either, so a package with
 * no edits keeps its bytes. A Comment deleted by the instant shows no body, so none of them. A
 * thread's first comment carries each resolve and reopen of its thread by the instant, in order,
 * who and when (`resolutions`, wave 7, CMP-6); one never resolved carries none.
 */
function withVersions(
  comments: Awaited<ReturnType<typeof commentsAsOf>>,
  versions: Awaited<ReturnType<typeof commentVersionsAsOf>>,
  resolutions: Awaited<ReturnType<typeof commentResolutionsAsOf>>,
) {
  return comments.map(({ edited_at, resolved_at: _at, resolved_by_actor_id: _by, ...rest }) => {
    const acts = resolutions
      .filter((r) => r.comment_id === rest.id)
      .map((r) => ({ resolved: r.resolved, at: r.created_at, by_actor_id: r.created_by_actor_id }));
    const c = acts.length ? { ...rest, resolutions: acts } : rest;
    if (!edited_at || c.body === null) return c;
    const bodies = versions.filter((v) => v.comment_id === c.id);
    return {
      ...c,
      edited_at,
      versions: bodies.slice(0, -1).map((v) => ({ body: v.body, created_at: v.created_at })),
    };
  });
}

/** Every Actor the package names, from each part that names one. */
function actorIdsNamed(parts: {
  startedBy: string;
  history: readonly { actor_id: string; on_behalf_of_actor_id: string | null }[];
  details: readonly { detail: HistoryDetail }[];
  decisions: readonly { actor_id: string; on_behalf_of_actor_id: string | null }[];
  evidence: readonly { created_by_actor_id: string }[];
  responses: readonly { submitted_by_actor_id: string }[];
  values: readonly { created_by_actor_id: string; attribute_id: string; value: unknown }[];
  attributeById: ReadonlyMap<string, { type: string }>;
  assignments: readonly { assignee_actor_id: string | null }[];
  comments: readonly {
    author_actor_id: string;
    deleted_by_actor_id?: string | null;
    resolutions?: readonly { by_actor_id: string }[];
    body?: string | null;
    versions?: readonly { body: string }[];
  }[];
  requirements: readonly AuditRequirement[];
  processVersions: readonly { saved_by_actor_id: string }[];
  policyVersions: readonly { saved_by_actor_id: string }[];
}): Set<string> {
  const ids = [
    parts.startedBy,
    ...parts.history.flatMap((h) => [h.actor_id, h.on_behalf_of_actor_id]),
    ...parts.details.flatMap(({ detail }) => [
      ...detail.changes.map((c) => c.by),
      ...sentenceActorIds(detail),
    ]),
    ...parts.decisions.flatMap((d) => [d.actor_id, d.on_behalf_of_actor_id]),
    ...parts.evidence.map((e) => e.created_by_actor_id),
    ...parts.responses.map((r) => r.submitted_by_actor_id),
    ...parts.values.flatMap((v) => [
      v.created_by_actor_id,
      parts.attributeById.get(v.attribute_id)?.type === "actor_reference"
        ? (v.value as { actor_id?: string }).actor_id
        : null,
    ]),
    ...parts.assignments.map((a) => a.assignee_actor_id),
    ...parts.comments.flatMap((c) => [
      c.author_actor_id,
      c.deleted_by_actor_id,
      ...(c.resolutions ?? []).map((r) => r.by_actor_id),
      ...[c.body, ...(c.versions ?? []).map((v) => v.body)].flatMap((b) =>
        b ? mentionIds(b) : [],
      ),
    ]),
    ...parts.requirements.flatMap((r) => [
      ...r.satisfiedBy.flatMap((s) => [s.actorId, s.deciderId]),
      ...r.needsReconfirmation.flatMap(({ decision: d }) => [d.actorId, d.deciderId]),
      r.waivedBy?.actorId,
      r.changedBy?.actorId,
    ]),
    ...[...parts.processVersions, ...parts.policyVersions].map((v) => v.saved_by_actor_id),
  ];
  return new Set(ids.filter((id): id is string => Boolean(id)));
}

/**
 * The Actors, by name: each with the names Decisions snapshotted when they differ from today's, and
 * the Roles they held in the Project or across the Organization at the instant.
 */
async function bundleActors(
  tx: Tx,
  actorIds: Set<string>,
  context: {
    decisions: readonly { actor_id: string; actor_display_name_snapshot: string }[];
    organization: { id: string; name: string };
    projectId: string;
    asOf: Date;
  },
) {
  const actorRows = await rows<{ id: string; display_name: string; kind: string }>(
    tx,
    sql`SELECT id, display_name, kind FROM actors WHERE id = ANY(${uuidArray([...actorIds])})`,
  );
  const parties = await participantParties(
    tx,
    actorRows.filter((a) => a.kind === "external_participant").map((a) => a.id),
    context.asOf,
  );
  const emails = await emailsOf(
    tx,
    actorRows.map((a) => a.id),
  );
  const roleRows = await rows<{ actor_id: string; name: string }>(
    tx,
    sql`SELECT g.actor_id, g.role AS name FROM ${grantsInForce(context.asOf)}
         WHERE g.actor_id = ANY(${uuidArray([...actorIds])})
           AND (g.project_id IS NULL OR g.project_id = ${context.projectId})`,
  );
  return actorRows
    .map((a) => ({
      ...a,
      display_name_snapshots: namesRecorded(context.decisions, a),
      organization: context.organization,
      roles_as_of: [
        ...new Set(roleRows.filter((r) => r.actor_id === a.id).map((r) => r.name)),
      ].sort(byCodeUnit),
      email: emails.get(a.id) ?? null,
      ...partyOf(parties.get(a.id)),
    }))
    .sort(byActorName);
}

/**
 * Each person's first opens by the instant (docs/audit-package.md, Certificate), of the Assignments
 * and the cited Versions the package holds, by when, then id.
 */
async function bundleOpens(
  tx: Tx,
  caseId: string,
  asOf: Date,
  held: { assignmentIds: ReadonlySet<string>; versionIds: ReadonlySet<string> },
) {
  const found = await rows<{
    id: string;
    actor_id: string;
    assignment_id: string | null;
    document_version_id: string | null;
    channel: string;
    opened_at: Date;
  }>(
    tx,
    sql`SELECT id, actor_id, assignment_id, document_version_id, channel, opened_at FROM case_opens
         WHERE case_id = ${caseId} AND opened_at <= ${asOf}`,
  );
  return found
    .filter((o) =>
      o.assignment_id
        ? held.assignmentIds.has(o.assignment_id)
        : held.versionIds.has(o.document_version_id ?? ""),
    )
    .sort(
      compareBy(
        (o) => iso(o.opened_at),
        (o) => o.id,
      ),
    );
}

/**
 * When each Assignment's notice went out by the instant, and how, for the Assignments the package
 * holds: the narrow copy of the notices (`assignment_notices`), by when, then Assignment, channel.
 */
async function bundleNotices(
  tx: Tx,
  caseId: string,
  asOf: Date,
  assignmentIds: ReadonlySet<string>,
) {
  const found = await rows<{ assignment_id: string; channel: string; sent_at: Date }>(
    tx,
    sql`SELECT assignment_id, channel, sent_at FROM assignment_notices
         WHERE case_id = ${caseId} AND sent_at <= ${asOf}`,
  );
  return found
    .filter((n) => assignmentIds.has(n.assignment_id))
    .sort(
      compareBy(
        (n) => iso(n.sent_at),
        (n) => n.assignment_id,
        (n) => n.channel,
      ),
    );
}

/** Each Member's and External Participant's address now, by Actor; the certificate prints it. */
async function emailsOf(tx: Tx, actorIds: readonly string[]): Promise<Map<string, string>> {
  const found = await rows<{ actor_id: string; email: string }>(
    tx,
    sql`SELECT actor_id, email FROM members WHERE actor_id = ANY(${uuidArray([...actorIds])})
        UNION ALL
        SELECT actor_id, email FROM external_participants WHERE actor_id = ANY(${uuidArray([...actorIds])})`,
  );
  return new Map(found.map((r) => [r.actor_id, r.email]));
}

/** An External Participant's Party as the Actors section names it (2). */
const partyOf = (party: { recordId: string; name: string | null } | undefined) =>
  party ? { party: { id: party.recordId, name: party.name ?? "A party" } } : {};

/** The names other than its own that an Actor's Decisions recorded, once each. */
export const namesRecorded = (
  decisions: readonly { actor_id: string; actor_display_name_snapshot: string }[],
  a: { id: string; display_name: string },
): string[] =>
  [
    ...new Set(
      decisions
        .filter((d) => d.actor_id === a.id && d.actor_display_name_snapshot !== a.display_name)
        .map((d) => d.actor_display_name_snapshot),
    ),
  ].sort(byCodeUnit);

/** The Policy versions a Decision or an entry cited by the instant, once each. */
function bundlePolicyVersions(
  tx: Tx,
  decisions: readonly { policy_version_ids: string[] }[],
  history: History,
) {
  return citedVersions(tx, [
    ...decisions.flatMap((d) => d.policy_version_ids),
    ...history.flatMap((h) => h.policy_version_ids),
  ]);
}

/** Each migration by the instant: the versions it moved between and what it changed. */
function bundleMigrations(details: Details, history: History) {
  return details.flatMap((d) => {
    const m = d.detail.migration;
    if (!m) return [];
    const before = history.findLast((h) => h.sequence < d.entry.sequence);
    return {
      history_id: d.entry.id,
      sequence: d.entry.sequence,
      occurred_at: d.entry.occurred_at,
      actor_id: d.entry.actor_id,
      from_process_version_id: before?.process_version_id ?? d.entry.process_version_id,
      to_process_version_id: d.entry.process_version_id,
      added: m.added,
      removed: m.removed,
      migrated: m.migrated,
      not_re_added: m.notReAdded,
      sentences: [...m.difference.sentences, ...(m.difference.noOneAble ?? [])],
    };
  });
}

/** Each reopening by the instant, with the end it undid (docs/audit-package.md, Summary). */
function bundleReopenings(details: Details) {
  let ended: { at: string; state: FinalState } | undefined;
  const out: NonNullable<AuditCase["reopenings"]> = [];
  for (const { entry, detail } of details) {
    for (const c of detail.changes) {
      if (c.kind === "ended") ended = { at: entry.occurred_at, state: c.state };
      if (c.kind !== "case_reopened" || !ended) continue;
      out.push({
        sequence: entry.sequence,
        occurred_at: entry.occurred_at,
        actor_id: entry.actor_id,
        reason: c.reason,
        ended_at: ended.at,
        final_state: ended.state,
      });
      ended = undefined;
    }
  }
  return out;
}

/** Each value with its Attribute's name and the value as the package prints it. */
function namedValues(
  valueRows: ValueRows,
  attributeById: ReadonlyMap<string, AttributeDef>,
  textOf: Texter,
) {
  return valueRows
    .map((v) => {
      const a = attributeById.get(v.attribute_id);
      return {
        ...v,
        attribute_name: a?.name ?? v.attribute,
        value_text: textOf(a ?? { type: "text", config: {} }, v.value),
      };
    })
    .sort(
      compareBy(
        (v) => iso(v.active_from),
        (v) => v.history_sequence,
        (v) => v.id,
      ),
    );
}

/** Each response with its Form, version, and every field's value as the package prints it. */
function namedResponses(responseRows: ResponseRows, textOf: Texter) {
  return responseRows
    .map(({ form_id, form_name, version_number, schema, ...r }) => ({
      ...r,
      form: { id: form_id, name: form_name },
      form_version: { id: r.form_version_id, version_number },
      fields: schema.fields.map((f) => ({
        slug: f.slug,
        label: f.label,
        value_text: textOf(
          { type: f.type, config: { options: f.options ?? [] } },
          r.values[f.slug],
        ),
      })),
    }))
    .sort(
      compareBy(
        (r) => iso(r.submitted_at),
        (r) => r.id,
      ),
    );
}

/**
 * What the assisted submission slice adds (docs/audit-package.md, section 11, JSON): the Case's runs
 * by `as_of`, as stored, a result the sample still hid left out and a suggestion no Return kept left
 * out, each with the first entry that names it; the entries' and the Decisions' runs, all left out
 * when the Case has no runs, so its package keeps its bytes; a Return's asks whenever it carries
 * any; and where the asks of each Return in force stand. It reads rows only: no model, no ceiling.
 */
async function bundleChecks<D extends Pick<DecisionAsOf, "check_run_ids" | "asks">>(
  tx: Tx,
  loaded: LoadedCase,
  asOf: Date,
  parts: { history: History; decisions: D[] },
) {
  const caseId = loaded.row.id;
  const runs = (
    await rows<Row>(
      tx,
      sql`SELECT ${runColumns}, ${hidden(asOf)} AS hidden FROM ${runsFrom(asOf)}
           WHERE r.case_id = ${caseId} AND ${recordedBy(asOf)} AND ${suggestionShown(null, asOf)}
           ORDER BY r.created_at, r.id`,
    )
  ).map(viewOf);
  const withRuns = runs.length > 0;
  const returned = await returnedAsks(tx, loaded, asOf, undefined);
  return {
    history: withRuns
      ? parts.history
      : parts.history.map(({ check_run_ids: _runs, check_overrides: _reasons, ...h }) => h),
    decisions: parts.decisions.map(({ check_run_ids, asks, ...d }) => ({
      ...d,
      ...(withRuns ? { check_run_ids } : {}),
      ...(asks.length ? { asks } : {}),
    })),
    added: {
      ...(withRuns
        ? {
            check_runs: runs.map(({ model, ...r }) => ({
              ...r,
              model_name: model?.name ?? null,
              model_version: model?.version ?? null,
              // The text extraction a run read is not in the package; its Version and hash are.
              inputs: r.inputs.map(({ ref: { rendition_ids: _, ...ref }, ...i }) => ({
                ...i,
                ref,
              })),
              sequence:
                parts.history.find((h) => h.check_run_ids?.includes(r.id))?.sequence ?? null,
            })),
          }
        : {}),
      ...(Object.keys(returned).length ? { returned_asks: returned } : {}),
    },
    actorIds: runs.flatMap((r) => [
      r.asked_by_actor_id,
      ...(r.override ? [r.override.actor_id] : []),
    ]),
  };
}

/**
 * The Case's Meetings by the instant (wave 6; docs/audit-package.md, Meetings and pages): each
 * Meeting added by then, its attendees, and its consent events by then in order. No transcript
 * segment, note, or chat is read.
 */
async function bundleMeetings(tx: Tx, caseId: string, asOf: Date) {
  const meetings = await rows<{
    id: string;
    title: string;
    starts_at: Date;
    ends_at: Date | null;
    source: "ofrecord" | "teams" | "upload";
  }>(
    tx,
    sql`SELECT m.id, m.title, m.starts_at, m.ends_at, m.source FROM meetings m
          JOIN meeting_cases mc ON mc.meeting_id = m.id
         WHERE mc.case_id = ${caseId} AND m.created_at <= ${asOf}
         ORDER BY m.starts_at, m.id`,
  );
  if (!meetings.length) return [];
  const ids = meetings.map((m) => m.id);
  const attendees = await rows<{
    id: string;
    meeting_id: string;
    actor_id: string | null;
    name: string;
    kind: "member" | "external_participant" | "outside";
  }>(
    tx,
    sql`SELECT id, meeting_id, actor_id, name, kind FROM meeting_attendees
         WHERE meeting_id = ANY(${uuidArray(ids)}) AND created_at <= ${asOf} ORDER BY created_at, id`,
  );
  const events = await rows<{
    id: string;
    meeting_id: string;
    kind: string;
    attendee_id: string | null;
    actor_id: string;
    rule_ids: { id: string; version: number }[];
    segment_id: string | null;
    occurred_at: Date;
  }>(
    tx,
    sql`SELECT id, meeting_id, kind, attendee_id, actor_id, rule_ids, segment_id, occurred_at
          FROM meeting_consent_events
         WHERE meeting_id = ANY(${uuidArray(ids)}) AND occurred_at <= ${asOf}
         ORDER BY occurred_at, id`,
  );
  return meetings.map((m) => ({
    ...m,
    attendees: attendees.filter((a) => a.meeting_id === m.id).map(({ meeting_id: _, ...a }) => a),
    consent_events: events.filter((e) => e.meeting_id === m.id).map(({ meeting_id: _, ...e }) => e),
  }));
}

const instantOf = (at: string | null) => (at === null ? null : new Date(at).toISOString());

/**
 * The legal holds that may reach the Case's material, each with how it applies, and its Meetings'
 * transcripts the disposal job removed, by the instant (wave 6, slice F), read through the records
 * role's `case_retention`, so the package prints them whoever generates it.
 */
async function bundleRetention(tx: Tx, caseId: string, asOf: Date) {
  const [found] = await rows<{
    r: { holds: AuditLegalHold[]; disposals: AuditDisposal[] } | null;
  }>(tx, sql`SELECT case_retention(${caseId}, ${asOf}) AS r`);
  const holds = (found?.r?.holds ?? []).map((h) => ({
    ...h,
    placed_at: instantOf(h.placed_at) as string,
    released_at: instantOf(h.released_at),
  }));
  const disposals = (found?.r?.disposals ?? []).map((d) => ({
    ...d,
    ran_at: instantOf(d.ran_at) as string,
  }));
  return { holds, disposals };
}

export async function buildBundle(tx: Tx, input: BuildInput): Promise<AuditBundle> {
  await lockForRead(tx, input);

  const asOf = input.asOf;
  const loaded = await loadCase(
    { tx, now: asOf, defaults: input.defaults },
    { ...input, withHistory: true },
  );
  const row = loaded.row;
  const lastSequence = loaded.state.lastSequence;
  const { organization, project, process, object } = await loadHeading(
    tx,
    input.projectId,
    row.process_id,
  );
  const { history, details, processVersionRows, requirementNameAt } = await bundleHistory(
    tx,
    loaded,
  );

  // The evaluation at the instant, its pools asked by the grants in force then (loadCase).
  const evaluation = evaluate(loaded.state, asOf);
  const requirementsAsOf: AuditRequirement[] = evaluation.requirements.map((r) => ({
    ...r,
    explanation: explanationWithDue(r),
    case_requirement_id: loaded.requirementRowIds.get(r.id) ?? null,
  }));

  // Decisions, with the deadline each met or missed and the Requirements of a Condition set (2).
  const setBy = (id: string) =>
    loaded.state.changes.flatMap((c) =>
      c.kind === "added" && c.origin === "condition" && c.decisionId === id
        ? [c.requirementId]
        : [],
    );
  const decisions = (await decisionsAsOf(tx, row.id, lastSequence)).map(
    ({ reauthenticated_at, signature_meaning, ...d }) => ({
      ...d,
      ...(reauthenticated_at ? { reauthenticated_at } : {}),
      ...(signature_meaning ? { signature_meaning } : {}),
      ...(setBy(d.id).length ? { condition_requirement_ids: setBy(d.id) } : {}),
      deadline_met:
        d.due_at_snapshot == null
          ? null
          : new Date(d.occurred_at).getTime() <= new Date(d.due_at_snapshot).getTime(),
    }),
  );
  const checks = await bundleChecks(tx, loaded, asOf, { history, decisions });
  const evidence = await bundleEvidence(tx, row.id, lastSequence, requirementNameAt);
  const responseRows = await bundleFormResponses(tx, row.intake_form_response_id, evidence);
  const { valueRows, attributesAsOf, attributeById } = await attributesAt(
    tx,
    loaded,
    lastSequence,
    asOf,
  );
  // The package's Assignment is its own shape (packages/schemas, audit-package.ts): no Role.
  const assignments = (await assignmentsAsOf(tx, row.id, asOf, { onlyOpen: false })).map(
    ({ assignee_role: _role, ...a }) => a,
  );
  const comments = withVersions(
    await commentsAsOf(tx, row.id, asOf),
    await commentVersionsAsOf(tx, row.id, asOf),
    await commentResolutionsAsOf(tx, row.id, asOf),
  );
  const policyVersions = await bundlePolicyVersions(tx, decisions, history);
  const notices = await bundleNotices(tx, row.id, asOf, new Set(assignments.map((a) => a.id)));
  const opens = await bundleOpens(tx, row.id, asOf, {
    assignmentIds: new Set(assignments.map((a) => a.id)),
    versionIds: new Set(evidence.flatMap((x) => (x.document ? [x.document.version.id] : []))),
  });

  const named = actorIdsNamed({
    startedBy: starterIdOf(row),
    history,
    details,
    decisions,
    evidence,
    responses: responseRows,
    values: valueRows,
    attributeById,
    assignments,
    comments,
    requirements: requirementsAsOf,
    processVersions: processVersionRows,
    policyVersions,
  });
  const meetings = await bundleMeetings(tx, row.id, asOf);
  const retention = await bundleRetention(tx, row.id, asOf);
  const meetingActors = [
    ...meetings.flatMap((m) => m.consent_events.map((e) => e.actor_id)),
    ...retention.holds.flatMap((h) =>
      h.released_by_actor_id
        ? [h.placed_by_actor_id, h.released_by_actor_id]
        : [h.placed_by_actor_id],
    ),
  ];
  for (const id of [...checks.actorIds, ...opens.map((o) => o.actor_id), ...meetingActors])
    named.add(id);
  const actors = await bundleActors(tx, named, {
    decisions,
    organization,
    projectId: input.projectId,
    asOf,
  });
  const textOf = await valueTexter(
    tx,
    [
      ...valueRows.map((v) => ({ type: attributeById.get(v.attribute_id)?.type ?? "text", ...v })),
      ...responseRows.flatMap((r) =>
        r.schema.fields.map((f) => ({ ...f, value: r.values[f.slug] })),
      ),
    ],
    asOf,
  );
  const attributeHistory = namedValues(valueRows, attributeById, textOf);

  // The Record's name at the instant, by the rule every read as of an instant names it by.
  const recordName =
    (await recordNames(tx, [row.record_id], asOf)).text(row.record_id) ?? caseLabel(row.number);
  const reopenings = bundleReopenings(details);
  const caseItem = {
    id: row.id,
    number: row.number,
    display_name: caseLabel(row.number),
    record: {
      id: row.record_id,
      object,
      display_name: recordName,
    },
    process,
    process_version_id: row.process_version_id,
    started_at: row.started_at,
    started_by_actor_id: starterIdOf(row),
    ended_at: row.ended_at,
    final_state: row.final_state,
    requirements_as_of: requirementsAsOf,
    milestones_as_of: evaluation.milestones,
    stages_as_of: evaluation.stages,
    history: checks.history,
    decisions: checks.decisions,
    evidence,
    form_responses: namedResponses(responseRows, textOf),
    attributes: attributesAsOf
      .map((a) => ({
        id: a.id,
        slug: a.slug,
        name: a.name,
        type: a.type,
        owner_kind: a.process_id ? ("process" as const) : ("object" as const),
      }))
      .sort(compareBy((a) => a.id)),
    attribute_history: attributeHistory,
    assignments,
    comments,
    shares: [],
    migrations: bundleMigrations(details, history),
    opens,
    notices,
    integrity: sequenceIntegrity(history.map((h) => h.sequence)),
    ...(reopenings.length ? { reopenings } : {}),
    ...checks.added,
    ...(meetings.length ? { meetings } : {}),
    ...(retention.holds.length ? { legal_holds: retention.holds } : {}),
    ...(retention.disposals.length ? { disposals: retention.disposals } : {}),
  };

  // Each connected client a channel came through, named once, as each Actor is.
  const clients = await clientNames(
    tx,
    [
      ...caseItem.history,
      ...caseItem.decisions,
      ...caseItem.evidence,
      ...caseItem.form_responses,
      ...caseItem.attribute_history,
      ...caseItem.comments,
      ...(caseItem.check_runs ?? []),
    ].map((x) => x.channel),
  );

  const bundle = {
    schema_version: AUDIT_BUNDLE_SCHEMA_VERSION,
    as_of: asOf,
    organization,
    project,
    filter: { case_ids: [row.id] },
    cases: [caseItem],
    actors,
    clients: [...clients].map(([channel, name]) => ({ channel, name })).sort(byChannel),
    policy_versions: policyVersions
      .map(({ policy_name, policy_slug, policy_citation, ...v }) => ({
        ...v,
        policy: {
          id: v.policy_id,
          name: policy_name,
          slug: policy_slug,
          citation: policy_citation,
        },
      }))
      .sort(byPolicyVersion),
    process_versions: processVersionRows.map((v) => ({
      ...v,
      process,
    })),
  };
  // Wire values throughout (ISO strings for instants), then the one shape the package promises.
  return AuditBundle.parse(serialize(bundle));
}

/**
 * The bundle of a package of several Cases from each Case's own (docs/audit-package.md, JSON): the
 * Cases in the order given, which is id order, and each Actor, connected client, Policy version, and
 * Process version once, in the orders one Case's bundle keeps them in, an Actor with every name its
 * Decisions recorded, a client by the last Case's name. One Case asked for by id is its own bundle,
 * unchanged.
 */
export function packageBundle(
  bundles: AuditBundle[],
  terms: AuditFilterTerm[] | null,
  chosenAt?: Date,
): AuditBundle {
  const [first] = bundles;
  if (!first) throw new Error("A package names at least one case.");
  if (bundles.length === 1 && !terms) return first;
  const once = <T extends { id: string }>(pick: (b: AuditBundle) => T[]) => [
    ...new Map(bundles.flatMap(pick).map((item) => [item.id, item])).values(),
  ];
  const snapshots = new Map<string, Set<string>>();
  for (const a of bundles.flatMap((b) => b.actors))
    snapshots.set(a.id, new Set([...(snapshots.get(a.id) ?? []), ...a.display_name_snapshots]));
  return {
    ...first,
    filter: {
      case_ids: bundles.flatMap((b) => b.filter.case_ids),
      ...(terms ? { list_cases: terms } : {}),
      ...(terms && chosenAt ? { chosen_at: chosenAt.toISOString() } : {}),
    },
    cases: bundles.flatMap((b) => b.cases),
    actors: once((b) => b.actors)
      .map((a) => ({
        ...a,
        display_name_snapshots: [...(snapshots.get(a.id) ?? [])].sort(byCodeUnit),
      }))
      .sort(byActorName),
    // A channel two Cases name differently takes the last Case's name, as an Actor does.
    clients: [
      ...new Map(bundles.flatMap((b) => b.clients).map((c) => [c.channel, c])).values(),
    ].sort(byChannel),
    policy_versions: once((b) => b.policy_versions).sort(byPolicyVersion),
    process_versions: once((b) => b.process_versions).sort(byVersion),
  };
}
