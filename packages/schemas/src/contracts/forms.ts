import { z } from "zod";
import { since } from "../api-versions.ts";
import { FormSchema, NewFormSchema } from "../form.ts";
import { named, nullableProject, rowId, slug } from "../inputs.ts";
import { page, pageInput } from "../pagination.ts";
import { contract } from "../registry.ts";

/** The columns a versioned header row shares: a Process's, a Form's, and a Policy's. */
export const versionedHeader = {
  name: z.string(),
  slug: z.string(),
  current_version_id: z.string().nullable(),
  archived_at: z.string().nullable(),
  /** Who archived it, while it is archived (wave 7, AU-4); null otherwise. */
  archived_by_actor_id: since(z.string().nullable(), "2026-10-21"),
  created_at: z.string(),
  updated_at: z.string(),
};

/** Forms (docs/api-surface.md, Evidence, Documents, Forms): a header, immutable versions, and responses. */
export const FormRow = z
  .object({ id: z.string(), project_id: z.string().nullable(), ...versionedHeader })
  .meta({ id: "FormRow" });

export const FormVersionRow = z
  .object({
    id: z.string(),
    form_id: z.string(),
    version_number: z.int(),
    schema: FormSchema,
    schema_version: z.int(),
    /** The earlier version it was restored from, whose fields it copied (wave 7, AU-3); null otherwise. */
    restored_from_version_id: since(z.string().nullable(), "2026-10-21"),
    saved_by_actor_id: z.string(),
    created_at: z.string(),
  })
  .meta({ id: "FormVersionRow" });

export const FormResponseRow = z
  .object({
    id: z.string(),
    project_id: z.string(),
    form_version_id: z.string(),
    values: z.record(z.string(), z.unknown()),
    submitted_by_actor_id: z.string(),
    channel: z.string(),
    submitted_at: z.string(),
    created_at: z.string(),
  })
  .meta({ id: "FormResponseRow" });

export const listForms = contract({
  name: "list-forms",
  group: "forms",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/forms",
  input: z.strictObject({ project_id: nullableProject, ...pageInput }),
  output: page(FormRow),
  permissions: ["project.read"],
  description: "The forms the caller can see.",
});

export const getForm = contract({
  name: "get-form",
  group: "forms",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/forms/{form_id}",
  input: z.strictObject({ form_id: rowId }),
  output: z.object({ form: FormRow, current_version: FormVersionRow.nullable() }),
  permissions: ["project.read"],
  description: "One form with its current version.",
});

export const listFormVersions = contract({
  name: "list-form-versions",
  group: "forms",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/forms/{form_id}/versions",
  input: z.strictObject({ form_id: rowId, ...pageInput }),
  output: page(FormVersionRow),
  permissions: ["project.read"],
  description: "Every version a form has had, oldest first.",
});

export const createForm = contract({
  name: "create-form",
  group: "forms",
  kind: "write",
  tier: 2,
  method: "POST",
  path: "/forms",
  input: z.strictObject({
    project_id: nullableProject,
    name: named(),
    slug,
    schema: NewFormSchema.optional(),
  }),
  output: z.object({ form: FormRow, current_version: FormVersionRow.nullable() }),
  status: 201,
  permissions: ["project.definitions.manage"],
  confirmation: "Create the form {name}.",
  errors: ["project-archived"],
  description: "Creates a form, with its first version when a schema is given.",
});

export const saveFormVersion = contract({
  name: "save-form-version",
  group: "forms",
  kind: "write",
  tier: 2,
  sensitive: ["irreversible"],
  method: "POST",
  path: "/forms/{form_id}/versions",
  input: z.strictObject({
    form_id: rowId,
    schema: NewFormSchema,
    /** The version the schema was edited from; null for a form with no version. A save after another version is refused. */
    base_version_id: rowId.nullable().optional(),
    /** The earlier version of this form the schema was restored from (wave 7, AU-3). */
    restored_from_version_id: since(rowId.optional(), "2026-10-21"),
  }),
  output: FormVersionRow,
  status: 201,
  permissions: ["project.definitions.manage"],
  confirmation: "Save a new version of the form.",
  errors: ["form-archived", "form-changed", "form-in-use", "project-archived"],
  description: "Saves a new form version and makes it current; earlier versions stay.",
});

export const submitForm = contract({
  name: "submit-form",
  group: "forms",
  kind: "write",
  tier: 2,
  method: "POST",
  path: "/forms/{form_id}/responses",
  input: z.strictObject({
    form_id: rowId,
    project_id: rowId,
    values: z.record(z.string(), z.unknown()),
  }),
  output: FormResponseRow,
  status: 201,
  permissions: ["project.write"],
  confirmation: "Submit the form.",
  errors: ["project-archived"],
  description: "Records a response to the form's current version.",
});

export const getFormResponse = contract({
  name: "get-form-response",
  group: "forms",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/form-responses/{form_response_id}",
  input: z.strictObject({ form_response_id: rowId }),
  output: FormResponseRow,
  permissions: ["project.read"],
  description: "One form response.",
});

export const renameForm = contract({
  name: "rename-form",
  group: "forms",
  kind: "write",
  tier: 2,
  since: "2026-10-21",
  method: "PATCH",
  path: "/forms/{form_id}",
  input: z.strictObject({ form_id: rowId, name: named() }),
  output: FormRow,
  permissions: ["project.definitions.manage"],
  confirmation: "Rename the form to {name}.",
  errors: ["project-archived"],
  idempotent: true,
  description: "Renames a form. Its slug, which processes name it by, and its versions stay.",
});

export const archiveForm = contract({
  name: "archive-form",
  group: "forms",
  kind: "write",
  tier: 2,
  sensitive: ["removes"],
  since: "2026-10-21",
  method: "POST",
  path: "/forms/{form_id}/archive",
  input: z.strictObject({ form_id: rowId }),
  output: FormRow,
  permissions: ["project.definitions.manage"],
  confirmation: "Archive the form. No process can take it in.",
  errors: ["form-in-use", "project-archived"],
  destructive: true,
  idempotent: true,
  description:
    "Archives a form, so no process can take it in or ask for it; refused while the current version of a process that is not archived does, naming each. Its responses stay readable.",
});

export const restoreForm = contract({
  name: "restore-form",
  group: "forms",
  kind: "write",
  tier: 2,
  since: "2026-10-21",
  method: "POST",
  path: "/forms/{form_id}/restore",
  input: z.strictObject({ form_id: rowId }),
  output: FormRow,
  permissions: ["project.definitions.manage"],
  confirmation: "Bring the form back.",
  errors: ["project-archived"],
  idempotent: true,
  description: "Brings an archived form back, so a process can take it in again.",
});

export const formContracts = [
  listForms,
  getForm,
  listFormVersions,
  createForm,
  saveFormVersion,
  submitForm,
  getFormResponse,
  renameForm,
  archiveForm,
  restoreForm,
];
