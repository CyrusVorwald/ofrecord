import { type AuditBundle, type AuditCase, checkOverrideReasonLabels } from "@ofrecord/schemas";
import { identificationDetail } from "@ofrecord/schemas/identification";
import { citationsIn, citationText, withoutCiteLinks } from "@ofrecord/schemas/page-text";
import type { BundleIndex } from "./lookup.ts";

/**
 * CSV for the Audit package (docs/audit-package.md, CSV): RFC 4180 with CRLF line ends, a UTF-8 byte
 * order mark so spreadsheet programs read the encoding, and a header row. Text a spreadsheet would
 * run as a formula is prefixed with an apostrophe (OWASP, CSV injection); numbers are written as they
 * are. Arrays are joined with semicolons, null is an empty cell, booleans are `true` and `false`.
 */
export type CsvValue = string | number | boolean | null | undefined | readonly string[];

export const CSV_BOM = String.fromCharCode(0xfeff);

/**
 * Text a spreadsheet would run: a first character that starts a formula, with its full-width forms,
 * or the same after apostrophes, so that a value already led by one keeps it and stripping one
 * apostrophe (`unguarded`, the import's) gives back exactly the value written (review S3).
 */
const formulaStart = /^'*[=+\-@\t\r＝＋－＠]/;

/** A guarded cell as read back: less the one apostrophe `csvCell` put before it. */
export const unguarded = (cell: string) =>
  cell.startsWith("'") && formulaStart.test(cell.slice(1)) ? cell.slice(1) : cell;
const needsQuotes = /[",\r\n]/;

function text(value: string): string {
  const safe = formulaStart.test(value) ? `'${value}` : value;
  return needsQuotes.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

export function csvCell(value: CsvValue): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError(`A CSV cell cannot hold ${value}.`);
    return String(value);
  }
  if (typeof value === "string") return text(value);
  return text(value.join(";"));
}

/** One column of a CSV file: its header and how a row's cell is read. */
export interface CsvColumn<T> {
  name: string;
  value: (row: T) => CsvValue;
}

/** A file's start: the BOM and the header row, CRLF-terminated. */
export const csvHead = <T>(columns: readonly CsvColumn<T>[]) =>
  `${CSV_BOM}${columns.map((c) => text(c.name)).join(",")}\r\n`;

/** Rows of a file after its head, each CRLF-terminated, in column order. */
export const csvLines = <T>(columns: readonly CsvColumn<T>[], rows: readonly T[]) =>
  rows.map((row) => `${columns.map((c) => csvCell(c.value(row))).join(",")}\r\n`).join("");

/** A whole file: the BOM, the header row, then one CRLF-terminated row per record, in column order. */
export function csvFile<T>(columns: readonly CsvColumn<T>[], rows: readonly T[]): string {
  return csvHead(columns) + csvLines(columns, rows);
}

/** A row of a per-Case file: the Case and one of its items. */
type OnCase<T> = { c: AuditCase; item: T };
const col = <T>(name: string, value: (row: T) => CsvValue): CsvColumn<T> => ({ name, value });
const caseNumber = <T>(): CsvColumn<OnCase<T>> => col("case_number", ({ c }) => c.number);

type Words<S extends string> = S extends `${infer A} ${infer B}` ? A | Words<B> : S;
type Names<T, S extends string> = S & (Words<S> extends keyof T ? S : never);
/** A column per field of the row, each named as its field, in the order `names` lists them. */
const fields =
  <T>() =>
  <S extends string>(names: Names<T, S>) =>
    names.split(" ").map((name) => col<T>(name, (row) => row[name as keyof T] as CsvValue));
/** The same for the item of a per-Case row. */
const own =
  <T>() =>
  <S extends string>(names: Names<T, S>) =>
    names
      .split(" ")
      .map((name) => col<OnCase<T>>(name, ({ item }) => item[name as keyof T] as CsvValue));

/** Every body of an edited Comment, oldest first, its current one last; none of an unedited one. */
const everyVersion = (x: AuditCase["comments"][number]) =>
  x.versions && x.edited_at && x.body !== null
    ? [...x.versions, { body: x.body, created_at: x.edited_at }].map((v) => ({
        comment_id: x.id,
        ...v,
      }))
    : [];

/** Each resolve and reopen of a thread, in order, on its first comment; none of a reply. */
const everyResolution = (x: AuditCase["comments"][number]) =>
  (x.resolutions ?? []).map((r) => ({ comment_id: x.id, ...r }));

type Run = NonNullable<AuditCase["check_runs"]>[number];

/** A run as `check_runs.csv` and the reasons column name it. */
const runOf = (c: AuditCase, id: string) => c.check_runs?.find((r) => r.id === id);

/**
 * The columns the assisted submission slice adds to `history.csv` and `decisions.csv`
 * (docs/audit-package.md, CSV): the runs and the reasons past them when some Case has runs, and a
 * Return's asks when some Decision carries any, so a package without either keeps its bytes; and
 * likewise the Requirements of the Conditions a Decision created (2).
 */
function checkColumns(cases: readonly AuditCase[], index: BundleIndex) {
  const withRuns = cases.some((c) => c.check_runs);
  const withAsks = cases.some((c) => c.decisions.some((d) => d.asks));
  const withConditions = cases.some((c) => c.decisions.some((d) => d.condition_requirement_ids));
  type Entry = OnCase<AuditCase["history"][number]>;
  type Decision = OnCase<AuditCase["decisions"][number]>;
  const runIds = <T extends { check_run_ids?: string[] | undefined }>() =>
    col<OnCase<T>>("check_run_ids", ({ item }) => item.check_run_ids ?? []);
  return {
    history: withRuns
      ? [
          runIds<AuditCase["history"][number]>(),
          col<Entry>("check_override_reasons", ({ c, item: h }) =>
            (h.check_overrides ?? []).map(
              (o) =>
                `${runOf(c, o.check_run_id)?.check_name ?? o.check_id}: ${checkOverrideReasonLabels[o.reason_kind]}.${o.reason ? ` ${o.reason}` : ""}`,
            ),
          ),
        ]
      : [],
    decisions: [
      ...(withRuns ? [runIds<AuditCase["decisions"][number]>()] : []),
      ...(withAsks
        ? [
            col<Decision>("asks", ({ item: d }) => (d.asks ?? []).map((a) => a.text)),
            col<Decision>("ask_origins", ({ item: d }) => (d.asks ?? []).map((a) => a.origin)),
          ]
        : []),
      // The Requirements of the Conditions each Decision created (2), when some Decision did.
      ...(withConditions
        ? [
            col<Decision>(
              "condition_requirement_ids",
              ({ item: d }) => d.condition_requirement_ids ?? [],
            ),
            col<Decision>("condition_requirement_names", ({ c, item: d }) =>
              (d.condition_requirement_ids ?? []).map((id) => index.requirementName(c, id) ?? id),
            ),
          ]
        : []),
    ],
  };
}

/** `check_runs.csv`, one row per run in the package's order, when some Case has runs (A). */
function checkRunsFile(cases: readonly AuditCase[], index: BundleIndex): Record<string, string> {
  if (!cases.some((c) => c.check_runs)) return {};
  type Row = OnCase<Run>;
  const askOf = ({ c, item: r }: Row) =>
    c.decisions.find((d) => d.id === r.decision_id)?.asks?.find((a) => a.id === r.ask_id);
  return {
    check_runs: csvFile<Row>(
      [
        caseNumber(),
        ...own<Run>()("id created_at check_id check_name check_version process_version_id"),
        col("process_version_name", ({ item: r }) => index.versionName(r.process_version_id)),
        ...own<Run>()(
          "attached_to moment requirement_id requirement_name case_requirement_id decision_id ask_id",
        ),
        col("ask_text", (row) => askOf(row)?.text ?? null),
        col("question", ({ item: r }) => r.check_snapshot.question),
        col("input_labels", ({ item: r }) => r.inputs.map((i) => i.label)),
        col("input_sha256", ({ item: r }) => r.inputs.map((i) => i.sha256 ?? "")),
        ...own<Run>()("input_hash result unavailable_reason confidence"),
        col("compared_found", ({ item: r }) => r.compared?.parsed ?? null),
        col("compared_with", ({ item: r }) => r.compared?.expected ?? null),
        col("compared_outcome", ({ item: r }) => r.compared?.outcome ?? null),
        ...own<Run>()("steering_suspected"),
        col("cut", ({ item: r }) => r.inputs.some((i) => i.cut)),
        ...own<Run>()(
          "setting_authored setting_in_force threshold sampled adapter model_name model_version input_units output_units latency_ms channel asked_by_actor_id",
        ),
        col("asked_by_name", ({ item: r }) => index.actorName(r.asked_by_actor_id)),
        ...own<Run>()("sequence"),
        col("override_by_actor_id", ({ item: r }) => r.override?.actor_id ?? null),
        col("override_by_name", ({ item: r }) => r.override?.actor_name ?? null),
        col("override_reason_kind", ({ item: r }) => r.override?.reason_kind ?? null),
        col("override_reason", ({ item: r }) => r.override?.reason ?? null),
      ],
      cases.flatMap((c) => (c.check_runs ?? []).map((item) => ({ c, item }))),
    ),
  };
}

/**
 * `opens.csv`: each first open by `as_of` (docs/audit-package.md, Certificate), an Assignment's
 * with its Requirement, a Version's with its Document, version number, and SHA-256.
 */
function opensFile(cases: readonly AuditCase[], index: BundleIndex): string {
  type Row = OnCase<AuditCase["opens"][number]>;
  const assignmentOf = ({ c, item: o }: Row) => c.assignments.find((a) => a.id === o.assignment_id);
  const documentOf = ({ c, item: o }: Row) =>
    c.evidence.find((x) => x.document?.version.id === o.document_version_id)?.document ?? null;
  const requirementOf = (r: Row) => assignmentOf(r)?.requirement_id ?? null;
  return csvFile<Row>(
    [
      caseNumber(),
      col("id", ({ item: o }) => o.id),
      col("opened_at", ({ item: o }) => o.opened_at),
      col("actor_id", ({ item: o }) => o.actor_id),
      col("actor_name", ({ item: o }) => index.actorName(o.actor_id)),
      col("channel", ({ item: o }) => o.channel),
      col("assignment_id", ({ item: o }) => o.assignment_id),
      col("requirement_id", requirementOf),
      col("requirement_name", (r) => {
        const id = requirementOf(r);
        return id ? index.requirementName(r.c, id) : null;
      }),
      col("document_id", (r) => documentOf(r)?.id ?? null),
      col("document_name", (r) => documentOf(r)?.name ?? null),
      col("document_version_id", ({ item: o }) => o.document_version_id),
      col("version_number", (r) => documentOf(r)?.version.version_number ?? null),
      col("file_sha256", (r) => documentOf(r)?.file.sha256 ?? null),
    ],
    cases.flatMap((c) => c.opens.map((item) => ({ c, item }))),
  );
}

/**
 * The Audit package's CSV files by path, one per array of the bundle (docs/audit-package.md, CSV).
 * Every id that names a person, a Requirement, a Process version, or anything else outside the
 * file has a name column beside it, so a spreadsheet reads without a lookup.
 */
export function bundleCsvFiles(
  bundle: AuditBundle,
  sentences: ReadonlyMap<string, { sentence: string; state: string }>,
  index: BundleIndex,
): Record<string, string> {
  const cases = bundle.cases;
  const checks = checkColumns(cases, index);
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
  type CommentResolution = OnCase<ReturnType<typeof everyResolution>[number]>;
  type Actor = AuditBundle["actors"][number];
  type Policy = AuditBundle["policy_versions"][number];
  const files: Record<string, string> = {
    cases: csvFile<AuditCase>(
      [
        col("case_id", (c) => c.id),
        col("case_number", (c) => c.number),
        ...fields<AuditCase>()("display_name"),
        col("record_id", (c) => c.record.id),
        col("record_display_name", (c) => c.record.display_name),
        col("object_name", (c) => c.record.object.name),
        col("process_id", (c) => c.process.id),
        col("process_name", (c) => c.process.name),
        ...fields<AuditCase>()("process_version_id"),
        col("process_version_name", (c) => index.versionName(c.process_version_id)),
        ...fields<AuditCase>()("started_at started_by_actor_id"),
        col("started_by_name", (c) => index.actorName(c.started_by_actor_id)),
        ...fields<AuditCase>()("ended_at final_state"),
        col("as_of", () => bundle.as_of),
      ],
      cases,
    ),
    requirements: csvFile<Requirement>(
      [
        caseNumber(),
        col("requirement_id", ({ item: r }) => r.id),
        ...own<Requirement["item"]>()("case_requirement_id name kind enforcement origin status"),
        col("satisfied_by_decision_ids", ({ item: r }) => r.satisfiedBy.map((d) => d.id)),
        col("satisfied_by", ({ item: r }) =>
          r.satisfiedBy.map((d) => `${d.outcome} by ${index.actorName(d.deciderId) ?? "someone"}`),
        ),
        col("waived_by_actor_id", ({ item: r }) => r.waivedBy?.actorId ?? null),
        col("waived_by_name", ({ item: r }) => index.actorName(r.waivedBy?.actorId)),
        col("waiver_reason", ({ item: r }) => r.waivedBy?.reason ?? null),
        col("changed_by_actor_id", ({ item: r }) => r.changedBy?.actorId ?? null),
        col("changed_by_name", ({ item: r }) => index.actorName(r.changedBy?.actorId)),
        col("change_kind", ({ item: r }) => r.changedBy?.kind ?? null),
        col("change_reason", ({ item: r }) => r.changedBy?.reason ?? null),
        col("due_at", ({ item: r }) => r.dueAt ?? null),
      ],
      onCases((c) => c.requirements_as_of),
    ),
    history: csvFile<Entry>(
      [
        caseNumber(),
        ...own<Entry["item"]>()("sequence id occurred_at command"),
        col("sentence", ({ item: h }) => sentences.get(h.id)?.sentence ?? null),
        col("state_after", ({ item: h }) => sentences.get(h.id)?.state ?? null),
        ...own<Entry["item"]>()("requirement_id requirement_name actor_id"),
        col("actor_name", ({ item: h }) => index.actorName(h.actor_id)),
        ...own<Entry["item"]>()("on_behalf_of_actor_id"),
        col("on_behalf_of_name", ({ item: h }) => index.actorName(h.on_behalf_of_actor_id)),
        ...own<Entry["item"]>()("authority channel reason process_version_id"),
        col("process_version_name", ({ item: h }) => index.versionName(h.process_version_id)),
        ...own<Entry["item"]>()(
          "decision_id attribute_value_id evidence_ids policy_version_ids open_requirements_after milestone_names_after xid",
        ),
        ...checks.history,
      ],
      onCases((c) => c.history),
    ),
    decisions: csvFile<Decision>(
      [
        caseNumber(),
        ...own<Decision["item"]>()(
          "sequence id occurred_at requirement_id requirement_name_snapshot outcome effect actor_id",
        ),
        col("actor_name", ({ item: d }) => index.actorName(d.actor_id)),
        ...own<Decision["item"]>()("actor_display_name_snapshot authority on_behalf_of_actor_id"),
        col("on_behalf_of_name", ({ item: d }) => index.actorName(d.on_behalf_of_actor_id)),
        ...own<Decision["item"]>()(
          "channel rationale evidence_ids policy_version_ids due_at_snapshot deadline_met superseded_by_sequence reconfirms_decision_id identification_method identity_provider sign_in_factors signed_in_at",
        ),
        col("identified_by", ({ item: d }) => identificationDetail(d)),
        ...checks.decisions,
        // A reason as read, and what it cites by kind, id, version, and span (ADR 0016).
        col("rationale_text", ({ item: d }) =>
          d.rationale ? withoutCiteLinks(d.rationale) : null,
        ),
        col("citations", ({ item: d }) =>
          d.rationale ? citationsIn(d.rationale).map(citationText).join("; ") || null : null,
        ),
      ],
      onCases((c) => c.decisions),
    ),
    evidence: csvFile<Evidence>(
      [
        caseNumber(),
        ...own<Evidence["item"]>()(
          "sequence id created_at requirement_id requirement_name role kind supersedes_evidence_id created_by_actor_id",
        ),
        col("created_by_name", ({ item: x }) => index.actorName(x.created_by_actor_id)),
        ...own<Evidence["item"]>()("channel"),
        col("document_id", ({ item: x }) => x.document?.id ?? null),
        col("document_name", ({ item: x }) => x.document?.name ?? null),
        col("document_type", ({ item: x }) => x.document?.document_type_name ?? null),
        ...own<Evidence["item"]>()("document_version_id"),
        col("version_number", ({ item: x }) => x.document?.version.version_number ?? null),
        col("file_sha256", ({ item: x }) => x.document?.file.sha256 ?? null),
        col("file_size_bytes", ({ item: x }) => x.document?.file.size_bytes ?? null),
        col("content_type", ({ item: x }) => x.document?.file.content_type ?? null),
        col("original_name", ({ item: x }) => x.document?.file.original_name ?? null),
        col("bytes_included", ({ item: x }) => x.document?.bytes_included ?? null),
        col("bytes_path", ({ item: x }) => x.document?.bytes_path ?? null),
        ...own<Evidence["item"]>()("form_response_id"),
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
        ...own<Value["item"]>()("id attribute_id attribute attribute_name"),
        col("held_by", ({ item: v }) => (v.case_id ? "case" : "record")),
        // A number goes out as its numeral, which every spreadsheet reads as one; the grouped
        // `value_text` is for people, and a decimal-comma locale would read "12,500" as 12.5.
        col("value", ({ item: v }) => (typeof v.value === "number" ? v.value : v.value_text)),
        ...own<Value["item"]>()("ordinal active_from active_until created_by_actor_id"),
        col("created_by_name", ({ item: v }) => index.actorName(v.created_by_actor_id)),
        ...own<Value["item"]>()("channel history_id history_sequence"),
      ],
      onCases((c) => c.attribute_history),
    ),
    assignments: csvFile<Assignment>(
      [
        caseNumber(),
        ...own<Assignment["item"]>()("id requirement_id"),
        col("requirement_name", ({ c, item: a }) => index.requirementName(c, a.requirement_id)),
        ...own<Assignment["item"]>()("assignee_actor_id"),
        col("assignee_name", ({ item: a }) => index.actorName(a.assignee_actor_id)),
        ...own<Assignment["item"]>()("status due_at created_at completed_by_history_id"),
      ],
      onCases((c) => c.assignments),
    ),
    actors: csvFile<Actor>(
      [
        ...fields<Actor>()("id display_name display_name_snapshots kind"),
        col("organization", (a) => a.organization.name),
        ...fields<Actor>()("roles_as_of email"),
        // An External Participant's Party (2), when some Actor is one, so a package keeps its bytes.
        ...(bundle.actors.some((a) => a.party)
          ? [col<Actor>("party", (a) => a.party?.name ?? null)]
          : []),
      ],
      bundle.actors,
    ),
    policy_versions: csvFile<Policy>(
      [
        ...fields<Policy>()("id policy_id"),
        col("policy_name", (p) => p.policy.name),
        col("citation", (p) => p.policy.citation),
        ...fields<Policy>()("version_number effective_from effective_until source_url text"),
      ],
      bundle.policy_versions,
    ),
    comments: csvFile<Comment>(
      [
        caseNumber(),
        ...own<Comment["item"]>()("id parent_comment_id author_actor_id"),
        col("author_name", ({ item: x }) => index.actorName(x.author_actor_id)),
        ...own<Comment["item"]>()("created_at deleted_at deleted_by_actor_id"),
        col("deleted_by_name", ({ item: x }) => index.actorName(x.deleted_by_actor_id)),
        ...own<Comment["item"]>()("channel body"),
      ],
      onCases((c) => c.comments),
    ),
    // Written only when a comment was edited, so a package with no edits keeps its bytes.
    ...(cases.some((c) => c.comments.some((x) => x.versions))
      ? {
          comment_versions: csvFile<CommentVersion>(
            [caseNumber(), ...own<CommentVersion["item"]>()("comment_id created_at body")],
            onCases((c) => c.comments.flatMap(everyVersion)),
          ),
        }
      : {}),
    // Written only when a thread was resolved, so a package with none keeps its bytes (CMP-6).
    ...(cases.some((c) => c.comments.some((x) => x.resolutions))
      ? {
          comment_resolutions: csvFile<CommentResolution>(
            [
              caseNumber(),
              ...own<CommentResolution["item"]>()("comment_id resolved at by_actor_id"),
              col("by_name", ({ item: x }) => index.actorName(x.by_actor_id)),
            ],
            onCases((c) => c.comments.flatMap(everyResolution)),
          ),
        }
      : {}),
    opens: opensFile(cases, index),
    notices: csvFile<OnCase<AuditCase["notices"][number]>>(
      [
        caseNumber(),
        col("assignment_id", ({ item: n }) => n.assignment_id),
        col(
          "requirement_id",
          ({ c, item: n }) =>
            c.assignments.find((a) => a.id === n.assignment_id)?.requirement_id ?? null,
        ),
        col("requirement_name", ({ c, item: n }) => {
          const id = c.assignments.find((a) => a.id === n.assignment_id)?.requirement_id;
          return id ? index.requirementName(c, id) : null;
        }),
        col("channel", ({ item: n }) => n.channel),
        col("sent_at", ({ item: n }) => n.sent_at),
      ],
      onCases((c) => c.notices),
    ),
    ...checkRunsFile(cases, index),
    shares: csvFile(
      ["case_number", "id", "scope", "created_at", "revoked_at"].map((name) =>
        col(name, () => null),
      ),
      [],
    ),
  };
  // The manifest puts the files in path order.
  return Object.fromEntries(Object.entries(files).map(([name, file]) => [`csv/${name}.csv`, file]));
}
