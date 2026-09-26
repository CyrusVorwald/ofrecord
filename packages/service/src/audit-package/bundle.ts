import { evaluate } from "@ofrecord/engine";
import {
  AUDIT_BUNDLE_SCHEMA_VERSION,
  AuditBundle,
  type AuditRequirement,
  type FormSchema,
  HistoryDetail,
  type HistoryEntryPublic,
  ProcessDefinition,
} from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { assignmentsAsOf, decisionsAsOf } from "../cases/as-of.ts";
import { specsOf, withHistoryNames } from "../cases/history-names.ts";
import { loadCase } from "../cases/load-state.ts";
import { evidenceColumns, historyColumns } from "../cases/rows.ts";
import { commentsAsOf } from "../comments/index.ts";
import { notFound } from "../errors.ts";
import { recordValueHistory } from "../records/index.ts";
import type { AttributeDef } from "../records/values.ts";
import { serialize } from "../serialize.ts";
import { one, rows, type Tx } from "../session/index.ts";
import { uuidArray } from "../sql.ts";
import { byCodeUnit } from "../text.ts";

/**
 * The Audit package's bundle for one Case as of an instant (docs/audit-package.md): everything the
 * PDF, the CSVs, and `package.json` show, read once under share locks on the Record, the Case, and
 * the Documents its Evidence names, so no write lands halfway through. The caller holds that lock only for this read: the job commits
 * before it renders. Nothing recorded after the instant is read, and nothing that changed after it
 * shows its later state. Names with no snapshot (Organization, Project, Process, Object, Document,
 * document type, Form, Policy, Attribute, and Actor) are today's. Every list has a fixed order that compares strings by
 * UTF-16 code unit, never by locale, so the same inputs give the same bytes.
 */
export interface BuildInput {
  caseId: string;
  projectId: string;
  asOf: Date;
  requesterActorId: string;
}

/** Orders by each key in turn: numbers numerically, strings by code unit, null first. */
function compareBy<T>(...keys: ((item: T) => string | number | null | undefined)[]) {
  return (a: T, b: T): number => {
    for (const key of keys) {
      const x = key(a) ?? null;
      const y = key(b) ?? null;
      if (x === y) continue;
      if (x === null) return -1;
      if (y === null) return 1;
      if (typeof x === "number" && typeof y === "number") return x - y;
      return byCodeUnit(String(x), String(y));
    }
    return 0;
  };
}

const iso = (d: Date | string | null | undefined): string | null =>
  d === null || d === undefined ? null : typeof d === "string" ? d : d.toISOString();

/**
 * The Record's name in the package: the value at the instant of the first `text` Attribute of its
 * Object, in creation order, that has one; else the Case's own label.
 */
export function recordDisplayName(
  attributes: readonly Pick<AttributeDef, "id" | "type" | "object_id">[],
  values: readonly {
    attribute_id: string;
    case_id: string | null;
    value: unknown;
    active_until: string | null;
  }[],
  caseNumber: number,
): string {
  const texts = attributes
    .filter((a) => a.type === "text" && a.object_id !== null)
    .sort(compareBy((a) => a.id));
  for (const a of texts) {
    const held = values.find(
      (v) =>
        v.attribute_id === a.id &&
        v.case_id === null &&
        v.active_until === null &&
        typeof v.value === "string" &&
        v.value.trim() !== "",
    );
    if (held) return (held.value as string).trim();
  }
  return `Case ${caseNumber}`;
}

/** Whether the history holds every sequence number from 1 to the last. */
export function sequenceIntegrity(sequences: readonly number[]) {
  const sorted = [...sequences].sort((a, b) => a - b);
  const last = sorted[sorted.length - 1] ?? null;
  const present = new Set(sorted);
  const missing: number[] = [];
  for (let n = 1; last !== null && n <= last; n++) if (!present.has(n)) missing.push(n);
  const duplicated = present.size !== sorted.length;
  return {
    first_sequence: sorted[0] ?? null,
    last_sequence: last,
    contiguous: missing.length === 0 && !duplicated && (last === null || sorted[0] === 1),
    missing_sequences: missing,
  };
}

type Options = { id: string; label: string }[];

/** A value as a person reads it: amounts with their currency, options by label, people by name. */
function valueText(
  type: string,
  value: unknown,
  options: Options,
  actorName: (id: string) => string,
): string {
  if (value === null || value === undefined) return "";
  switch (type) {
    case "currency": {
      const v = value as { amount?: string; currency?: string };
      return [v.amount, v.currency].filter(Boolean).join(" ");
    }
    case "checkbox":
      return value === true ? "Yes" : "No";
    case "select":
    case "multi_select": {
      const id =
        typeof value === "string" ? value : ((value as { option_id?: string }).option_id ?? "");
      return options.find((o) => o.id === id)?.label ?? id;
    }
    case "phone":
      return typeof value === "string" ? value : ((value as { e164?: string }).e164 ?? "");
    case "actor_reference": {
      const id = (value as { actor_id?: string }).actor_id;
      return id ? actorName(id) : "";
    }
    case "record_reference":
      return "Another record";
    case "location":
      return typeof value === "object"
        ? Object.values(value as Record<string, unknown>)
            .filter((v) => typeof v === "string" && v !== "")
            .join(", ")
        : String(value);
    default:
      return typeof value === "string" || typeof value === "number"
        ? String(value)
        : JSON.stringify(value);
  }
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

export async function buildBundle(tx: Tx, input: BuildInput): Promise<AuditBundle> {
  await lockForRead(tx, input);

  const asOf = input.asOf;
  const loaded = await loadCase(tx, { caseId: input.caseId, projectId: input.projectId, asOf });
  const row = loaded.row as typeof loaded.row & { started_at: Date; ended_at: Date | null };
  const lastSequence = loaded.state.lastSequence;

  const organization = await one<{ id: string; name: string }>(
    tx,
    sql`SELECT o.id, o.name FROM organizations o JOIN projects p ON p.organization_id = o.id WHERE p.id = ${input.projectId}`,
  );
  const project = await one<{ id: string; name: string }>(
    tx,
    sql`SELECT id, name FROM projects WHERE id = ${input.projectId}`,
  );
  const process = await one<{ id: string; name: string; object_id: string }>(
    tx,
    sql`SELECT id, name, object_id FROM processes WHERE id = ${row.process_id}`,
  );
  const object = await one<{ id: string; name: string }>(
    tx,
    sql`SELECT id, name FROM objects WHERE id = ${process?.object_id ?? null}`,
  );
  if (!organization || !project || !process || !object) throw notFound("That case was not found.");

  // History, named by the version in force at each entry.
  const historyRows = await rows<
    Omit<
      HistoryEntryPublic,
      "requirement_name" | "open_requirements_after" | "milestone_names_after"
    >
  >(
    tx,
    sql`SELECT ${historyColumns} FROM case_history h LEFT JOIN case_requirements cr ON cr.id = h.case_requirement_id
         WHERE h.case_id = ${row.id} AND h.sequence <= ${lastSequence} ORDER BY h.sequence, h.id`,
  );
  const history = await withHistoryNames(tx, row.id, historyRows);

  // Every Process version the Case ran under by the instant, oldest first.
  const versionIds = [
    ...new Set([...history.map((h) => h.process_version_id), row.process_version_id]),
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
    sql`SELECT id, process_id, version_number, definition, definition_schema_version, verification_report, source, saved_by_actor_id, created_at
          FROM process_versions WHERE id = ANY(${uuidArray(versionIds)})`,
  );
  processVersionRows.sort(
    compareBy(
      (v) => v.version_number,
      (v) => v.id,
    ),
  );
  const definitions = new Map(
    processVersionRows.map((v) => [v.id, ProcessDefinition.parse(v.definition)]),
  );
  const details = history.map((h) => ({ entry: h, detail: HistoryDetail.parse(h.detail) }));
  const specs = specsOf(details.flatMap((d) => d.detail.changes));
  /** A Requirement's name in the version in force at an entry, else in any version the Case had. */
  const requirementNameAt = (sequence: number | null, id: string): string => {
    const entry = sequence === null ? undefined : history.find((h) => h.sequence === sequence);
    const inForce = entry ? definitions.get(entry.process_version_id) : undefined;
    const fromVersion = (d: ProcessDefinition | undefined) =>
      d?.requirements.find((r) => r.id === id)?.name;
    return (
      fromVersion(inForce) ??
      specs.get(id)?.name ??
      fromVersion(definitions.get(row.process_version_id)) ??
      processVersionRows.map((v) => fromVersion(definitions.get(v.id))).find(Boolean) ??
      id
    );
  };

  // The evaluation at the instant, without what today's grants decide.
  const evaluation = evaluate(loaded.state, asOf);
  const requirementsAsOf: AuditRequirement[] = evaluation.requirements.map(
    ({ eligible: _e, barred: _b, waitingOn: _w, ...r }) => ({
      ...r,
      case_requirement_id: loaded.requirementRowIds.get(r.id) ?? null,
    }),
  );

  // Decisions, with the deadline each met or missed.
  const decisions = (await decisionsAsOf(tx, row.id, lastSequence)).map((d) => {
    const due = iso(d.due_at_snapshot as Date | string | null);
    const at = iso(d.occurred_at as Date | string) as string;
    return { ...d, deadline_met: due === null ? null : at <= due };
  });
  decisions.sort(
    compareBy(
      (d) => d.sequence,
      (d) => d.id,
    ),
  );

  // Evidence, with the Document, Version, and File it names.
  const evidenceRows = await rows<
    Record<string, unknown> & {
      id: string;
      requirement_id: string | null;
      sequence: number;
      doc_id: string | null;
      doc_name: string | null;
      doc_type_slug: string | null;
      doc_type_name: string | null;
      version_id: string | null;
      version_number: number | null;
      file_id: string | null;
      file_sha256: string | null;
      file_size: number | null;
      file_content_type: string | null;
      file_original_name: string | null;
    }
  >(
    tx,
    sql`SELECT ${evidenceColumns}, h.sequence::int AS sequence,
               d.id AS doc_id, d.name AS doc_name, d.document_type_slug AS doc_type_slug, dt.name AS doc_type_name,
               dv.id AS version_id, dv.version_number AS version_number,
               f.id AS file_id, f.sha256 AS file_sha256, f.size_bytes::float8 AS file_size, f.content_type AS file_content_type, f.original_name AS file_original_name
          FROM evidence e
          LEFT JOIN case_requirements cr ON cr.id = e.case_requirement_id
          JOIN case_history h ON h.id = e.history_id
          LEFT JOIN document_versions dv ON dv.id = e.document_version_id
          LEFT JOIN documents d ON d.id = dv.document_id
          LEFT JOIN document_types dt ON dt.slug = d.document_type_slug
          LEFT JOIN files f ON f.id = dv.file_id
         WHERE e.case_id = ${row.id} AND h.sequence <= ${lastSequence}`,
  );
  const evidence = evidenceRows
    .map((e) => {
      const {
        doc_id,
        doc_name,
        doc_type_slug,
        doc_type_name,
        version_id,
        version_number,
        file_id,
        file_sha256,
        file_size,
        file_content_type,
        file_original_name,
        ...item
      } = e;
      return {
        ...item,
        requirement_name: e.requirement_id ? requirementNameAt(e.sequence, e.requirement_id) : null,
        document:
          doc_id && version_id && file_id
            ? {
                id: doc_id,
                name: doc_name ?? "",
                document_type_slug: doc_type_slug ?? "",
                document_type_name: doc_type_name ?? doc_type_slug ?? "",
                version: { id: version_id, version_number: version_number ?? 0 },
                file: {
                  id: file_id,
                  sha256: file_sha256 ?? "",
                  size_bytes: file_size ?? 0,
                  content_type: file_content_type ?? "",
                  original_name: file_original_name ?? "",
                },
                bytes_included: false as const,
              }
            : null,
      };
    })
    .sort(
      compareBy(
        (e) => e.sequence,
        (e) => e.id,
      ),
    );

  // Form responses: the intake and every one bound as Evidence by the instant.
  const responseIds = [
    ...new Set(
      [
        row.intake_form_response_id,
        ...evidence.map((e) => (e as { form_response_id?: string | null }).form_response_id),
      ].filter((id): id is string => typeof id === "string"),
    ),
  ];
  const responseRows = responseIds.length
    ? await rows<{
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
        sql`SELECT r.id, r.project_id, r.form_version_id, r.values, r.submitted_by_actor_id, r.channel, r.submitted_at, r.created_at,
                   f.id AS form_id, f.name AS form_name, v.version_number, v.schema
              FROM form_responses r JOIN form_versions v ON v.id = r.form_version_id JOIN forms f ON f.id = v.form_id
             WHERE r.id = ANY(${uuidArray(responseIds)})`,
      )
    : [];

  // Attribute values of the Record and this Case by the instant.
  const valueRows = await recordValueHistory(tx, {
    recordId: row.record_id,
    caseId: row.id,
    asOf,
  });
  // The Attributes that existed at the instant: those created by the last entry by then, judged by
  // the database's clock as that entry recorded it, since `attributes.created_at` is the database's
  // time, and any that held a value by then. One added later is not in the package.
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

  // Every Actor the package names.
  const actorIds = new Set<string>([row.created_by_actor_id]);
  const addActor = (id: string | null | undefined) => {
    if (id) actorIds.add(id);
  };
  for (const h of history) {
    addActor(h.actor_id);
    addActor(h.on_behalf_of_actor_id);
  }
  for (const d of details) {
    for (const c of d.detail.changes) addActor(c.by);
    for (const id of d.detail.reassignment?.actor_ids ?? []) addActor(id);
  }
  for (const d of decisions) {
    addActor(d.actor_id);
    addActor(d.on_behalf_of_actor_id);
  }
  for (const e of evidenceRows) addActor(e.created_by_actor_id as string);
  for (const r of responseRows) addActor(r.submitted_by_actor_id);
  for (const v of valueRows) {
    addActor(v.created_by_actor_id);
    const a = attributeById.get(v.attribute_id);
    if (a?.type === "actor_reference") addActor((v.value as { actor_id?: string }).actor_id);
  }
  const assignments = (await assignmentsAsOf(tx, row.id, asOf, { onlyOpen: false })).sort(
    compareBy(
      (a) => iso(a.created_at as Date | string),
      (a) => a.id,
    ),
  );
  for (const a of assignments) addActor(a.assignee_actor_id);
  const comments = await commentsAsOf(tx, row.id, asOf);
  for (const c of comments) addActor(c.author_actor_id);
  for (const r of requirementsAsOf) {
    for (const s of r.satisfiedBy) {
      addActor(s.actorId);
      addActor(s.deciderId);
    }
    for (const n of r.needsReconfirmation) {
      addActor(n.decision.actorId);
      addActor(n.decision.deciderId);
    }
    addActor(r.waivedBy?.actorId);
    addActor(r.changedBy?.actorId);
  }
  for (const v of processVersionRows) addActor(v.saved_by_actor_id);

  // Policy versions cited by a Decision or an entry by the instant, once each.
  const policyVersionIds = [
    ...new Set([
      ...decisions.flatMap((d) => d.policy_version_ids),
      ...history.flatMap((h) => h.policy_version_ids),
    ]),
  ];
  const policyVersions = policyVersionIds.length
    ? await rows<{
        id: string;
        policy_id: string;
        version_number: number;
        text: string;
        effective_from: string;
        effective_until: string | null;
        source_url: string | null;
        saved_by_actor_id: string;
        created_at: Date;
        policy_name: string;
        policy_slug: string;
        policy_citation: string | null;
      }>(
        tx,
        sql`SELECT v.id, v.policy_id, v.version_number, v.text, v.effective_from::text AS effective_from, v.effective_until::text AS effective_until,
                   v.source_url, v.saved_by_actor_id, v.created_at, p.name AS policy_name, p.slug AS policy_slug, p.citation AS policy_citation
              FROM policy_versions v JOIN policies p ON p.id = v.policy_id
             WHERE v.id = ANY(${uuidArray(policyVersionIds)})`,
      )
    : [];
  policyVersions.sort(
    compareBy(
      (v) => v.policy_name,
      (v) => v.version_number,
      (v) => v.id,
    ),
  );
  for (const v of policyVersions) addActor(v.saved_by_actor_id);

  const actorRows = await rows<{ id: string; display_name: string; kind: string }>(
    tx,
    sql`SELECT id, display_name, kind FROM actors WHERE id = ANY(${uuidArray([...actorIds])})`,
  );
  const roleRows = await rows<{ actor_id: string; name: string }>(
    tx,
    sql`SELECT m.actor_id, r.name
          FROM role_grants rg JOIN roles r ON r.id = rg.role_id JOIN members m ON m.id = rg.member_id
         WHERE m.actor_id = ANY(${uuidArray([...actorIds])})
           AND rg.created_at <= ${asOf} AND (rg.revoked_at IS NULL OR rg.revoked_at > ${asOf})
           AND (rg.project_id IS NULL OR rg.project_id = ${input.projectId})`,
  );
  const actorName = (id: string) => actorRows.find((a) => a.id === id)?.display_name ?? "Someone";
  const actors = actorRows
    .map((a) => ({
      id: a.id,
      display_name: a.display_name,
      kind: a.kind,
      display_name_snapshots: [
        ...new Set(
          decisions
            .filter((d) => d.actor_id === a.id && d.actor_display_name_snapshot !== a.display_name)
            .map((d) => d.actor_display_name_snapshot),
        ),
      ].sort(byCodeUnit),
      organization: { id: organization.id, name: organization.name },
      roles_as_of: [
        ...new Set(roleRows.filter((r) => r.actor_id === a.id).map((r) => r.name)),
      ].sort(byCodeUnit),
    }))
    .sort(
      compareBy(
        (a) => a.display_name,
        (a) => a.id,
      ),
    );

  const attributeHistory = valueRows
    .map((v) => {
      const a = attributeById.get(v.attribute_id);
      const options = ((a?.config as { options?: Options } | undefined)?.options ?? []) as Options;
      return {
        ...v,
        attribute_name: a?.name ?? v.attribute,
        value_text: valueText(a?.type ?? "text", v.value, options, actorName),
      };
    })
    .map((v) => serialize(v))
    .sort(
      compareBy(
        (v) => iso(v.active_from as Date | string),
        (v) => v.history_sequence,
        (v) => v.id,
      ),
    );

  const formResponses = responseRows
    .map((r) => ({
      id: r.id,
      project_id: r.project_id,
      form_version_id: r.form_version_id,
      values: r.values,
      submitted_by_actor_id: r.submitted_by_actor_id,
      channel: r.channel,
      submitted_at: r.submitted_at,
      created_at: r.created_at,
      form: { id: r.form_id, name: r.form_name },
      form_version: { id: r.form_version_id, version_number: r.version_number },
      fields: r.schema.fields.map((f) => ({
        slug: f.slug,
        label: f.label,
        value_text: valueText(f.type, r.values[f.slug], f.options ?? [], actorName),
      })),
    }))
    .sort(
      compareBy(
        (r) => iso(r.submitted_at),
        (r) => r.id,
      ),
    );

  const migrations = details
    .filter((d) => d.entry.command === "migrate_case" && d.detail.migration)
    .map((d) => {
      const before = history.filter((h) => h.sequence < d.entry.sequence).pop();
      const m = d.detail.migration as NonNullable<HistoryDetail["migration"]>;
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
        sentences: m.difference.sentences,
      };
    });

  const values = attributeHistory as unknown as Parameters<typeof recordDisplayName>[1];
  const caseItem = {
    id: row.id,
    number: row.number,
    display_name: `Case ${row.number}`,
    record: {
      id: row.record_id,
      object: { id: object.id, name: object.name },
      display_name: recordDisplayName(attributesAsOf, values, row.number),
    },
    process: { id: process.id, name: process.name },
    process_version_id: row.process_version_id,
    started_at: row.started_at,
    started_by_actor_id: row.created_by_actor_id,
    ended_at: row.ended_at,
    final_state: row.final_state,
    requirements_as_of: requirementsAsOf,
    milestones_as_of: evaluation.milestones,
    stages_as_of: evaluation.stages,
    history,
    decisions,
    evidence,
    form_responses: formResponses,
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
    migrations,
    integrity: sequenceIntegrity(history.map((h) => h.sequence)),
  };

  const bundle = {
    schema_version: AUDIT_BUNDLE_SCHEMA_VERSION,
    as_of: asOf,
    organization: { id: organization.id, name: organization.name },
    project: { id: project.id, name: project.name },
    filter: { case_ids: [row.id] },
    cases: [caseItem],
    actors,
    policy_versions: policyVersions.map(({ policy_name, policy_slug, policy_citation, ...v }) => ({
      ...v,
      policy: { id: v.policy_id, name: policy_name, slug: policy_slug, citation: policy_citation },
    })),
    process_versions: processVersionRows.map((v) => ({
      ...v,
      process: { id: process.id, name: process.name },
    })),
  };
  // Wire values throughout (ISO strings for instants), then the one shape the package promises.
  return AuditBundle.parse(serialize(bundle));
}
