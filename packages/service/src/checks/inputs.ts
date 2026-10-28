import { refusals } from "@ofrecord/engine";
import type {
  Check,
  CheckInput,
  FormSchema,
  ProcessDefinition,
  Requirement,
} from "@ofrecord/schemas";
import type { runChecks } from "@ofrecord/schemas/contracts/checks";
import { type AcceptedType, intakeSubmission, typesForFiles } from "@ofrecord/schemas/file-type";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { currentEvidence } from "../cases/rows.ts";
import { uploadMissing } from "../documents/files.ts";
import { invalid, notFound, refused } from "../errors.ts";
import { checkFormValues, findIntakeForm, loadFormVersion } from "../forms/index.ts";
import { one, rows, type Tx } from "../session/index.ts";
import { textArray, uuidArray } from "../sql.ts";
import { valueCheckOptions } from "../value-era.ts";
import { planAsks } from "./asks.ts";
import { DOCUMENT_TYPE_CHECK, type IntakeFiles } from "./intake-answers.ts";
import {
  bySlug,
  type CaseRow,
  caseRow,
  caseSources,
  checksOfType,
  type Found,
  fieldEntries,
  hashOf,
  type Item,
  itemColumns,
  type Planned,
  type PlannedScope,
  planOf,
  type Read,
  reader,
  reasonOf,
  returnsOf,
  type Sources,
  type Taken,
  takenOf,
  textRendition,
} from "./sources.ts";

/**
 * What a Check run reads (docs/assisted-submission.md, Where Checks run, The run record): the
 * Checks in scope of a body, and each input by reference and SHA-256 with the text it sends. A
 * Form's draft has no row, so its fields are kept by hash alone; a Case's fields, facts, files,
 * and Return reason name their rows.
 */
export type RunsInput = z.output<typeof runChecks.input>;
type Reader = (read: CheckInput) => Found;

/**
 * The Check as it will run against what `read` finds. A value Check whose compared field the person
 * took from the very file it reads (`taken`, wave 7) is decided in code, since it would compare the
 * value with itself; its hash says so, so a run asked before the value was taken is not reused.
 */
function plan(check: Check, read: Reader, scope: PlannedScope, taken?: Taken): Planned {
  const w = check.answer.type === "value" ? check.answer.compare.with : null;
  const reads = check.reads.map((r): Read => [r, read(r)]);
  const source = w && "field" in w ? taken?.get(w.field) : undefined;
  const file = reads.find(([, f]) => f.source === "document_text")?.[1];
  const self = !!source && source.checkId === check.id && !!file && hashOf(file) === source.sha256;
  const planned = planOf(check, scope, reads, w && [w, read(w)], self ? ["taken"] : []);
  return self && !planned.unavailable ? { ...planned, decided: "taken" } : planned;
}

/**
 * A Form's draft as a run on it reads it: the Process, the Form version, and its values normalised
 * as `start-case` stores them, a field with a problem having none; where the runs are made.
 */
async function fillingOf(tx: Tx, input: RunsInput) {
  const process = await one<{ id: string; version_id: string; definition: ProcessDefinition }>(
    tx,
    sql`SELECT p.id, v.id AS version_id, v.definition FROM processes p JOIN process_versions v ON v.id = p.current_version_id
         WHERE p.id = ${input.process_id} AND p.project_id = ${input.project_id}`,
  );
  if (!process) throw notFound("That process was not found.");
  const form = await findIntakeForm(tx, input.project_id, input.form as string);
  if (!form?.current_version_id) throw notFound("That form was not found.");
  const version = await loadFormVersion(tx, form.current_version_id);
  const schema = version.schema as FormSchema;
  const { values } = checkFormValues(schema, input.values ?? {}, "values", valueCheckOptions());
  const field = await bySlug(
    tx,
    "form_field",
    fieldEntries(schema, values, { form_version_id: version.id }),
  );
  const scope: PlannedScope = {
    attachedTo: "form",
    moment: "filling",
    projectId: input.project_id,
    processId: process.id,
    processVersionId: process.version_id,
    caseId: null,
    caseRequirementId: null,
    requirementId: null,
  };
  return { definition: process.definition, schema, values, field, scope };
}

/** A Form's draft values, normalised as `start-case` stores them; a field with a problem has none. */
async function planFilling(tx: Tx, input: RunsInput): Promise<Planned[]> {
  const { definition, field, scope } = await fillingOf(tx, input);
  const checks = definition.forms?.find((f) => f.form === input.form)?.checks ?? [];
  return checks.map((check) => plan(check, reader({ field }), scope));
}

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
 * item of a type it asks for, that item being what the run reads of its type, then the asks of
 * the Return that reopened it, which raise the Checks they name.
 */
/**
 * A file about to be bound before a submit (wave 7, `bindThenDecide`): its type, role, and text as
 * read, the Document it would replace, and the upload it is, so the submit's Checks are planned as
 * they will read the Requirement once it is bound, and asked before the lock.
 */
export interface Arriving {
  fileId: string;
  type: string;
  role: string | null;
  text: string | null;
  replaces: string | null;
}

async function planSubmit(
  tx: Tx,
  input: RunsInput,
  arriving: readonly Arriving[] = [],
): Promise<Planned[]> {
  const c = await caseRow(tx, input.project_id, input.case_id as string);
  const requirementId = input.requirement_id as string;
  const cr = await one<{ id: string; requirement_id: string; spec: Requirement | null }>(
    tx,
    sql`SELECT id, requirement_id, spec FROM case_requirements WHERE case_id = ${c.id} AND requirement_id = ${requirementId}`,
  );
  if (!cr) throw notFound(refusals.unknownRequirement().message);
  const requirement = c.definition.requirements.find((r) => r.id === requirementId) ?? cr.spec;
  const bound = await rows<Item & { sequence: number; at: Date; documentId: string }>(
    tx,
    sql`SELECT e.document_version_id AS "versionId", e.role, e.document_id AS "documentId", h.sequence::int AS sequence, h.occurred_at AS at, ${itemColumns}
          FROM evidence e JOIN documents d ON d.id = e.document_id JOIN case_history h ON h.id = e.history_id
               ${textRendition(sql`e.document_version_id`)}
         WHERE e.case_requirement_id = ${cr.id} AND e.kind = 'document' AND ${currentEvidence}
         ORDER BY e.id`,
  );
  // The files arriving come after those bound, less any they replace, as they will be read bound.
  const items = [
    ...bound
      .filter((i) => !arriving.some((a) => a.replaces === i.documentId))
      .map(({ documentId: _, ...i }) => i),
    ...arriving.map((a) => ({
      versionId: a.fileId,
      type: a.type,
      role: a.role,
      renditionId: null,
      text: a.text,
      sequence: Number.MAX_SAFE_INTEGER,
      at: new Date(),
      upload: true as const,
    })),
  ];
  // The Return that reopened the Requirement: its reason, and the asks it carries (A).
  const returning = (await returnsOf(tx, c.id, null)).find((r) =>
    r.reopened.includes(cr.requirement_id),
  );
  const sources: Sources = {
    ...(await caseSources(tx, c)),
    items,
    ...(returning?.rationale ? { returnReason: reasonOf(returning) } : {}),
  };
  const scope = scopeOf(c, input.project_id, "submit", cr);
  const asked = new Set(requirement?.requires?.documents?.map((d) => d.type));
  const checks = [
    ...(requirement?.checks ?? []).map((check) =>
      plan(check, reader(sources), { ...scope, attachedTo: "requirement" }),
    ),
    ...items
      .filter((item) => asked.has(item.type))
      .flatMap((item) =>
        checksOfType(c.definition, item.type).map((check) =>
          plan(
            check,
            reader({ ...sources, items: [item] }),
            { ...scope, attachedTo: "document_type" },
            sources.taken,
          ),
        ),
      ),
  ];
  if (!returning?.asks.length) return checks;
  const asks = await planAsks(
    tx,
    { c, spec: requirement, scope, sources, files: items },
    returning,
  );
  return [
    ...checks.map((p) => (asks.checks.has(p.check.id) ? { ...p, askedBy: asks.setting } : p)),
    ...asks.planned,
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
    plan(check, reader(sources), scope, sources.taken),
  );
}

/** The Checks a submit of a Case's Requirement puts in scope once `arriving` files are bound. */
export const planSubmitWith = (tx: Tx, input: RunsInput, arriving: readonly Arriving[]) =>
  planSubmit(tx, input, arriving);

/** The Checks a body puts in scope, each with its inputs read and hashed. */
export function planRuns(tx: Tx, input: RunsInput): Promise<Planned[]> {
  if (input.process_id) return planFilling(tx, input);
  if (input.document_version_id) return planUpload(tx, input);
  return planSubmit(tx, input);
}

/** An upload of the caller's not yet added, with the text `read-upload` kept, if it was read. */
interface Upload {
  id: string;
  read_text: string | null;
  read_at: Date | null;
}

/** The built-in Check that proposes which of `accepts` a file is. */
const classifier = (accepts: AcceptedType[]): Check => ({
  id: DOCUMENT_TYPE_CHECK,
  name: "Document type",
  question: "Which of these is this document?",
  answer: {
    type: "choice",
    choices: accepts.map((a) => ({ id: a.slug, label: a.name })),
    // Any type it names is an answer, not a concern: the run proposes, the person asserts.
    expect: accepts.map((a) => a.slug),
  },
  reads: [{ document: "file" }],
  setting: "advise",
});

/** An upload's text as a run reads it, under `label`, by the upload's id. */
const fileFound = (upload: Upload | undefined, id: string, label: string): Found => ({
  source: "document_text",
  label,
  ref: { file_ids: [id] },
  texts: upload?.read_text === null || upload === undefined ? [] : [upload.read_text],
  ...(upload?.read_text === null || upload === undefined ? { noText: true as const } : {}),
});

/**
 * Plans the runs a form's files need, after its own Checks: the type of each file with none, and
 * each typed file's type Checks, their compared fields offered while empty. Refuses an upload the
 * caller cannot use, which the form shows at its file.
 */
export async function planIntakeFiles(tx: Tx, input: RunsInput): Promise<IntakeFiles | null> {
  const files = input.files ?? [];
  if (!files.length) return null;
  const { definition, schema, field, scope } = await fillingOf(tx, input);
  const submission = intakeSubmission(definition);
  const uploads = await rows<Upload>(
    tx,
    sql`SELECT id, read_text, read_at FROM pending_uploads
         WHERE id = ANY(${uuidArray(files.map((f) => f.file_id))}) AND project_id = ${input.project_id}
           AND document_id IS NULL AND confirmed_at IS NULL AND expires_at > now()`,
  );
  if (uploads.length < new Set(files.map((f) => f.file_id)).size) throw uploadMissing();
  const entries = submission?.requires?.documents ?? [];
  const named = await rows<{ slug: string; name: string }>(
    tx,
    sql`SELECT slug, name FROM document_types WHERE slug = ANY(${textArray(entries.map((e) => e.type))})`,
  );
  const types = Object.fromEntries(named.map((t) => [t.slug, t.name]));
  const accepts: AcceptedType[] = entries.map((e) => ({
    slug: e.type,
    name: types[e.type] ?? e.type,
    missing: (e.min ?? 1) > 0,
  }));
  const ruled = typesForFiles(
    accepts,
    files.map((f) => ({ name: f.original_name, type: f.document_type_slug })),
  );
  // A compared field still empty is offered what the file says, in its currency.
  const offering = (slug: string): Found => {
    const found = field(slug);
    const f = schema.fields.find((x) => x.slug === slug);
    return found.texts === null && f
      ? { ...found, offering: { currency: f.currency ?? null } }
      : found;
  };
  const taken = await takenOf(tx, input.sources);
  const planned: Planned[] = [];
  const answer: IntakeFiles["files"] = files.map((file, i) => {
    const upload = uploads.find((u) => u.id === file.file_id);
    const type = file.document_type_slug ?? ruled[i]?.slug;
    const at: PlannedScope = { ...scope, attachedTo: "document_type" };
    if (!type) {
      if (accepts.length < 2) return { file, read: null, classify: null };
      const check = classifier(accepts);
      const read = () => fileFound(upload, file.file_id, "Document");
      planned.push(plan(check, read, { ...at, attachedTo: "form" }));
      return { file, read: null, classify: planned.length - 1 };
    }
    const found = fileFound(upload, file.file_id, types[type] ?? type);
    for (const check of checksOfType(definition, type)) {
      const read = reader({ field: offering, items: [] });
      const reads = (r: Parameters<typeof read>[0]) => ("document" in r ? found : read(r));
      planned.push(plan(check, reads, at, taken));
    }
    return { file, read: ruled[i] ?? null, classify: null };
  });
  // The submission's own Checks, over every typed file of a type each reads, in the order bound.
  const typed = files.flatMap((file, i) => {
    const type = file.document_type_slug ?? ruled[i]?.slug;
    const upload = uploads.find((u) => u.id === file.file_id);
    return type ? [{ type, upload, id: file.file_id }] : [];
  });
  const ofType = (read: { document: string; role?: string | undefined }): Found => {
    const mine = read.role === undefined ? typed.filter((t) => t.type === read.document) : [];
    const label = types[read.document] ?? read.document;
    if (!mine.length) return { source: "document_text", label, ref: {}, texts: null };
    const texts = mine.flatMap((t) => (t.upload?.read_text ? [t.upload.read_text] : []));
    return {
      source: "document_text",
      label,
      ref: { file_ids: mine.map((t) => t.id) },
      texts,
      ...(texts.length < mine.length ? { noText: true as const } : {}),
    };
  };
  const onRequirement: PlannedScope = {
    ...scope,
    attachedTo: "requirement",
    requirementId: submission?.id ?? null,
  };
  for (const check of submission?.checks ?? []) {
    const read = reader({ field: offering, items: [] });
    planned.push(plan(check, (r) => ("document" in r ? ofType(r) : read(r)), onRequirement, taken));
  }
  const currencies = Object.fromEntries(schema.fields.map((f) => [f.slug, f.currency ?? null]));
  return { planned, files: answer, currencies, accepts, definition };
}
