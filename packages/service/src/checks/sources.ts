import { canonical } from "@ofrecord/engine";
import type { StatePart } from "@ofrecord/ports";
import type {
  Check,
  CheckInput,
  CheckRunView,
  FormField,
  FormSchema,
  ProcessDefinition,
  StoredReturnAsk,
} from "@ofrecord/schemas";
import { type SQL, sql } from "drizzle-orm";
import { notFound } from "../errors.ts";
import { loadFormVersion } from "../forms/index.ts";
import { sha256Hex } from "../hash.ts";
import {
  attributesOfObject,
  attributesOfProcess,
  effectiveValues,
  valueTexter,
} from "../records/values.ts";
import { one, rows, type Tx } from "../session/index.ts";
import { expectedValue } from "./compare.ts";

/**
 * Where a Check run's inputs come from (docs/assisted-submission.md, The run record): a Case's
 * fields, facts, files, and Return reason, each by reference and SHA-256 with the text it sends,
 * and what a planned run holds, which the Checks and a Return's asks share.
 */
export type RunInput = CheckRunView["inputs"][number];
/** Where a state part's text comes from. */
type Source = StatePart["source"];

/** What one read found: its texts, one per item, from the rows `ref` names; null when it has none. */
export interface Found {
  source: Source;
  label: string;
  ref: RunInput["ref"];
  texts: string[] | null;
  /** A file whose Version has no text Rendition. */
  noText?: true;
  /** A field's or fact's value, which a `value` answer is compared with. */
  value?: { type: string; value: unknown; text: string };
}

/** A Check ready to run: where it runs, what it read, and the hash a stored run is matched by. */
export interface Planned {
  check: Check;
  attachedTo: "form" | "document_type" | "requirement" | "return_ask";
  moment: "filling" | "upload" | "submit" | "return" | "decide";
  projectId: string;
  processId: string;
  processVersionId: string;
  caseId: string | null;
  caseRequirementId: string | null;
  /** The Requirement's id in the definition, with `caseRequirementId`. */
  requirementId: string | null;
  /** The reads in order, then the field or fact a `value` answer is compared with. */
  inputs: RunInput[];
  /** Each text to send, by the index of its input, before any cut. */
  parts: { input: number; source: Source; label: string; text: string }[];
  /** Why it cannot run, known before any call. */
  unavailable: "input_missing" | "no_text" | null;
  /**
   * What a `value` answer is compared with, as compared and as a person reads it, and the
   * currency of an amount, which the value found is printed in.
   */
  expected: { value: string; text: string; label: string; currency: string | null } | null;
  inputHash: string;
  /** For a Return's ask, the Return and the ask; a suggestion names neither. */
  ask?: { decisionId: string | null; askId: string | null };
  /** The result the test in code reached, so no model is asked. */
  decided?: "concern";
  /** The setting a Return's ask about this Check asks it to hold at. */
  askedBy?: "advise" | "require";
}

/** A planned run less its Check and what it reads: where it runs, at what moment, for whom. */
export type PlannedScope = Omit<
  Planned,
  "check" | "inputs" | "parts" | "unavailable" | "expected" | "inputHash"
>;

export const RETURN_REASON = "Reason for return";

export const missing = (source: Source, label: string): Found => ({
  source,
  label,
  ref: {},
  texts: null,
});

/** A file's SHA-256 is over its items' hashes, so one item hashes the same on upload and at submit. */
const hashOf = (f: Found): string | null => {
  if (f.texts === null) return null;
  if (f.source !== "document_text") return sha256Hex(f.texts.join(""));
  return sha256Hex(canonical(f.texts.map((t) => sha256Hex(t))));
};

/** An input as a run records it, before anything is sent. */
const recorded = (f: Found, read: RunInput["read"], sha256: string | null): RunInput => ({
  read,
  source: f.source,
  label: f.label,
  ref: f.ref,
  sha256,
  length: f.texts?.join("").length ?? null,
  cut: false,
  sent: false,
});

/** Each text `found` sends, by the index of its input. */
const partsOf = (found: Found[]): Planned["parts"] =>
  found.flatMap((f, input) =>
    (f.texts ?? []).map((text) => ({ input, source: f.source, label: f.label, text })),
  );

/** What one read is, and what it found. */
export type Read = [RunInput["read"], Found];

/** The currency of a currency value, else null. */
const currencyOf = (v: { type: string; value: unknown }) =>
  v.type === "currency" ? ((v.value as { currency?: string } | null)?.currency ?? null) : null;

/**
 * A run of `check` over `found`, in order, then the field or fact a `value` answer is compared
 * with, which is recorded and never sent; its hash salted with `salt`, as a Return's ask is.
 */
export function planOf(
  check: Check,
  scope: PlannedScope,
  found: Read[],
  compared: Read | null,
  salt: unknown[] = [],
): Planned {
  const all = compared ? [...found, compared] : found;
  const hashes = all.map(([, f]) => hashOf(f));
  const inputs = all.map(([read, f], i) => ({
    ...recorded(f, read, hashes[i] ?? null),
    ...(i === found.length ? { source: "compare" as const } : {}),
  }));
  const c = compared?.[1];
  const against = c?.value ? expectedValue(c.value.type, c.value.value) : null;
  const unavailable =
    found.some(([, f]) => f.texts === null) || (c && against === null)
      ? "input_missing"
      : found.some(([, f]) => f.noText)
        ? "no_text"
        : null;
  return {
    check,
    ...scope,
    inputs,
    parts: unavailable ? [] : partsOf(found.map(([, f]) => f)),
    unavailable,
    expected:
      c?.value && against !== null
        ? { value: against, text: c.value.text, label: c.label, currency: currencyOf(c.value) }
        : null,
    inputHash: sha256Hex(canonical([check.question, check.answer, hashes, ...salt])),
  };
}

interface Entry {
  slug: string;
  label: string;
  type: string;
  config: Record<string, unknown>;
  value: unknown;
  ref: RunInput["ref"];
}

/** Fields or facts by slug, each texted as every surface texts it. */
export async function bySlug(tx: Tx, source: "form_field" | "fact", entries: Entry[]) {
  const texter = await valueTexter(tx, entries, null);
  return (slug: string): Found => {
    const e = entries.find((x) => x.slug === slug);
    if (!e) return missing(source, slug);
    const v = e.value;
    if (v === undefined || v === null || (Array.isArray(v) && v.length === 0))
      return missing(source, e.label);
    const text = texter(e, v);
    return {
      source,
      label: e.label,
      ref: e.ref,
      texts: [text],
      value: { type: e.type, value: v, text },
    };
  };
}

export const fieldEntries = (
  schema: FormSchema,
  values: Record<string, unknown>,
  ref: RunInput["ref"],
): Entry[] =>
  schema.fields.map((f) => ({
    slug: f.slug,
    label: f.label,
    type: f.type,
    config: { options: f.options ?? [] },
    value: values[f.slug],
    ref,
  }));

/** A file of the Case, or the Version a run on upload reads. */
export interface Item {
  versionId: string;
  type: string;
  role: string | null;
  renditionId: string | null;
  text: string | null;
}

/** Whether a file is of the type a read names, and of its role when it names one. */
export const ofEntry =
  (read: { document: string; role?: string | undefined }) =>
  (file: { type: string; role?: string | null | undefined }) =>
    file.type === read.document && (read.role === undefined || file.role === read.role);

/** Every current item of the type and role a read names, a state part each. */
export function documents(
  items: Item[],
  read: { document: string; role?: string | undefined },
  types: Record<string, string>,
): Found {
  const mine = items.filter(ofEntry(read));
  const label = read.role ?? types[read.document] ?? read.document;
  if (mine.length === 0) return missing("document_text", label);
  return {
    source: "document_text",
    label,
    ref: {
      document_version_ids: mine.map((i) => i.versionId),
      rendition_ids: mine.flatMap((i) => (i.renditionId ? [i.renditionId] : [])),
    },
    texts: mine.flatMap((i) => (i.text === null ? [] : [i.text])),
    ...(mine.some((i) => i.text === null) ? { noText: true as const } : {}),
  };
}

export interface Sources {
  field: (slug: string) => Found;
  fact?: (slug: string) => Found;
  types?: Record<string, string>;
  items?: Item[];
  returnReason?: Found;
  /** The fields of the Case's intake Form. */
  intake?: FormField[];
}

export const reader =
  ({ field, fact, types = {}, items = [], returnReason }: Sources) =>
  (read: CheckInput): Found => {
    if ("field" in read) return field(read.field);
    if ("fact" in read) return fact?.(read.fact) ?? missing("fact", read.fact);
    if ("document" in read) return documents(items, read, types);
    return returnReason ?? missing("return_reason", RETURN_REASON);
  };

export interface CaseRow {
  id: string;
  organization_id: string;
  process_id: string;
  process_version_id: string;
  record_id: string;
  intake_form_response_id: string | null;
  object_id: string;
  definition: ProcessDefinition;
}

export async function caseRow(tx: Tx, projectId: string, caseId: string): Promise<CaseRow> {
  const found = await one<CaseRow>(
    tx,
    sql`SELECT c.id, c.organization_id, c.process_id, c.process_version_id, c.record_id, c.intake_form_response_id, p.object_id, v.definition
          FROM cases c JOIN processes p ON p.id = c.process_id JOIN process_versions v ON v.id = c.process_version_id
         WHERE c.id = ${caseId} AND c.project_id = ${projectId}`,
  );
  if (!found) throw notFound("That case was not found.");
  return found;
}

/** A Case's intake response and the Form version it answered; none for a Case without one. */
export async function intakeOf(tx: Tx, responseId: string | null) {
  const response = responseId
    ? await one<{ id: string; form_version_id: string; values: Record<string, unknown> }>(
        tx,
        sql`SELECT id, form_version_id, values FROM form_responses WHERE id = ${responseId}`,
      )
    : undefined;
  const schema = response
    ? ((await loadFormVersion(tx, response.form_version_id)).schema as FormSchema)
    : { schemaVersion: 1 as const, fields: [] };
  return { response, schema };
}

/** The Case's intake answers, its facts as the Case sees them, and the document types' names. */
export async function caseSources(tx: Tx, c: CaseRow): Promise<Sources> {
  const { response, schema } = await intakeOf(tx, c.intake_form_response_id);
  const ref = response
    ? { form_version_id: response.form_version_id, form_response_id: response.id }
    : {};
  const attributes = [
    ...(await attributesOfObject(tx, c.object_id)),
    ...(await attributesOfProcess(tx, c.process_id)),
  ].filter((a) => !a.archived_at);
  const values = await effectiveValues(tx, c, attributes, null);
  const ids = await effectiveValues(tx, c, attributes, null, "id");
  const facts = attributes.map(
    (a): Entry => ({
      slug: a.slug,
      label: a.name,
      type: a.type,
      config: a.config,
      value: values[a.slug] ?? null,
      ref: { attribute_value_ids: [ids[a.slug] ?? []].flat() as string[] },
    }),
  );
  const types = await rows<{ slug: string; name: string }>(
    tx,
    sql`SELECT slug, name FROM document_types WHERE organization_id = ${c.organization_id} AND archived_at IS NULL`,
  );
  return {
    field: await bySlug(tx, "form_field", fieldEntries(schema, response?.values ?? {}, ref)),
    fact: await bySlug(tx, "fact", facts),
    types: Object.fromEntries(types.map((t) => [t.slug, t.name])),
    intake: schema.fields,
  };
}

/** A Return still in force, with the Requirements its entry reopened. */
export interface Returning {
  id: string;
  rationale: string | null;
  asks: StoredReturnAsk[];
  actor_id: string;
  actor_name: string;
  sequence: number;
  occurred_at: Date;
  by_requirement_id: string;
  by_requirement_name: string;
  reopened: string[];
}

/**
 * The Case's Returns still in force through entry `through`, or now when null, newest first, each
 * with the Requirements its entry moved to open, which it reopened: neither superseded nor
 * followed by a satisfying Decision on the Requirement that returned it (Return asks).
 */
export function returnsOf(tx: Tx, caseId: string, through: number | null): Promise<Returning[]> {
  return rows<Returning>(
    tx,
    sql`SELECT d.id, d.rationale, d.asks, d.actor_id, d.actor_display_name_snapshot AS actor_name, h.sequence::int AS sequence,
               d.occurred_at, cr.requirement_id AS by_requirement_id, d.requirement_name_snapshot AS by_requirement_name,
               ARRAY(SELECT k FROM jsonb_object_keys(h.requirement_statuses_after) k
                      WHERE h.requirement_statuses_after ->> k = 'open' AND h.requirement_statuses_before ->> k IS DISTINCT FROM 'open') AS reopened
          FROM decisions d JOIN case_history h ON h.id = d.history_id JOIN case_requirements cr ON cr.id = d.case_requirement_id
         WHERE d.case_id = ${caseId} AND d.effect = 'returns' AND (${through}::int IS NULL OR h.sequence <= ${through}::int)
           AND (d.superseded_by_history_id IS NULL
                OR (SELECT s.sequence FROM case_history s WHERE s.id = d.superseded_by_history_id) > ${through}::int)
           AND NOT EXISTS (SELECT 1 FROM decisions n JOIN case_history nh ON nh.id = n.history_id
                            WHERE n.case_requirement_id = d.case_requirement_id AND n.effect = 'satisfies' AND nh.sequence > h.sequence
                              AND (${through}::int IS NULL OR nh.sequence <= ${through}::int))
         ORDER BY h.sequence DESC`,
  );
}

/** A Return's reason as a run reads it. */
export const reasonOf = (r: Returning): Found => ({
  source: "return_reason",
  label: RETURN_REASON,
  ref: { decision_id: r.id },
  texts: r.rationale ? [r.rationale] : null,
});

export const itemColumns = sql`d.document_type_slug AS type, rn.id AS "renditionId", rn.content AS text`;
export const textRendition = (version: SQL) =>
  sql`LEFT JOIN renditions rn ON rn.document_version_id = ${version} AND rn.kind = 'text' AND rn.content IS NOT NULL`;

/** The Checks of a document type in a Process version. */
export const checksOfType = (d: ProcessDefinition, type: string) =>
  d.documentTypes?.find((t) => t.type === type)?.checks ?? [];

/** Every Check of a Process version: its Requirements', its Forms', and its document types'. */
export const definitionChecks = (d: ProcessDefinition) =>
  [...d.requirements, ...(d.forms ?? []), ...(d.documentTypes ?? [])].flatMap(
    (p) => p.checks ?? [],
  );
