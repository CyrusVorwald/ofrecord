import { z } from "zod";
import { since } from "../api-versions.ts";
import { rowId } from "../inputs.ts";
import { IMPORT_MAX_BYTES } from "../limits.ts";
import { addressParts, attributeTypeNames } from "../lists.ts";
import { page, pageInput } from "../pagination.ts";
import { contract } from "../registry.ts";
import { MAX_SLUG_LENGTH } from "../slug.ts";

/**
 * Imports (wave 7, OR-7; docs/api-surface.md, Data, Imports): a spreadsheet read into an Object's
 * Records as one job, as Attio's import is: the file is read and its columns matched to
 * Attributes, each value it cannot read reviewed in place, the plan says what each row will do, a
 * person applies it, and for a day after it may be undone as one batch, a compensating change.
 * `import-tracker` (Cases) will plan and apply through the same job.
 */

/**
 * The most cells an import writes at once, while the person waits: rows that write by the columns
 * mapped to an attribute (records-lists R3-S1), so the at-once path stays under about 2 seconds
 * whatever the file's width: measured at about 0.85 ms a value, 2,000 in 1.7 s. A larger import is applied in the background as one transaction, and
 * its importer told in their Inbox.
 */
export const IMPORT_APPLY_AT_ONCE_CELLS = 2_000;

/** The most rows and columns a file may hold; its size is `IMPORT_MAX_BYTES`. */
export const IMPORT_MAX_ROWS = 5000;
export const IMPORT_MAX_COLUMNS = 100;
/** How long an applied import may be undone as one batch: a day, as Linear's deletion lasts days. */
export const IMPORT_UNDO_MS = 24 * 60 * 60_000;
/** The most distinct values one column's review lists, those on the most rows first. */
export const IMPORT_REVIEW_VALUES = 200;

const importStatuses = ["draft", "applied", "undone"] as const;
const rowOutcomes = ["create", "update", "skip"] as const;
/**
 * What a row does whose name matches a record already there, when no unique attribute is mapped
 * (records-lists RL-5c): left out (the default), made to update that record, or made anyway.
 */
export const importOnMatch = ["skip", "update", "create"] as const;

/**
 * The mapping key of a column of record ids, a list's own export's "Record ID" (owner, 28 October):
 * it fills no attribute; it names the record a row updates.
 */
export const RECORD_ID_KEY = "@id";

/** How the plan finds the record a row updates: its Record ID, a unique attribute, or its name. */
const matchBy = ["record_id", "unique", "name"] as const;

/**
 * Why a row is skipped: a problem with its cells, the importer's choice for a name already here
 * (`on_match`), or merged into an earlier row of the file with the same new name.
 */
const skipReasons = ["problem", "chosen", "merged"] as const;

/**
 * What a column fills: an attribute's key, one part of an address, `<key>.<part>`, such as
 * `address.city` (records-lists 6.6), as Attio maps a column to "Name > Full", or `@id`, the
 * records' own ids.
 */
const mappingKey = z
  .string()
  .regex(
    new RegExp(`^(@id|[a-z][a-z0-9_-]*(\\.(${addressParts.join("|")}))?)$`),
    "Choose an attribute, or a part of an address.",
  )
  // A key, and a part's name after it.
  .max(MAX_SLUG_LENGTH + ".postal_code".length);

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
    /**
     * Whether the column fills what OfRecord matched it to by its header: an attribute's name or
     * key, or a common name for it such as "E-mail" or "Phone number" (records-lists RL-5a).
     */
    auto_mapped: since(z.boolean(), "2026-10-21"),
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
    /** Why no column may fill it; null when one may. */
    not_importable: z.string().nullable(),
    /**
     * For an address, the parts a column may fill, `<key>.<part>` with each one's name; empty for
     * any other type (records-lists 6.6).
     */
    parts: since(z.array(z.object({ key: z.string(), name: z.string() })), "2026-10-21"),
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
    /**
     * The cells of optional attributes it could not read, each at its column with why: the row
     * is imported with them left empty, not skipped for them (clarity critique, lists).
     */
    left_empty: since(z.array(z.object({ column: z.int(), message: z.string() })), "2026-10-21"),
    /** For a skipped row, whether a problem, the importer's choice, or a merge skips it; else null. */
    skip_reason: since(z.enum(skipReasons).nullable(), "2026-10-21"),
    /**
     * For a row that updates a record, the rule that found it: its Record ID, a unique value, or
     * its name; null otherwise. Rows with no Record ID go on to the other rules (review R2-N7).
     */
    matched_by: since(z.enum(matchBy).nullable(), "2026-10-21"),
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
    /**
     * The first rule a row is tried by: a Record ID column, a unique attribute, or the name; null
     * when no rule applies and every row makes a new record. A row a rule does not reach (a blank
     * Record ID) goes on to the next, so each row says its own in `matched_by` (review R2-N7).
     */
    match_by: since(z.enum(matchBy).nullable(), "2026-10-21"),
    /** What a row whose name matches a record already there does (records-lists RL-5c). */
    on_match: since(z.enum(importOnMatch), "2026-10-21"),
    /**
     * Counts every change to the mapping and the review, so `apply-import` applies the plan the
     * person saw and no other (review B2).
     */
    plan_version: since(z.int(), "2026-10-21"),
    /**
     * While no unique attribute is mapped, the rows whose name matches a record the caller reads:
     * the naming attribute, how many rows, and the first five names; null when none matches.
     */
    possible_duplicates: since(
      z.object({ attribute: z.string(), count: z.int(), names: z.array(z.string()) }).nullable(),
      "2026-10-21",
    ),
    /**
     * How many rows will be, or were, created, updated, and skipped, and how many of those
     * imported leave a value empty (`left_empty` of a row), however many rows `rows` lists.
     */
    counts: z.object({
      create: z.int(),
      update: z.int(),
      skip: z.int(),
      left_empty: since(z.int(), "2026-10-21"),
    }),
    /**
     * The first rows, then skipped rows with their problems and then imported rows that leave a
     * value empty, in the file's order, at most 200 of each; `counts.skip` and
     * `counts.left_empty` say how many there are.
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
     * When its importer pressed Import for an import of more than `IMPORT_APPLY_AT_ONCE_CELLS`
     * cells to write, which is being applied in the background; null otherwise (R2-S4).
     */
    applying_at: since(z.string().nullable(), "2026-10-21"),
    /** Why the background apply did not happen, in plain words; null otherwise. */
    apply_error: since(z.string().nullable(), "2026-10-21"),
    /**
     * When an Undo of more than `IMPORT_APPLY_AT_ONCE_CELLS` cells was pressed, which is being made
     * in the background; null otherwise (eow-c C10).
     */
    undoing_at: since(z.string().nullable(), "2026-10-21"),
    /** Why the background Undo did not happen, in plain words; null otherwise. */
    undo_error: since(z.string().nullable(), "2026-10-21"),
    /** When a draft was discarded and by whom (owner, 28 October); null while it is not. */
    discarded_at: since(z.string().nullable(), "2026-10-21"),
    discarded_by_actor_id: since(z.string().nullable(), "2026-10-21"),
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
    /**
     * The defaults its new records left out because the check refuses them, each with why and of
     * how many records, as `create-record` answers `defaults_left_out` (R3-N5); empty for a draft.
     */
    /**
     * Why a draft is too large to apply: what applying it would write against `IMPORT_MAX_CELLS`
     * (each value written once, each replaced once more, one left as it is nothing) and the rows of
     * a part a split keeps under it, as `apply-import` refuses it; null when it is not, and once applied
     * (records-lists R4-N2).
     */
    too_large: since(z.string().nullable(), "2026-10-21"),
    defaults_left_out: since(
      z.array(z.object({ attribute: z.string(), why: z.string(), records: z.int() })),
      "2026-10-21",
    ),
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
    "Reads a CSV file into an import of an object's records: the first row names the columns, each matched to the attribute of that name or a common name for it (E-mail, Phone number, City), and the plan says which rows will create a record, update one matched by a unique attribute, or be skipped and why. Nothing is written to any record until the import is applied. A file that cannot be read answers 400 at text, saying why.",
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
    /**
     * Each column's attribute key in the file's order, or `<key>.<part>` for a part of an address,
     * null for a column not imported.
     */
    mapping: z.array(mappingKey.nullable()).max(IMPORT_MAX_COLUMNS),
    /** What a row whose name matches a record already there does; absent leaves it as it is. */
    on_match: since(z.enum(importOnMatch).optional(), "2026-10-21"),
  }),
  output: ImportJob,
  permissions: ["project.write"],
  confirmation: "Match the file's columns to these attributes.",
  errors: ["project-archived", "import-done"],
  idempotent: true,
  description:
    "Sets which attribute, or part of an address, each column of an import fills, and what a row whose name matches a record already there does (on_match: skip, update, or create), and answers the plan again. Every problem with the mapping is named in one reply, each at its column (mapping.N): two columns on one attribute or part, an attribute that is archived or not of the object, a whole address, or one no column may fill. Only its importer maps it (403 for anyone else; since 2026-10-21).",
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
     * since someone changed the records it matches, answers 409 with the new one. The plan's
     * `left_empty` may come back with them, as `counts` answers it, and is not compared: a row
     * that leaves a value empty still creates or updates its record as counted.
     */
    expected: z.strictObject({
      create: z.int(),
      update: z.int(),
      skip: z.int(),
      left_empty: since(z.int().optional(), "2026-10-21"),
    }),
    /**
     * The plan version the person saw, which every caller sends, so the plan applied is the one
     * shown on every surface: a mapping or a review changed since answers 409 with the plan as it
     * is now (reviews B2, R2-N5).
     */
    plan_version: since(z.int(), "2026-10-21"),
  }),
  output: ImportJob,
  permissions: ["project.write"],
  confirmation: "Import the rows as the plan says.",
  errors: ["project-archived", "import-done", "import-empty", "import-too-large"],
  description:
    "Applies an import's plan in one change, on channel import, as update-record and create-record write: each row creates or updates its record, their events are sent and the open cases of the records it changed are evaluated again, and a skipped row writes nothing. Refused once applied or undone, and when no row would create or update a record; a plan that no longer counts as `expected`, or whose `plan_version` is not the import's own (a mapping or review changed since), answers 409 with the plan as it is now. Only its importer applies it (403 for anyone else). An import writing more values (rows that write by columns mapped) than `IMPORT_APPLY_AT_ONCE_CELLS` is applied in the background, in one transaction as its importer: the answer reads `applying_at`, the import answers the plan as Import was pressed and refuses other changes meanwhile, and the importer is told by an `import_done` notice when it is applied or why it could not be. One counting more than `IMPORT_MAX_CELLS` (300,000: each value it writes once, each value it replaces once more, a value it leaves as it is nothing; under a minute in one transaction) is refused `import-too-large`, saying how many rows each part may hold. The answer names each default its new records left out (`defaults_left_out`). It may be undone as one batch for a day.",
});

export const undoImport = contract({
  name: "undo-import",
  group: "data",
  kind: "write",
  tier: 2,
  since: "2026-10-21",
  method: "POST",
  path: "/imports/{import_id}/undo",
  input: z.strictObject({
    import_id: rowId,
    /**
     * The person confirmed it: an Undo that changes more than 15 records is refused without it
     * (`undo-unconfirmed`), saying what it would do (interaction standard FB-4; review S6).
     */
    confirm: since(z.boolean().optional(), "2026-10-21"),
  }),
  output: ImportJob,
  permissions: ["project.write"],
  confirmation:
    "Undo the import: archive the records it created and put back the values it changed.",
  errors: ["project-archived", "import-done", "undo-closed", "undo-unconfirmed"],
  description:
    "Undoes an applied import as one compensating change for a day after it: each record it created is archived (`record.archived`) and each value it changed is put back (`record.updated`, its open cases evaluated again). Its importer undoes it, or an administrator of where it lives (`project.manage`, or `org.manage` for an Organization's object); anyone else is refused 403. A record someone changed since, that a case or another record names now, or that someone commented on is kept, so is a value someone changed or cleared since, and a value that cannot be put back, such as an old value another record now holds, is kept and named in `kept.problems`; a value stored before email and phone were checked is put back as it was. One that changes more than 15 records is refused `undo-unconfirmed`, saying what it would do, unless `confirm` says the person confirmed it. An Undo writing more values than `IMPORT_APPLY_AT_ONCE_CELLS` (each record it archives by the columns mapped, and each value it puts back) is made in the background, in one transaction as whoever pressed it: the answer reads `undoing_at`, and they are told by an `import_done` notice when it is undone or why it could not be (`undo_error`).",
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
    "Chooses, while an import is a draft, what one value of a column imports as, as Attio's Review values does: a value of the column's attribute, checked as create-record checks it (400 at `value`), or `skip`, the cell left blank; with neither, the choice is cleared. Every row holding the value takes it, and the job answers with its plan again. Only its importer reviews it (403 for anyone else; since 2026-10-21).",
});

/** An import as the object's list of them shows it (records-lists RL-6). */
const ImportSummary = ImportJob.pick({
  id: true,
  project_id: true,
  file_name: true,
  status: true,
  row_count: true,
  created_at: true,
  created_by_actor_id: true,
  applied_at: true,
  applied_by_actor_id: true,
  undo_until: true,
  undone_at: true,
  undone_by_actor_id: true,
  applying_at: true,
  undoing_at: true,
})
  .extend({
    /** What it did once applied; null while a draft, which is not planned until opened. */
    counts: z.object({ create: z.int(), update: z.int(), skip: z.int() }).nullable(),
  })
  .meta({ id: "ImportSummary" });

export const listImports = contract({
  name: "list-imports",
  group: "data",
  kind: "read",
  tier: 1,
  since: "2026-10-21",
  method: "GET",
  path: "/objects/{object_id}/imports",
  input: z.strictObject({ object_id: rowId, ...pageInput }),
  output: page(ImportSummary),
  permissions: ["project.read"],
  description:
    "The imports of an object's records, newest first, as an import history lists them: drafts not discarded, those applied with what they did and until when they may be undone, and those undone. Each is listed to whoever may read it: its importer, or who may import and reads every record.",
});

export const discardImport = contract({
  name: "discard-import",
  group: "data",
  kind: "write",
  tier: 2,
  since: "2026-10-21",
  method: "POST",
  path: "/imports/{import_id}/discard",
  input: z.strictObject({ import_id: rowId }),
  output: ImportJob,
  permissions: ["project.write"],
  confirmation: "Discard the draft import.",
  errors: ["project-archived", "import-done"],
  idempotent: true,
  description:
    "Discards a draft import (owner, 28 October), its importer's own: anyone else is refused 403. It leaves the object's list of imports and may not be mapped, reviewed or applied until restored. A soft change, restored by restore-import; the worker deletes a draft discarded a day ago. Refused once applied or undone.",
});

export const restoreImport = contract({
  name: "restore-import",
  group: "data",
  kind: "write",
  tier: 2,
  since: "2026-10-21",
  method: "POST",
  path: "/imports/{import_id}/restore",
  input: z.strictObject({ import_id: rowId }),
  output: ImportJob,
  permissions: ["project.write"],
  confirmation: "Restore the discarded import.",
  errors: ["project-archived", "import-done"],
  idempotent: true,
  description:
    "Restores a discarded draft import to the object's list, as it was, by its importer alone (403 for anyone else). Restoring one not discarded changes nothing.",
});

export const importContracts = [
  listImports,
  discardImport,
  restoreImport,
  createImport,
  mapImport,
  getImport,
  applyImport,
  undoImport,
  reviewImport,
] as const;
