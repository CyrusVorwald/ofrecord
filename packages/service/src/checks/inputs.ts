import { refusals } from "@ofrecord/engine";
import type {
  Check,
  CheckInput,
  FormSchema,
  ProcessDefinition,
  Requirement,
} from "@ofrecord/schemas";
import type { runChecks } from "@ofrecord/schemas/contracts/checks";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { currentEvidence } from "../cases/rows.ts";
import { invalid, notFound, refused } from "../errors.ts";
import { checkFormValues, findIntakeForm, loadFormVersion } from "../forms/index.ts";
import { one, rows, type Tx } from "../session/index.ts";
import { planAsks } from "./asks.ts";
import {
  bySlug,
  type CaseRow,
  caseRow,
  caseSources,
  checksOfType,
  type Found,
  fieldEntries,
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

/** The Check as it will run against what `read` finds. */
function plan(check: Check, read: Reader, scope: PlannedScope): Planned {
  const w = check.answer.type === "value" ? check.answer.compare.with : null;
  return planOf(
    check,
    scope,
    check.reads.map((r): Read => [r, read(r)]),
    w && [w, read(w)],
  );
}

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
async function planSubmit(tx: Tx, input: RunsInput): Promise<Planned[]> {
  const c = await caseRow(tx, input.project_id, input.case_id as string);
  const requirementId = input.requirement_id as string;
  const cr = await one<{ id: string; requirement_id: string; spec: Requirement | null }>(
    tx,
    sql`SELECT id, requirement_id, spec FROM case_requirements WHERE case_id = ${c.id} AND requirement_id = ${requirementId}`,
  );
  if (!cr) throw notFound(refusals.unknownRequirement().message);
  const requirement = c.definition.requirements.find((r) => r.id === requirementId) ?? cr.spec;
  const items = await rows<Item & { sequence: number; at: Date }>(
    tx,
    sql`SELECT e.document_version_id AS "versionId", e.role, h.sequence::int AS sequence, h.occurred_at AS at, ${itemColumns}
          FROM evidence e JOIN documents d ON d.id = e.document_id JOIN case_history h ON h.id = e.history_id
               ${textRendition(sql`e.document_version_id`)}
         WHERE e.case_requirement_id = ${cr.id} AND e.kind = 'document' AND ${currentEvidence}
         ORDER BY e.id`,
  );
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
          plan(check, reader({ ...sources, items: [item] }), {
            ...scope,
            attachedTo: "document_type",
          }),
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
    plan(check, reader(sources), scope),
  );
}

/** The Checks a body puts in scope, each with its inputs read and hashed. */
export function planRuns(tx: Tx, input: RunsInput): Promise<Planned[]> {
  if (input.process_id) return planFilling(tx, input);
  if (input.document_version_id) return planUpload(tx, input);
  return planSubmit(tx, input);
}
