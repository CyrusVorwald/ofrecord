import { z } from "zod";
import { FormSchema } from "../form.ts";
import { named, queryBoolean, rowId, slug } from "../inputs.ts";
import { page, pageInput } from "../pagination.ts";
import { ProcessDefinition } from "../process-definition.ts";
import { contract } from "../registry.ts";
import { DefinitionSentences, VerificationReport } from "../verification.ts";
import { AttributeRow } from "./data.ts";

/** Processes (docs/api-surface.md, Processes and Cases; docs/process-definition.md, Verification and Versioning). */
export const ProcessRow = z
  .object({
    id: z.string(),
    project_id: z.string(),
    object_id: z.string(),
    name: z.string(),
    slug: z.string(),
    current_version_id: z.string().nullable(),
    archived_at: z.string().nullable(),
    created_at: z.string(),
    updated_at: z.string(),
  })
  .meta({ id: "ProcessRow" });

export const ProcessVersionRow = z
  .object({
    id: z.string(),
    process_id: z.string(),
    version_number: z.number(),
    definition: ProcessDefinition,
    definition_schema_version: z.number(),
    verification_report: VerificationReport,
    /** Each part of the definition in a sentence, by id, naming what it cites as named when saved. */
    sentences: DefinitionSentences,
    /** What it changed from the version it replaced, a sentence each, as rendered when it was saved. */
    changes: z.array(z.string()),
    source: z.record(z.string(), z.unknown()).nullable(),
    saved_by_actor_id: z.string(),
    created_at: z.string(),
  })
  .meta({ id: "ProcessVersionRow" });

/** A process as `list-processes` lists it, with what its settings row shows. */
export const ProcessListItem = ProcessRow.extend({
  /** The current version's number; null before the first save. */
  current_version_number: z.number().int().nullable(),
  /** The slug of the current version's intake form; null before the first save. */
  intake: z.string().nullable(),
  /** The open cases on any of its versions: every one for a caller who may save it, else those the caller reads. */
  open_cases: z.number().int(),
}).meta({ id: "ProcessListItem" });

/** A version as `list-process-versions` lists it. */
export const ProcessVersionListItem = ProcessVersionRow.extend({
  /** The open cases on this version, counted as `list-processes` counts them; they stay on it until migrated. */
  open_cases: z.number().int(),
}).meta({ id: "ProcessVersionListItem" });

export const listProcesses = contract({
  name: "list-processes",
  group: "processes",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/projects/{project_id}/processes",
  input: z.object({
    project_id: rowId,
    /** Only the processes a case can start under: not archived, with a current version. */
    startable: queryBoolean,
    ...pageInput,
  }),
  output: page(ProcessListItem),
  permissions: ["project.read"],
  phase: 1,
  description:
    "The processes of a project, or only those a case can start under: not archived, with a current version.",
});

export const getProcess = contract({
  name: "get-process",
  group: "processes",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/projects/{project_id}/processes/{process_id}",
  input: z.object({ project_id: rowId, process_id: rowId }),
  output: z.object({
    process: ProcessRow,
    current_version: ProcessVersionRow.nullable(),
    /** The current version's intake Form as `start-case` checks `intake_values` against it. */
    intake_form: z
      .object({ form_id: z.string(), form_version_id: z.string(), schema: FormSchema })
      .nullable(),
    /** The Attributes of the Process's Object a Record takes from `start-case`'s inline `values`. */
    object_attributes: z.array(AttributeRow),
  }),
  permissions: ["project.read"],
  phase: 1,
  description:
    "One process with its current version, that version's verification report, and what starting a case asks for: the intake form and the record's attributes.",
});

export const listProcessVersions = contract({
  name: "list-process-versions",
  group: "processes",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/projects/{project_id}/processes/{process_id}/versions",
  input: z.object({ project_id: rowId, process_id: rowId, ...pageInput }),
  output: page(ProcessVersionListItem),
  permissions: ["project.read"],
  phase: 1,
  description: "Every version a process has had, newest first.",
});

export const getProcessVersion = contract({
  name: "get-process-version",
  group: "processes",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/projects/{project_id}/process-versions/{process_version_id}",
  input: z.object({ project_id: rowId, process_version_id: rowId }),
  output: ProcessVersionRow,
  permissions: ["project.read"],
  phase: 1,
  description: "One process version.",
});

export const checkProcess = contract({
  name: "check-process",
  group: "processes",
  kind: "read",
  tier: 1,
  method: "POST",
  path: "/projects/{project_id}/process-check",
  input: z.object({
    project_id: rowId,
    object_id: rowId,
    process_id: rowId.optional(),
    definition: ProcessDefinition,
    /** The version the definition is edited from, null for none, which `changes` is told against. */
    base_version_id: rowId.nullable().optional(),
  }),
  output: VerificationReport.extend({
    sentences: DefinitionSentences,
    /** What saving the definition over `base_version_id` changes, a sentence each; empty without it. */
    changes: z.array(z.string()),
  }),
  permissions: ["project.definitions.manage"],
  phase: 1,
  description:
    "Verifies a process definition and reports its findings, with each part of it in a sentence and what it changes from the version it is edited from; nothing is saved.",
});

export const createProcess = contract({
  name: "create-process",
  group: "processes",
  kind: "write",
  tier: 2,
  method: "POST",
  path: "/projects/{project_id}/processes",
  input: z.object({
    project_id: rowId,
    object_id: rowId,
    name: named(),
    slug,
  }),
  output: ProcessRow,
  status: 201,
  permissions: ["project.definitions.manage"],
  confirmation: "Create the process {name}.",
  errors: ["project-archived"],
  phase: 1,
  description: "Creates a process for an object; its definition arrives with its first version.",
});

export const saveProcessVersion = contract({
  name: "save-process-version",
  group: "processes",
  kind: "write",
  tier: 2,
  method: "POST",
  path: "/projects/{project_id}/processes/{process_id}/versions",
  input: z.object({
    project_id: rowId,
    process_id: rowId,
    definition: ProcessDefinition,
    source: z.record(z.string(), z.unknown()).nullable().optional(),
    /** The version the definition was edited from; null for a process with no version. A save after another version is refused. */
    base_version_id: rowId.nullable().optional(),
  }),
  output: ProcessVersionRow,
  status: 201,
  permissions: ["project.definitions.manage"],
  confirmation:
    "Save a new version of the process. Cases in progress stay on their version until migrated.",
  errors: ["blocking-findings", "process-changed", "project-archived"],
  phase: 1,
  description:
    "Verifies and saves a new process version and makes it current; refused while blocking findings remain.",
});

/** A template `enable-template` can install, with what it installs, each part by name. */
export const TemplateSummary = z
  .object({
    /** What `enable-template` takes as `template`. */
    slug: z.string(),
    name: z.string(),
    description: z.string(),
    installs: z.object({
      process: z.string(),
      object: z.string(),
      forms: z.array(z.string()),
      policies: z.array(z.string()),
      roles: z.array(z.string()),
      document_types: z.array(z.string()),
    }),
    /** The process the template installed in the project `list-templates` named; null otherwise. */
    enabled_process_id: z.string().nullable(),
  })
  .meta({ id: "TemplateSummary" });

export const listTemplates = contract({
  name: "list-templates",
  group: "processes",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/templates",
  input: z.object({ project_id: rowId.optional() }),
  output: z.object({ items: z.array(TemplateSummary) }),
  permissions: ["org.definitions.manage"],
  phase: 1,
  description:
    "The templates a project can install with enable-template, each with the process, forms, policies, roles, and document types it installs, and with project_id the process it installed there.",
});

export const enableTemplate = contract({
  name: "enable-template",
  group: "processes",
  kind: "write",
  tier: 2,
  method: "POST",
  path: "/projects/{project_id}/enable-template",
  input: z.object({ project_id: rowId, template: z.string() }),
  output: z.object({
    template: z.string(),
    object_id: z.string(),
    process: ProcessRow,
    process_version: ProcessVersionRow,
    form_id: z.string(),
    role_ids: z.record(z.string(), z.string()),
    policy_ids: z.record(z.string(), z.string()),
    document_type_slugs: z.array(z.string()),
  }),
  status: 201,
  permissions: ["project.definitions.manage", "org.definitions.manage"],
  confirmation:
    "Install the {template} template: its process, forms, policies, roles, and document types.",
  errors: ["blocking-findings", "project-archived"],
  phase: 1,
  description:
    "Installs a template's process, forms, policies, roles, object, and document types in a project.",
});

export const processContracts = [
  listProcesses,
  getProcess,
  listProcessVersions,
  getProcessVersion,
  checkProcess,
  createProcess,
  saveProcessVersion,
  listTemplates,
  enableTemplate,
];
