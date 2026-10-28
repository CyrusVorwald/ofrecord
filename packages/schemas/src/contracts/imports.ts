import { z } from "zod";
import { rowId, slug } from "../inputs.ts";
import { IMPORT_MAX_BYTES } from "../limits.ts";
import { attributeTypeNames } from "../lists.ts";
import { contract } from "../registry.ts";

/**
 * Imports (wave 7, OR-7; docs/api-surface.md, Data, Imports): a spreadsheet read into an Object's
 * Records as one job, as Attio's import is: the file is read and its columns matched to
 * Attributes, each value it cannot read reviewed in place, the plan says what each row will do, a
 * person applies it, and for a day after it may be undone as one batch, a compensating change.
 * `import-tracker` (Cases) will plan and apply through the same job.
 */

/** The most rows and columns a file may hold; its size is `IMPORT_MAX_BYTES`. */
export const IMPORT_MAX_ROWS = 5000;
export const IMPORT_MAX_COLUMNS = 100;
/** How long an applied import may be undone as one batch: a day, as Linear's deletion lasts days. */
export const IMPORT_UNDO_MS = 24 * 60 * 60_000;
/** The most distinct values one column's review lists, those on the most rows first. */
export const IMPORT_REVIEW_VALUES = 200;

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
    /**
     * For a column not imported headed "<Attribute> currency", the key of the currency Attribute
     * whose amounts it gives their code, as a list's export writes them (re-check R3-N3); else null.
     */
    currency_of: z.string().nullable(),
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

/**
 * One distinct value of a column the review lists (Attio's Review values): how many rows hold it,
 * what it reads as or why it cannot, and the person's own choice for it, which every row holding
 * it takes.
 */
const ImportValue = z
  .object({
    column: z.int(),
    raw: z.string(),
    rows: z.int(),
    /** What the cell reads as, as text, or null where it cannot be read. */
    reads_as: z.string().nullable(),
    problem: z.string().nullable(),
    /** The person's choice: a value of the attribute, or `skip`, the cell left blank. */
    override: z
      .union([z.object({ value: z.unknown() }), z.object({ skip: z.literal(true) })])
      .nullable(),
  })
  .meta({ id: "ImportValue" });

/** A row of the file and what the import does or did with it. */
const ImportRow = z
  .object({
    /** Its row in the spreadsheet: the header is row 1, so the first row imported is row 2. */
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
    /**
     * The first rows, then skipped rows with their problems, in the file's order, at most 200 of
     * them; `counts.skip` says how many there are.
     */
    rows: z.array(ImportRow),
    /**
     * While a draft, the values of each column that a lookup reads (a choice, a record, a person,
     * a date) or that cannot be read, each column's most common first, at most 200 a column, the
     * unreadable first; with the number of distinct values each column has.
     */
    values: z.array(ImportValue),
    value_totals: z.array(z.object({ column: z.int(), distinct: z.int() })),
    created_at: z.string(),
    created_by_actor_id: z.string(),
    applied_at: z.string().nullable(),
    applied_by_actor_id: z.string().nullable(),
    /** Until when it may be undone as one batch. */
    undo_until: z.string().nullable(),
    undone_at: z.string().nullable(),
    undone_by_actor_id: z.string().nullable(),
    /**
     * What an Undo kept: records someone changed since or that something names now, values
     * someone changed since, and each value it could not put back, with why.
     */
    kept: z
      .object({
        records: z.int(),
        values: z.int(),
        problems: z.array(
          z.object({ record_id: z.string(), attribute: z.string(), message: z.string() }),
        ),
      })
      .nullable(),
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
    /** The file's text, CSV with a header row, decoded by the browser from its encoding. */
    text: z
      .string()
      .refine(
        (text) => new TextEncoder().encode(text).length <= IMPORT_MAX_BYTES,
        "A file to import is at most 2 MB. Split it and import each part.",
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
  input: z.strictObject({
    import_id: rowId,
    /**
     * How many rows the plan the person saw creates, updates, and skips: a plan that differs now,
     * since someone changed the records it matches, answers 409 with the new one.
     */
    expected: z.strictObject({ create: z.int(), update: z.int(), skip: z.int() }),
  }),
  output: ImportJob,
  permissions: ["project.write"],
  confirmation: "Import the rows as the plan says.",
  errors: ["project-archived", "import-done", "import-empty"],
  description:
    "Applies an import's plan in one change, on channel import, as update-record and create-record write: each row creates or updates its record, their events are sent and the open cases of the records it changed are evaluated again, and a skipped row writes nothing. Refused once applied or undone, and when no row would create or update a record; a plan that no longer counts as `expected` answers 409 with the plan as it is now. It may be undone as one batch for a day.",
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
    "Undoes an applied import as one compensating change for a day after it: each record it created is archived (`record.archived`) and each value it changed is put back (`record.updated`, its open cases evaluated again). A record someone changed since or that a case or another record names now is kept, so is a value someone changed or cleared since, and a value that cannot be put back, such as an old value another record now holds, is kept and named in `kept.problems`.",
});

export const reviewImport = contract({
  name: "review-import",
  group: "data",
  kind: "write",
  tier: 2,
  since: "2026-10-21",
  method: "POST",
  path: "/imports/{import_id}/values",
  input: z.strictObject({
    import_id: rowId,
    column: z.int().min(0),
    /** The cell as the file holds it, trimmed: every row holding it takes the choice. */
    raw: z.string().max(10_000),
    /** The value it imports as, in the shape `create-record` takes; absent or null clears the choice. */
    value: z.unknown().optional(),
    /** The cell imports as blank. */
    skip: z.boolean().optional(),
  }),
  output: ImportJob,
  permissions: ["project.write"],
  confirmation: "Import every cell holding this value as chosen.",
  errors: ["project-archived", "import-done"],
  idempotent: true,
  description:
    "Chooses, while an import is a draft, what one value of a column imports as, as Attio's Review values does: a value of the column's attribute, checked as create-record checks it (400 at `value`), or `skip`, the cell left blank; with neither, the choice is cleared. Every row holding the value takes it, and the job answers with its plan again.",
});

export const importContracts = [
  createImport,
  mapImport,
  getImport,
  applyImport,
  undoImport,
  reviewImport,
] as const;
