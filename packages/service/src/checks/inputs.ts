import { canonical } from "@ofrecord/engine";
import type { StatePart } from "@ofrecord/ports";
import type {
  Check,
  CheckInput,
  CheckRunView,
  FormSchema,
  ProcessDefinition,
  Requirement,
} from "@ofrecord/schemas";
import type { runChecks } from "@ofrecord/schemas/contracts/checks";
import { type SQL, sql } from "drizzle-orm";
import type { z } from "zod";
import { currentEvidence } from "../cases/rows.ts";
import { invalid, notFound, refused } from "../errors.ts";
import { checkFormValues, findIntakeForm, loadFormVersion } from "../forms/index.ts";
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
 * What a Check run reads (docs/assisted-submission.md, Where Checks run, The run record): the
 * Checks in scope of a body, and each input by reference and SHA-256 with the text it sends. A
 * Form's draft has no row, so its fields are kept by hash alone; a Case's fields, facts, files,
 * and Return reason name their rows.
 */
export type RunInput = CheckRunView["inputs"][number];
type RunsInput = z.output<typeof runChecks.input>;
/** Where a state part's text comes from; a label alone is never sent. */
type Source = Exclude<StatePart["source"], "label">;

/** What one read found: its texts, one per item, from the rows `ref` names; null when it has none. */
interface Found {
  source: Source;
  label: string;
  ref: RunInput["ref"];
  texts: string[] | null;
  /** A file whose Version has no text Rendition. */
  noText?: true;
  /** A field's or fact's value, which a `value` answer is compared with. */
  value?: { type: string; value: unknown; text: string };
}

type Reader = (read: CheckInput) => Found;

/** A Check ready to run: where it runs, what it read, and the hash a stored run is matched by. */
export interface Planned {
  check: Check;
  attachedTo: "form" | "document_type" | "requirement";
  moment: "filling" | "upload" | "submit" | "decide";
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
  /** What a `value` answer is compared with, as compared and as a person reads it. */
  expected: { value: string; text: string; label: string } | null;
  inputHash: string;
}

type Scope = Omit<Planned, "check" | "inputs" | "parts" | "unavailable" | "expected" | "inputHash">;

const RETURN_REASON = "Reason for return";

const missing = (source: Source, label: string): Found => ({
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

/** The Check as it will run against what `read` finds. */
function plan(check: Check, read: Reader, scope: Scope): Planned {
  const { answer } = check;
  const found = check.reads.map(read);
  const compareWith = answer.type === "value" ? answer.compare.with : null;
  const compared = compareWith ? read(compareWith) : null;
  const hashes = [...found, ...(compared ? [compared] : [])].map(hashOf);
  const record = (
    f: Found,
    i: number,
    input: CheckInput,
    source: RunInput["source"] = f.source,
  ): RunInput => ({
    read: input,
    source,
    label: f.label,
    ref: f.ref,
    sha256: hashes[i] ?? null,
    length: f.texts?.join("").length ?? null,
    cut: false,
    sent: false,
  });
  const inputs: RunInput[] = found.map((f, i) => record(f, i, check.reads[i] as CheckInput));
  if (compared && compareWith) inputs.push(record(compared, found.length, compareWith, "compare"));
  const against = compared?.value ? expectedValue(compared.value.type, compared.value.value) : null;
  const unavailable =
    found.some((f) => f.texts === null) || (compared && against === null)
      ? "input_missing"
      : found.some((f) => f.noText)
        ? "no_text"
        : null;
  return {
    check,
    ...scope,
    inputs,
    parts: unavailable
      ? []
      : found.flatMap((f, input) =>
          (f.texts ?? []).map((text) => ({ input, source: f.source, label: f.label, text })),
        ),
    unavailable,
    expected:
      compared?.value && against !== null
        ? { value: against, text: compared.value.text, label: compared.label }
        : null,
    inputHash: sha256Hex(canonical([check.question, answer, hashes])),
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
async function bySlug(tx: Tx, source: "form_field" | "fact", entries: Entry[]) {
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

const fieldEntries = (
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
interface Item {
  versionId: string;
  type: string;
  role: string | null;
  renditionId: string | null;
  text: string | null;
}

/** Every current item of the type and role a read names, a state part each. */
function documents(
  items: Item[],
  read: { document: string; role?: string | undefined },
  types: Record<string, string>,
): Found {
  const mine = items.filter(
    (i) => i.type === read.document && (read.role === undefined || i.role === read.role),
  );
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

interface Sources {
  field: (slug: string) => Found;
  fact?: (slug: string) => Found;
  types?: Record<string, string>;
  items?: Item[];
  returnReason?: Found;
}

const reader =
  ({ field, fact, types = {}, items = [], returnReason }: Sources): Reader =>
  (read) => {
    if ("field" in read) return field(read.field);
    if ("fact" in read) return fact?.(read.fact) ?? missing("fact", read.fact);
    if ("document" in read) return documents(items, read, types);
    return returnReason ?? missing("return_reason", RETURN_REASON);
  };

/** A Form's draft values, normalised as `start-case` stores them; a field with a problem has none. */
async function planFilling(tx: Tx, input: RunsInput): Promise<Planned[]> {
  const process = await one<{ id: string; version_id: string; definition: ProcessDefinition }>(
    tx,
    sql`SELECT p.id, v.id AS version_id, v.definition FROM processes p JOIN process_versions v ON v.id = p.current_version_id
         WHERE p.id = ${input.process_id} AND p.project_id = ${input.project_id}`,
  );
  if (!process) throw notFound("That process was not found.");
  const checks = process.definition.forms?.find((f) => f.form === input.form)?.checks ?? [];
  if (checks.length === 0) return [];
  const form = await findIntakeForm(tx, input.project_id, input.form as string);
  if (!form?.current_version_id) throw notFound("That form was not found.");
  const version = await loadFormVersion(tx, form.current_version_id);
  const schema = version.schema as FormSchema;
  const { values } = checkFormValues(schema, input.values ?? {}, "values");
  const field = await bySlug(
    tx,
    "form_field",
    fieldEntries(schema, values, { form_version_id: version.id }),
  );
  const scope: Scope = {
    attachedTo: "form",
    moment: "filling",
    projectId: input.project_id,
    processId: process.id,
    processVersionId: process.version_id,
    caseId: null,
    caseRequirementId: null,
    requirementId: null,
  };
  return checks.map((check) => plan(check, reader({ field }), scope));
}

interface CaseRow {
  id: string;
  organization_id: string;
  process_id: string;
  process_version_id: string;
  record_id: string;
  intake_form_response_id: string | null;
  object_id: string;
  definition: ProcessDefinition;
}

async function caseRow(tx: Tx, projectId: string, caseId: string): Promise<CaseRow> {
  const found = await one<CaseRow>(
    tx,
    sql`SELECT c.id, c.organization_id, c.process_id, c.process_version_id, c.record_id, c.intake_form_response_id, p.object_id, v.definition
          FROM cases c JOIN processes p ON p.id = c.process_id JOIN process_versions v ON v.id = c.process_version_id
         WHERE c.id = ${caseId} AND c.project_id = ${projectId}`,
  );
  if (!found) throw notFound("That case was not found.");
  return found;
}

/** The Case's intake answers, its facts as the Case sees them, and the document types' names. */
async function caseSources(tx: Tx, c: CaseRow): Promise<Sources> {
  const response = c.intake_form_response_id
    ? await one<{ id: string; form_version_id: string; values: Record<string, unknown> }>(
        tx,
        sql`SELECT id, form_version_id, values FROM form_responses WHERE id = ${c.intake_form_response_id}`,
      )
    : undefined;
  const schema = response
    ? ((await loadFormVersion(tx, response.form_version_id)).schema as FormSchema)
    : { schemaVersion: 1 as const, fields: [] };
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
  };
}

/** The rationale of the newest Return still in force that reopened the Requirement. */
async function returnReason(
  tx: Tx,
  caseId: string,
  requirementId: string,
): Promise<Found | undefined> {
  const d = await one<{ id: string; rationale: string | null }>(
    tx,
    sql`SELECT d.id, d.rationale FROM decisions d JOIN case_history h ON h.id = d.history_id
         WHERE d.case_id = ${caseId} AND d.effect = 'returns' AND d.superseded_by_history_id IS NULL
           AND h.requirement_statuses_after ->> ${requirementId} = 'open'
           AND h.requirement_statuses_before ->> ${requirementId} IS DISTINCT FROM 'open'
         ORDER BY d.id DESC LIMIT 1`,
  );
  if (!d?.rationale) return undefined;
  return {
    source: "return_reason",
    label: RETURN_REASON,
    ref: { decision_id: d.id },
    texts: [d.rationale],
  };
}

const itemColumns = sql`d.document_type_slug AS type, rn.id AS "renditionId", rn.content AS text`;
const textRendition = (version: SQL) =>
  sql`LEFT JOIN renditions rn ON rn.document_version_id = ${version} AND rn.kind = 'text' AND rn.content IS NOT NULL`;

/** The Checks of a document type in a Process version. */
export const checksOfType = (d: ProcessDefinition, type: string) =>
  d.documentTypes?.find((t) => t.type === type)?.checks ?? [];

const scopeOf = (
  c: CaseRow,
  projectId: string,
  moment: Planned["moment"],
  requirement: { id: string | null; requirement_id: string | null },
) => ({
  moment,
  projectId,
  processId: c.process_id,
  processVersionId: c.process_version_id,
  caseId: c.id,
  caseRequirementId: requirement.id,
  requirementId: requirement.requirement_id,
});

/**
 * Before submit: the Requirement's Checks, then its document types' Checks once for each current
 * item of a type it asks for, that item being what the run reads of its type.
 */
async function planSubmit(tx: Tx, input: RunsInput): Promise<Planned[]> {
  const c = await caseRow(tx, input.project_id, input.case_id as string);
  const requirementId = input.requirement_id as string;
  const cr = await one<{ id: string; requirement_id: string; spec: Requirement | null }>(
    tx,
    sql`SELECT id, requirement_id, spec FROM case_requirements WHERE case_id = ${c.id} AND requirement_id = ${requirementId}`,
  );
  if (!cr) throw notFound("That requirement is not on this case.");
  const requirement = c.definition.requirements.find((r) => r.id === requirementId) ?? cr.spec;
  const items = await rows<Item>(
    tx,
    sql`SELECT e.document_version_id AS "versionId", e.role, ${itemColumns}
          FROM evidence e JOIN documents d ON d.id = e.document_id ${textRendition(sql`e.document_version_id`)}
         WHERE e.case_requirement_id = ${cr.id} AND e.kind = 'document' AND ${currentEvidence}
         ORDER BY e.id`,
  );
  const reason = await returnReason(tx, c.id, requirementId);
  const sources: Sources = {
    ...(await caseSources(tx, c)),
    items,
    ...(reason ? { returnReason: reason } : {}),
  };
  const scope = scopeOf(c, input.project_id, "submit", cr);
  const asked = new Set(requirement?.requires?.documents?.map((d) => d.type));
  return [
    ...(requirement?.checks ?? []).map((check) =>
      plan(check, reader(sources), { ...scope, attachedTo: "requirement" }),
    ),
    ...items
      .filter((item) => asked.has(item.type))
      .flatMap((item) =>
        checksOfType(c.definition, item.type).map((check) =>
          plan(check, reader({ ...sources, items: [item] }), {
            ...scope,
            attachedTo: "document_type",
          }),
        ),
      ),
  ];
}

/**
 * On upload: the Checks of the type of a Version of the Project, on the Case named, or else the one
 * Case whose current Evidence binds the Version; on a Case whose Evidence does not bind it, none.
 */
async function planUpload(tx: Tx, input: RunsInput): Promise<Planned[]> {
  const version = await one<Item & { status: string }>(
    tx,
    sql`SELECT v.id AS "versionId", v.status, ${itemColumns}
          FROM document_versions v JOIN documents d ON d.id = v.document_id ${textRendition(sql`v.id`)}
         WHERE v.id = ${input.document_version_id} AND d.project_id = ${input.project_id}`,
  );
  if (!version) throw notFound("That document version was not found.");
  if (version.status !== "ready")
    throw refused({ code: "version-not-ready", message: "Only a ready version can be checked." });
  const bound = await rows<{
    case_id: string;
    id: string | null;
    requirement_id: string | null;
    role: string | null;
  }>(
    tx,
    sql`SELECT e.case_id, e.role, cr.id, cr.requirement_id FROM evidence e JOIN cases c ON c.id = e.case_id
          LEFT JOIN case_requirements cr ON cr.id = e.case_requirement_id
         WHERE e.document_version_id = ${version.versionId} AND c.project_id = ${input.project_id} AND ${currentEvidence}
         ORDER BY e.id`,
  );
  const cases = [...new Set(bound.map((b) => b.case_id))];
  const caseId = input.case_id ?? (cases.length === 1 ? cases[0] : undefined);
  const binding = bound.find((b) => b.case_id === caseId);
  if (cases.length > 1 && !input.case_id) throw invalid("Name the case this file is added to.");
  if (!binding)
    throw refused({ code: "evidence-unknown", message: "This file is not on a case you can see." });
  const c = await caseRow(tx, input.project_id, binding.case_id);
  const item: Item = { ...version, role: binding.role };
  const sources: Sources = { ...(await caseSources(tx, c)), items: [item] };
  const scope = {
    ...scopeOf(c, input.project_id, "upload", binding),
    attachedTo: "document_type" as const,
  };
  return checksOfType(c.definition, version.type).map((check) =>
    plan(check, reader(sources), scope),
  );
}

/** The Checks a body puts in scope, each with its inputs read and hashed. */
export function planRuns(tx: Tx, input: RunsInput): Promise<Planned[]> {
  if (input.process_id) return planFilling(tx, input);
  if (input.document_version_id) return planUpload(tx, input);
  return planSubmit(tx, input);
}
