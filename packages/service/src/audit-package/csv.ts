import { byCodeUnit } from "@ofrecord/engine";
import type { AuditBundle, AuditCase } from "@ofrecord/schemas";
import { bundleIndex } from "./lookup.ts";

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

/** One column of a CSV file: its header and how a row's cell is read. */
interface CsvColumn<T> {
  name: string;
  value: (row: T) => CsvValue;
}

/** A whole file from one column spec, so each column's name and value are written once. */
function csvFile<T>(columns: readonly CsvColumn<T>[], rows: readonly T[]): string {
  return writeCsv(
    columns.map((c) => c.name),
    rows.map((row) => Object.fromEntries(columns.map((c) => [c.name, c.value(row)]))),
  );
}

/** A row of a per-Case file: the Case and one of its items. */
type OnCase<T> = { c: AuditCase; item: T };
const col = <T>(name: string, value: (row: T) => CsvValue): CsvColumn<T> => ({ name, value });
const caseNumber = <T>(): CsvColumn<OnCase<T>> => col("case_number", ({ c }) => c.number);

/** Every body of an edited Comment, oldest first, its current one last; none of an unedited one. */
const everyVersion = (x: AuditCase["comments"][number]) =>
  x.versions && x.edited_at && x.body !== null
    ? [...x.versions, { body: x.body, created_at: x.edited_at }].map((v) => ({
        comment_id: x.id,
        ...v,
      }))
    : [];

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
  const index = bundleIndex(bundle);
  const actorName = (id: string | null | undefined): string | null => index.actorName(id) ?? null;
  const versionName = (id: string): string | null => index.versionName(id) ?? null;
  const onCases = <T>(pick: (c: AuditCase) => readonly T[]): OnCase<T>[] =>
    cases.flatMap((c) => pick(c).map((item) => ({ c, item })));
  type Requirement = OnCase<AuditCase["requirements_as_of"][number]>;
  type Entry = OnCase<AuditCase["history"][number]>;
  type Decision = OnCase<AuditCase["decisions"][number]>;
  type Evidence = OnCase<AuditCase["evidence"][number]>;
  type Value = OnCase<AuditCase["attribute_history"][number]>;
  type Assignment = OnCase<AuditCase["assignments"][number]>;
  type Comment = OnCase<AuditCase["comments"][number]>;
  type CommentVersion = OnCase<ReturnType<typeof everyVersion>[number]>;
  type Actor = AuditBundle["actors"][number];
  type Policy = AuditBundle["policy_versions"][number];
  const files: Record<string, string> = {
    cases: csvFile<AuditCase>(
      [
        col("case_id", (c) => c.id),
        col("case_number", (c) => c.number),
        col("display_name", (c) => c.display_name),
        col("record_id", (c) => c.record.id),
        col("record_display_name", (c) => c.record.display_name),
        col("object_name", (c) => c.record.object.name),
        col("process_id", (c) => c.process.id),
        col("process_name", (c) => c.process.name),
        col("process_version_id", (c) => c.process_version_id),
        col("process_version_name", (c) => versionName(c.process_version_id)),
        col("started_at", (c) => c.started_at),
        col("started_by_actor_id", (c) => c.started_by_actor_id),
        col("started_by_name", (c) => actorName(c.started_by_actor_id)),
        col("ended_at", (c) => c.ended_at),
        col("final_state", (c) => c.final_state),
        col("as_of", () => bundle.as_of),
      ],
      cases,
    ),
    requirements: csvFile<Requirement>(
      [
        caseNumber(),
        col("requirement_id", ({ item: r }) => r.id),
        col("case_requirement_id", ({ item: r }) => r.case_requirement_id),
        col("name", ({ item: r }) => r.name),
        col("kind", ({ item: r }) => r.kind),
        col("enforcement", ({ item: r }) => r.enforcement),
        col("origin", ({ item: r }) => r.origin),
        col("status", ({ item: r }) => r.status),
        col("satisfied_by_decision_ids", ({ item: r }) => r.satisfiedBy.map((d) => d.id)),
        col("satisfied_by", ({ item: r }) =>
          r.satisfiedBy.map((d) => `${d.outcome} by ${actorName(d.deciderId) ?? "someone"}`),
        ),
        col("waived_by_actor_id", ({ item: r }) => r.waivedBy?.actorId ?? null),
        col("waived_by_name", ({ item: r }) => actorName(r.waivedBy?.actorId)),
        col("waiver_reason", ({ item: r }) => r.waivedBy?.reason ?? null),
        col("changed_by_actor_id", ({ item: r }) => r.changedBy?.actorId ?? null),
        col("changed_by_name", ({ item: r }) => actorName(r.changedBy?.actorId)),
        col("change_kind", ({ item: r }) => r.changedBy?.kind ?? null),
        col("change_reason", ({ item: r }) => r.changedBy?.reason ?? null),
        col("due_at", ({ item: r }) => r.dueAt ?? null),
      ],
      onCases((c) => c.requirements_as_of),
    ),
    history: csvFile<Entry>(
      [
        caseNumber(),
        col("sequence", ({ item: h }) => h.sequence),
        col("id", ({ item: h }) => h.id),
        col("occurred_at", ({ item: h }) => h.occurred_at),
        col("command", ({ item: h }) => h.command),
        col("sentence", ({ item: h }) => sentences.get(h.id)?.sentence ?? null),
        col("state_after", ({ item: h }) => sentences.get(h.id)?.state ?? null),
        col("requirement_id", ({ item: h }) => h.requirement_id),
        col("requirement_name", ({ item: h }) => h.requirement_name),
        col("actor_id", ({ item: h }) => h.actor_id),
        col("actor_name", ({ item: h }) => actorName(h.actor_id)),
        col("on_behalf_of_actor_id", ({ item: h }) => h.on_behalf_of_actor_id),
        col("on_behalf_of_name", ({ item: h }) => actorName(h.on_behalf_of_actor_id)),
        col("authority", ({ item: h }) => h.authority),
        col("channel", ({ item: h }) => h.channel),
        col("reason", ({ item: h }) => h.reason),
        col("process_version_id", ({ item: h }) => h.process_version_id),
        col("process_version_name", ({ item: h }) => versionName(h.process_version_id)),
        col("decision_id", ({ item: h }) => h.decision_id),
        col("attribute_value_id", ({ item: h }) => h.attribute_value_id),
        col("evidence_ids", ({ item: h }) => h.evidence_ids),
        col("policy_version_ids", ({ item: h }) => h.policy_version_ids),
        col("open_requirements_after", ({ item: h }) => h.open_requirements_after),
        col("milestone_names_after", ({ item: h }) => h.milestone_names_after),
        col("xid", ({ item: h }) => h.xid),
      ],
      onCases((c) => c.history),
    ),
    decisions: csvFile<Decision>(
      [
        caseNumber(),
        col("sequence", ({ item: d }) => d.sequence),
        col("id", ({ item: d }) => d.id),
        col("occurred_at", ({ item: d }) => d.occurred_at),
        col("requirement_id", ({ item: d }) => d.requirement_id),
        col("requirement_name_snapshot", ({ item: d }) => d.requirement_name_snapshot),
        col("outcome", ({ item: d }) => d.outcome),
        col("effect", ({ item: d }) => d.effect),
        col("actor_id", ({ item: d }) => d.actor_id),
        col("actor_name", ({ item: d }) => actorName(d.actor_id)),
        col("actor_display_name_snapshot", ({ item: d }) => d.actor_display_name_snapshot),
        col("authority", ({ item: d }) => d.authority),
        col("on_behalf_of_actor_id", ({ item: d }) => d.on_behalf_of_actor_id),
        col("on_behalf_of_name", ({ item: d }) => actorName(d.on_behalf_of_actor_id)),
        col("channel", ({ item: d }) => d.channel),
        col("rationale", ({ item: d }) => d.rationale),
        col("evidence_ids", ({ item: d }) => d.evidence_ids),
        col("policy_version_ids", ({ item: d }) => d.policy_version_ids),
        col("due_at_snapshot", ({ item: d }) => d.due_at_snapshot),
        col("deadline_met", ({ item: d }) => d.deadline_met),
        col("superseded_by_sequence", ({ item: d }) => d.superseded_by_sequence),
        col("reconfirms_decision_id", ({ item: d }) => d.reconfirms_decision_id),
      ],
      onCases((c) => c.decisions),
    ),
    evidence: csvFile<Evidence>(
      [
        caseNumber(),
        col("sequence", ({ item: x }) => x.sequence),
        col("id", ({ item: x }) => x.id),
        col("created_at", ({ item: x }) => x.created_at),
        col("requirement_id", ({ item: x }) => x.requirement_id),
        col("requirement_name", ({ item: x }) => x.requirement_name),
        col("role", ({ item: x }) => x.role),
        col("kind", ({ item: x }) => x.kind),
        col("supersedes_evidence_id", ({ item: x }) => x.supersedes_evidence_id),
        col("created_by_actor_id", ({ item: x }) => x.created_by_actor_id),
        col("created_by_name", ({ item: x }) => actorName(x.created_by_actor_id)),
        col("channel", ({ item: x }) => x.channel),
        col("document_id", ({ item: x }) => x.document?.id ?? null),
        col("document_name", ({ item: x }) => x.document?.name ?? null),
        col("document_type", ({ item: x }) => x.document?.document_type_name ?? null),
        col("document_version_id", ({ item: x }) => x.document_version_id),
        col("version_number", ({ item: x }) => x.document?.version.version_number ?? null),
        col("file_sha256", ({ item: x }) => x.document?.file.sha256 ?? null),
        col("file_size_bytes", ({ item: x }) => x.document?.file.size_bytes ?? null),
        col("content_type", ({ item: x }) => x.document?.file.content_type ?? null),
        col("original_name", ({ item: x }) => x.document?.file.original_name ?? null),
        col("bytes_included", ({ item: x }) => (x.document ? false : null)),
        col("form_response_id", ({ item: x }) => x.form_response_id),
        col(
          "form_name",
          ({ c, item: x }) =>
            c.form_responses.find((r) => r.id === x.form_response_id)?.form.name ?? null,
        ),
      ],
      onCases((c) => c.evidence),
    ),
    attribute_history: csvFile<Value>(
      [
        caseNumber(),
        col("id", ({ item: v }) => v.id),
        col("attribute_id", ({ item: v }) => v.attribute_id),
        col("attribute", ({ item: v }) => v.attribute),
        col("attribute_name", ({ item: v }) => v.attribute_name),
        col("held_by", ({ item: v }) => (v.case_id ? "case" : "record")),
        // A number goes out as its numeral, which every spreadsheet reads as one; the grouped
        // `value_text` is for people, and a decimal-comma locale would read "12,500" as 12.5.
        col("value", ({ item: v }) => (typeof v.value === "number" ? v.value : v.value_text)),
        col("ordinal", ({ item: v }) => v.ordinal),
        col("active_from", ({ item: v }) => v.active_from),
        col("active_until", ({ item: v }) => v.active_until),
        col("created_by_actor_id", ({ item: v }) => v.created_by_actor_id),
        col("created_by_name", ({ item: v }) => actorName(v.created_by_actor_id)),
        col("channel", ({ item: v }) => v.channel),
        col("history_id", ({ item: v }) => v.history_id),
        col("history_sequence", ({ item: v }) => v.history_sequence),
      ],
      onCases((c) => c.attribute_history),
    ),
    assignments: csvFile<Assignment>(
      [
        caseNumber(),
        col("id", ({ item: a }) => a.id),
        col("requirement_id", ({ item: a }) => a.requirement_id),
        col(
          "requirement_name",
          ({ c, item: a }) => index.requirementName(c, a.requirement_id) ?? null,
        ),
        col("assignee_actor_id", ({ item: a }) => a.assignee_actor_id),
        col("assignee_name", ({ item: a }) => actorName(a.assignee_actor_id)),
        col("status", ({ item: a }) => a.status),
        col("due_at", ({ item: a }) => a.due_at),
        col("created_at", ({ item: a }) => a.created_at),
        col("completed_by_history_id", ({ item: a }) => a.completed_by_history_id),
      ],
      onCases((c) => c.assignments),
    ),
    actors: csvFile<Actor>(
      [
        col("id", (a) => a.id),
        col("display_name", (a) => a.display_name),
        col("display_name_snapshots", (a) => a.display_name_snapshots),
        col("kind", (a) => a.kind),
        col("organization", (a) => a.organization.name),
        col("roles_as_of", (a) => a.roles_as_of),
      ],
      bundle.actors,
    ),
    policy_versions: csvFile<Policy>(
      [
        col("id", (p) => p.id),
        col("policy_id", (p) => p.policy_id),
        col("policy_name", (p) => p.policy.name),
        col("citation", (p) => p.policy.citation),
        col("version_number", (p) => p.version_number),
        col("effective_from", (p) => p.effective_from),
        col("effective_until", (p) => p.effective_until),
        col("source_url", (p) => p.source_url),
        col("text", (p) => p.text),
      ],
      bundle.policy_versions,
    ),
    comments: csvFile<Comment>(
      [
        caseNumber(),
        col("id", ({ item: x }) => x.id),
        col("parent_comment_id", ({ item: x }) => x.parent_comment_id),
        col("author_actor_id", ({ item: x }) => x.author_actor_id),
        col("author_name", ({ item: x }) => actorName(x.author_actor_id)),
        col("created_at", ({ item: x }) => x.created_at),
        col("deleted_at", ({ item: x }) => x.deleted_at),
        col("deleted_by_actor_id", ({ item: x }) => x.deleted_by_actor_id),
        col("deleted_by_name", ({ item: x }) => actorName(x.deleted_by_actor_id)),
        col("channel", ({ item: x }) => x.channel),
        col("body", ({ item: x }) => x.body),
      ],
      onCases((c) => c.comments),
    ),
    // Written only when a comment was edited, so a package with no edits keeps its bytes.
    ...(cases.some((c) => c.comments.some((x) => x.versions))
      ? {
          comment_versions: csvFile<CommentVersion>(
            [
              caseNumber(),
              col("comment_id", ({ item: v }) => v.comment_id),
              col("created_at", ({ item: v }) => v.created_at),
              col("body", ({ item: v }) => v.body),
            ],
            onCases((c) => c.comments.flatMap(everyVersion)),
          ),
        }
      : {}),
    shares: csvFile<never>(
      ["case_number", "id", "scope", "created_at", "revoked_at"].map((name) =>
        col(name, () => null),
      ),
      [],
    ),
  };
  return Object.fromEntries(
    Object.entries(files)
      .sort(([a], [b]) => byCodeUnit(a, b))
      .map(([name, file]) => [`csv/${name}.csv`, file]),
  );
}
