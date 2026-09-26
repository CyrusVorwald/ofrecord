import type { AuditBundle, AuditCase } from "@ofrecord/schemas";
import { byCodeUnit } from "../text.ts";

/**
 * CSV for the Audit package (docs/audit-package.md, CSV): RFC 4180 with CRLF line ends, a UTF-8 byte
 * order mark so spreadsheet programs read the encoding, and a header row. Text a spreadsheet would
 * run as a formula is prefixed with an apostrophe (OWASP, CSV injection); numbers are written as they
 * are. Arrays are joined with semicolons, null is an empty cell, booleans are `true` and `false`.
 */
export type CsvValue = string | number | boolean | null | undefined | readonly (string | number)[];

export const CSV_BOM = String.fromCharCode(0xfeff);

/** First characters a spreadsheet treats as the start of a formula, with their full-width forms. */
const formulaStart = /^[=+\-@\t\r＝＋－＠]/;
const needsQuotes = /[",\r\n]/;

function text(value: string): string {
  const safe = formulaStart.test(value) ? `'${value}` : value;
  return needsQuotes.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

function number(value: number): string {
  if (!Number.isFinite(value)) throw new TypeError(`A CSV cell cannot hold ${value}.`);
  return String(value);
}

export function csvCell(value: CsvValue): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") return number(value);
  if (typeof value === "string") return text(value);
  return text(value.map((v) => (typeof v === "number" ? number(v) : v)).join(";"));
}

/** A whole file: the BOM, the header row, then one row per record in the column order given. */
export function writeCsv(
  columns: readonly string[],
  rows: readonly Readonly<Record<string, CsvValue>>[],
): string {
  const lines = [columns.map(text).join(",")];
  for (const row of rows) lines.push(columns.map((c) => csvCell(row[c])).join(","));
  return `${CSV_BOM}${lines.join("\r\n")}\r\n`;
}

/**
 * The Audit package's CSV files by path, one per array of the bundle (docs/audit-package.md, CSV).
 * Every id that names a person, a Requirement, a Process version, or anything else outside the
 * file has a name column beside it, so a spreadsheet reads without a lookup.
 */
export function bundleCsvFiles(
  bundle: AuditBundle,
  sentences: ReadonlyMap<string, { sentence: string; state: string }>,
): Record<string, string> {
  const cases = bundle.cases;
  const actorName = (id: string | null | undefined): string | null =>
    id ? (bundle.actors.find((a) => a.id === id)?.display_name ?? null) : null;
  const versionName = (id: string): string | null => {
    const v = bundle.process_versions.find((x) => x.id === id);
    return v ? `${v.process.name} version ${v.version_number}` : null;
  };
  const requirementName = (c: AuditCase, id: string): string | null =>
    c.requirements_as_of.find((r) => r.id === id)?.name ??
    c.history.find((h) => h.requirement_id === id)?.requirement_name ??
    c.decisions.find((d) => d.requirement_id === id)?.requirement_name_snapshot ??
    null;
  const perCase = <T>(pick: (c: AuditCase) => readonly T[], map: (c: AuditCase, item: T) => Row) =>
    cases.flatMap((c) => pick(c).map((item) => map(c, item)));
  const files: Record<string, [readonly string[], Row[]]> = {
    cases: [
      [
        "case_id",
        "case_number",
        "display_name",
        "record_id",
        "record_display_name",
        "object_name",
        "process_id",
        "process_name",
        "process_version_id",
        "process_version_name",
        "started_at",
        "started_by_actor_id",
        "started_by_name",
        "ended_at",
        "final_state",
        "as_of",
      ],
      cases.map((c) => ({
        case_id: c.id,
        case_number: c.number,
        display_name: c.display_name,
        record_id: c.record.id,
        record_display_name: c.record.display_name,
        object_name: c.record.object.name,
        process_id: c.process.id,
        process_name: c.process.name,
        process_version_id: c.process_version_id,
        process_version_name: versionName(c.process_version_id),
        started_at: c.started_at,
        started_by_actor_id: c.started_by_actor_id,
        started_by_name: actorName(c.started_by_actor_id),
        ended_at: c.ended_at,
        final_state: c.final_state,
        as_of: bundle.as_of,
      })),
    ],
    requirements: [
      [
        "case_number",
        "requirement_id",
        "case_requirement_id",
        "name",
        "kind",
        "enforcement",
        "origin",
        "status",
        "satisfied_by_decision_ids",
        "satisfied_by",
        "waived_by_actor_id",
        "waived_by_name",
        "waiver_reason",
        "changed_by_actor_id",
        "changed_by_name",
        "change_kind",
        "change_reason",
        "due_at",
      ],
      perCase(
        (c) => c.requirements_as_of,
        (c, r) => ({
          case_number: c.number,
          requirement_id: r.id,
          case_requirement_id: r.case_requirement_id,
          name: r.name,
          kind: r.kind,
          enforcement: r.enforcement,
          origin: r.origin,
          status: r.status,
          satisfied_by_decision_ids: r.satisfiedBy.map((d) => d.id),
          satisfied_by: r.satisfiedBy.map(
            (d) => `${d.outcome} by ${actorName(d.deciderId) ?? "someone"}`,
          ),
          waived_by_actor_id: r.waivedBy?.actorId ?? null,
          waived_by_name: actorName(r.waivedBy?.actorId),
          waiver_reason: r.waivedBy?.reason ?? null,
          changed_by_actor_id: r.changedBy?.actorId ?? null,
          changed_by_name: actorName(r.changedBy?.actorId),
          change_kind: r.changedBy?.kind ?? null,
          change_reason: r.changedBy?.reason ?? null,
          due_at: r.dueAt ?? null,
        }),
      ),
    ],
    history: [
      [
        "case_number",
        "sequence",
        "id",
        "occurred_at",
        "command",
        "sentence",
        "state_after",
        "requirement_id",
        "requirement_name",
        "actor_id",
        "actor_name",
        "on_behalf_of_actor_id",
        "on_behalf_of_name",
        "authority",
        "channel",
        "reason",
        "process_version_id",
        "process_version_name",
        "decision_id",
        "attribute_value_id",
        "evidence_ids",
        "policy_version_ids",
        "open_requirements_after",
        "milestone_names_after",
        "xid",
      ],
      perCase(
        (c) => c.history,
        (c, h) => ({
          case_number: c.number,
          sequence: h.sequence,
          id: h.id,
          occurred_at: h.occurred_at,
          command: h.command,
          sentence: sentences.get(h.id)?.sentence ?? null,
          state_after: sentences.get(h.id)?.state ?? null,
          requirement_id: h.requirement_id,
          requirement_name: h.requirement_name,
          actor_id: h.actor_id,
          actor_name: actorName(h.actor_id),
          on_behalf_of_actor_id: h.on_behalf_of_actor_id,
          on_behalf_of_name: actorName(h.on_behalf_of_actor_id),
          authority: h.authority,
          channel: h.channel,
          reason: h.reason,
          process_version_id: h.process_version_id,
          process_version_name: versionName(h.process_version_id),
          decision_id: h.decision_id,
          attribute_value_id: h.attribute_value_id,
          evidence_ids: h.evidence_ids,
          policy_version_ids: h.policy_version_ids,
          open_requirements_after: h.open_requirements_after,
          milestone_names_after: h.milestone_names_after,
          xid: h.xid,
        }),
      ),
    ],
    decisions: [
      [
        "case_number",
        "sequence",
        "id",
        "occurred_at",
        "requirement_id",
        "requirement_name_snapshot",
        "outcome",
        "effect",
        "actor_id",
        "actor_name",
        "actor_display_name_snapshot",
        "authority",
        "on_behalf_of_actor_id",
        "on_behalf_of_name",
        "channel",
        "rationale",
        "evidence_ids",
        "policy_version_ids",
        "due_at_snapshot",
        "deadline_met",
        "superseded_by_sequence",
        "reconfirms_decision_id",
      ],
      perCase(
        (c) => c.decisions,
        (c, d) => ({
          case_number: c.number,
          sequence: d.sequence,
          id: d.id,
          occurred_at: d.occurred_at,
          requirement_id: d.requirement_id,
          requirement_name_snapshot: d.requirement_name_snapshot,
          outcome: d.outcome,
          effect: d.effect,
          actor_id: d.actor_id,
          actor_name: actorName(d.actor_id),
          actor_display_name_snapshot: d.actor_display_name_snapshot,
          authority: d.authority,
          on_behalf_of_actor_id: d.on_behalf_of_actor_id,
          on_behalf_of_name: actorName(d.on_behalf_of_actor_id),
          channel: d.channel,
          rationale: d.rationale,
          evidence_ids: d.evidence_ids,
          policy_version_ids: d.policy_version_ids,
          due_at_snapshot: d.due_at_snapshot,
          deadline_met: d.deadline_met,
          superseded_by_sequence: d.superseded_by_sequence,
          reconfirms_decision_id: d.reconfirms_decision_id,
        }),
      ),
    ],
    evidence: [
      [
        "case_number",
        "sequence",
        "id",
        "created_at",
        "requirement_id",
        "requirement_name",
        "role",
        "kind",
        "supersedes_evidence_id",
        "created_by_actor_id",
        "created_by_name",
        "channel",
        "document_id",
        "document_name",
        "document_type",
        "document_version_id",
        "version_number",
        "file_sha256",
        "file_size_bytes",
        "content_type",
        "original_name",
        "bytes_included",
        "form_response_id",
        "form_name",
      ],
      perCase(
        (c) => c.evidence,
        (c, x) => ({
          case_number: c.number,
          sequence: x.sequence,
          id: x.id,
          created_at: x.created_at,
          requirement_id: x.requirement_id,
          requirement_name: x.requirement_name,
          role: x.role,
          kind: x.kind,
          supersedes_evidence_id: x.supersedes_evidence_id,
          created_by_actor_id: x.created_by_actor_id,
          created_by_name: actorName(x.created_by_actor_id),
          channel: x.channel,
          document_id: x.document?.id ?? null,
          document_name: x.document?.name ?? null,
          document_type: x.document?.document_type_name ?? null,
          document_version_id: x.document_version_id,
          version_number: x.document?.version.version_number ?? null,
          file_sha256: x.document?.file.sha256 ?? null,
          file_size_bytes: x.document?.file.size_bytes ?? null,
          content_type: x.document?.file.content_type ?? null,
          original_name: x.document?.file.original_name ?? null,
          bytes_included: x.document ? false : null,
          form_response_id: x.form_response_id,
          form_name: c.form_responses.find((r) => r.id === x.form_response_id)?.form.name ?? null,
        }),
      ),
    ],
    attribute_history: [
      [
        "case_number",
        "id",
        "attribute_id",
        "attribute",
        "attribute_name",
        "held_by",
        "value",
        "ordinal",
        "active_from",
        "active_until",
        "created_by_actor_id",
        "created_by_name",
        "channel",
        "history_id",
        "history_sequence",
      ],
      perCase(
        (c) => c.attribute_history,
        (c, v) => ({
          case_number: c.number,
          id: v.id,
          attribute_id: v.attribute_id,
          attribute: v.attribute,
          attribute_name: v.attribute_name,
          held_by: v.case_id ? "case" : "record",
          value: v.value_text,
          ordinal: v.ordinal,
          active_from: v.active_from,
          active_until: v.active_until,
          created_by_actor_id: v.created_by_actor_id,
          created_by_name: actorName(v.created_by_actor_id),
          channel: v.channel,
          history_id: v.history_id,
          history_sequence: v.history_sequence,
        }),
      ),
    ],
    assignments: [
      [
        "case_number",
        "id",
        "requirement_id",
        "requirement_name",
        "assignee_actor_id",
        "assignee_name",
        "status",
        "due_at",
        "created_at",
        "completed_by_history_id",
      ],
      perCase(
        (c) => c.assignments,
        (c, a) => ({
          case_number: c.number,
          id: a.id,
          requirement_id: a.requirement_id,
          requirement_name: requirementName(c, a.requirement_id),
          assignee_actor_id: a.assignee_actor_id,
          assignee_name: actorName(a.assignee_actor_id),
          status: a.status,
          due_at: a.due_at,
          created_at: a.created_at,
          completed_by_history_id: a.completed_by_history_id,
        }),
      ),
    ],
    actors: [
      ["id", "display_name", "display_name_snapshots", "kind", "organization", "roles_as_of"],
      bundle.actors.map((a) => ({
        id: a.id,
        display_name: a.display_name,
        display_name_snapshots: a.display_name_snapshots,
        kind: a.kind,
        organization: a.organization.name,
        roles_as_of: a.roles_as_of,
      })),
    ],
    policy_versions: [
      [
        "id",
        "policy_id",
        "policy_name",
        "citation",
        "version_number",
        "effective_from",
        "effective_until",
        "source_url",
        "text",
      ],
      bundle.policy_versions.map((p) => ({
        id: p.id,
        policy_id: p.policy_id,
        policy_name: p.policy.name,
        citation: p.policy.citation,
        version_number: p.version_number,
        effective_from: p.effective_from,
        effective_until: p.effective_until,
        source_url: p.source_url,
        text: p.text,
      })),
    ],
    comments: [
      [
        "case_number",
        "id",
        "parent_comment_id",
        "author_actor_id",
        "author_name",
        "created_at",
        "deleted_at",
        "channel",
        "body",
      ],
      perCase(
        (c) => c.comments,
        (c, x) => ({
          case_number: c.number,
          id: x.id,
          parent_comment_id: x.parent_comment_id,
          author_actor_id: x.author_actor_id,
          author_name: actorName(x.author_actor_id),
          created_at: x.created_at,
          deleted_at: x.deleted_at,
          channel: x.channel,
          body: x.body,
        }),
      ),
    ],
    shares: [["case_number", "id", "scope", "created_at", "revoked_at"], []],
  };
  return Object.fromEntries(
    Object.entries(files)
      .sort(([a], [b]) => byCodeUnit(a, b))
      .map(([name, [columns, rows]]) => [`csv/${name}.csv`, writeCsv(columns, rows)]),
  );
}

type Row = Readonly<Record<string, CsvValue>>;
