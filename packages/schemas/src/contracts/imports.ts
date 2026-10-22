import { z } from "zod";
import { rowId, slug } from "../inputs.ts";
import { attributeTypeNames } from "../lists.ts";
import { contract } from "../registry.ts";

/**
 * Imports (wave 7, OR-7; docs/api-surface.md, Data, Imports): a spreadsheet read into an Object's
 * Records as one job, as Attio's import is: the file is read and its columns matched to
 * Attributes, the plan says what each row will do, a person applies it, and for a while after it
 * may be undone as one batch. `import-tracker` (Cases) will plan and apply through the same job.
 */

/** The most rows, columns, and characters a file may hold: under the API's 4 MB body. */
export const IMPORT_MAX_ROWS = 5000;
export const IMPORT_MAX_COLUMNS = 100;
export const IMPORT_MAX_CHARACTERS = 3_000_000;
/** How long an applied import may be undone, its outside effects held until then (10 minutes). */
export const IMPORT_UNDO_MS = 10 * 60_000;

const importStatuses = ["draft", "applied", "undone"] as const;
const rowOutcomes = ["create", "update", "skip"] as const;

/** A column of the file: its name in the header row, its first values, and the Attribute it fills. */
const ImportColumn = z
  .object({
    name: z.string(),
    /** Its first three values that are not blank, as the file holds them. */
    samples: z.array(z.string()),
    /** The key of the Attribute it fills; null for a column not imported. */
    attribute: z.string().nullable(),
  })
  .meta({ id: "ImportColumn" });

/** An Attribute a column may fill, or why it may not. */
const ImportAttribute = z
  .object({
    slug: z.string(),
    name: z.string(),
    type: z.enum(attributeTypeNames),
    is_required: z.boolean(),
    is_unique: z.boolean(),
    /** Why no column may fill it, such as an address; null when one may. */
    not_importable: z.string().nullable(),
  })
  .meta({ id: "ImportAttribute" });

/** A row of the file and what the import does or did with it. */
const ImportRow = z
  .object({
    /** Its number among the rows after the header, from 1, as a spreadsheet shows it less one. */
    row: z.int(),
    outcome: z.enum(rowOutcomes),
    /** The Record it updates, or, once applied, the Record it created; null otherwise. */
    record_id: z.string().nullable(),
    /** Its cells, in the file's order. */
    cells: z.array(z.string()),
    /** Why it is skipped, each at the column it is about where it is about one. */
    problems: z.array(z.object({ column: z.int().nullable(), message: z.string() })),
  })
  .meta({ id: "ImportRow" });

export const ImportJob = z
  .object({
    id: z.string(),
    project_id: z.string().nullable(),
    object_id: z.string(),
    file_name: z.string(),
    status: z.enum(importStatuses),
    row_count: z.int(),
    columns: z.array(ImportColumn),
    attributes: z.array(ImportAttribute),
    /** The unique Attribute rows are matched to existing Records by; null when none is mapped. */
    match_attribute: z.string().nullable(),
    /** How many rows will be, or were, created, updated, and skipped. */
    counts: z.object({ create: z.int(), update: z.int(), skip: z.int() }),
    /** The first rows, then every skipped row with its problems, in the file's order. */
    rows: z.array(ImportRow),
    created_at: z.string(),
    created_by_actor_id: z.string(),
    applied_at: z.string().nullable(),
    applied_by_actor_id: z.string().nullable(),
    /** Until when it may be undone; its records reach the change feed and webhooks then. */
    undo_until: z.string().nullable(),
    undone_at: z.string().nullable(),
    undone_by_actor_id: z.string().nullable(),
    /** What an Undo kept, since someone changed it or a case names it after the import. */
    kept: z.object({ records: z.int(), values: z.int() }).nullable(),
  })
  .meta({ id: "ImportJob" });

export const createImport = contract({
  name: "create-import",
  group: "data",
  kind: "write",
  tier: 2,
  since: "2026-10-21",
  method: "POST",
  path: "/imports",
  input: z.strictObject({
    object_id: rowId,
    file_name: z.string().trim().min(1).max(255),
    /** The file's text, CSV with a header row, as the browser read it. */
    text: z
      .string()
      .max(
        IMPORT_MAX_CHARACTERS,
        "A file to import is at most 3 MB. Split it and import each part.",
      ),
  }),
  output: ImportJob,
  status: 201,
  permissions: ["project.write"],
  confirmation: "Read the file and match its columns to the attributes.",
  errors: ["project-archived"],
  description:
    "Reads a CSV file into an import of an object's records: the first row names the columns, each matched to the attribute of that name, and the plan says which rows will create a record, update one matched by a unique attribute, or be skipped and why. Nothing is written to any record until the import is applied. A file that cannot be read answers 400 at text, saying why.",
});

export const mapImport = contract({
  name: "map-import",
  group: "data",
  kind: "write",
  tier: 2,
  since: "2026-10-21",
  method: "PATCH",
  path: "/imports/{import_id}",
  input: z.strictObject({
    import_id: rowId,
    /** Each column's attribute key in the file's order, null for a column not imported. */
    mapping: z.array(slug.nullable()).max(IMPORT_MAX_COLUMNS),
  }),
  output: ImportJob,
  permissions: ["project.write"],
  confirmation: "Match the file's columns to these attributes.",
  errors: ["project-archived", "import-done"],
  idempotent: true,
  description:
    "Sets which attribute each column of an import fills and answers the plan again. Every problem with the mapping is named in one reply, each at its column (mapping.N): two columns on one attribute, an attribute that is archived or not of the object, or one no column may fill.",
});

export const getImport = contract({
  name: "get-import",
  group: "data",
  kind: "read",
  tier: 1,
  since: "2026-10-21",
  method: "GET",
  path: "/imports/{import_id}",
  input: z.strictObject({ import_id: rowId }),
  output: ImportJob,
  permissions: ["project.read"],
  description:
    "An import: its columns and their attributes, and its plan while a draft, or once applied what each row did, who applied it, and until when it may be undone.",
});

export const applyImport = contract({
  name: "apply-import",
  group: "data",
  kind: "write",
  tier: 2,
  since: "2026-10-21",
  method: "POST",
  path: "/imports/{import_id}/apply",
  input: z.strictObject({ import_id: rowId }),
  output: ImportJob,
  permissions: ["project.write"],
  confirmation: "Import the rows as the plan says.",
  errors: ["project-archived", "import-done", "import-empty"],
  sensitive: ["irreversible"],
  description:
    "Applies an import's plan in one change, on channel import: each row creates or updates its record, and a skipped row writes nothing. It may be undone for 10 minutes; until then its records do not reach the change feed or webhooks, and the open cases of the records it changed are not evaluated again. Refused once applied or undone, and when no row would create or update a record.",
});

export const undoImport = contract({
  name: "undo-import",
  group: "data",
  kind: "write",
  tier: 2,
  since: "2026-10-21",
  method: "POST",
  path: "/imports/{import_id}/undo",
  input: z.strictObject({ import_id: rowId }),
  output: ImportJob,
  permissions: ["project.write"],
  confirmation:
    "Undo the import: archive the records it created and put back the values it changed.",
  errors: ["project-archived", "import-done", "undo-closed"],
  description:
    "Undoes an applied import as one change while its 10 minutes last: the records it created are archived, their values closed, and each value it changed is put back. A record or value someone changed since, or a record a case names now, is kept, and the answer counts them. Nothing the import did left the organization, so nothing is sent.",
});

export const importContracts = [
  createImport,
  mapImport,
  getImport,
  applyImport,
  undoImport,
] as const;
