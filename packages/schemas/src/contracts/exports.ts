import { z } from "zod";
import { attributeKey } from "../case-query.ts";
import { rowId } from "../inputs.ts";
import {
  LIST_EXPORT_MAX_PICKED,
  LIST_EXPORT_MAX_ROWS,
  LIST_EXPORT_SYNC_ROWS,
  LIST_EXPORTS_PER_MINUTE,
} from "../limits.ts";
import { page, pageInput } from "../pagination.ts";
import { contract } from "../registry.ts";
import { listCases } from "./cases.ts";
import { listRecords } from "./data.ts";

/**
 * What an export holds: the whole organization, the audit log as filtered, or a case list or a
 * records list too long to answer at once (wave 7, RL-1), built in the background as its requester.
 */
export const exportKinds = ["organization", "audit_log", "case_list", "record_list"] as const;
/** The kinds a person exports from a list they read, which they read and download themselves. */
export const listExportKinds = ["case_list", "record_list"] as const;
export type ExportKind = (typeof exportKinds)[number];

/**
 * Where an export stands: asked for, its audit packages being generated, ready to download until it
 * expires, failed with the reason, or expired, when its file is gone.
 */
export const exportStatuses = ["queued", "building", "ready", "failed", "expired"] as const;
export type ExportStatus = (typeof exportStatuses)[number];

/** How long a ready export can be downloaded, as GitHub keeps an export's link for seven days. */
export const EXPORT_DAYS = 7;

/** The largest organization export, as its file. */
export const MAX_EXPORT_BYTES = 1024 * 1024 * 1024;
export const EXPORT_LIMIT_TEXT = "1 GB";

/**
 * One export (wave 7, SET-X6 and SA-3): who asked for what and when, how it stands, and, once ready,
 * its file's size and SHA-256. Each organization export lists what it left out and why, such as a
 * project its requester may not read whole.
 */
export const ExportRow = z
  .object({
    id: z.string(),
    kind: z.enum(exportKinds),
    /** The audit log's filters, as `export-audit-log` took them; the organization export's options. */
    filters: z.record(z.string(), z.unknown()),
    status: z.enum(exportStatuses),
    failure_reason: z.string().nullable(),
    /** What the export holds as of: when it was asked for. */
    as_of: z.string(),
    /** How many of each thing it holds once ready: events, cases, packages, members, and more. */
    counts: z.record(z.string(), z.int()),
    /** What it left out, each with why. */
    left_out: z.array(z.object({ what: z.string(), why: z.string() })),
    size_bytes: z.int().nullable(),
    sha256: z.string().nullable(),
    ready_at: z.string().nullable(),
    /** When the download stops working and the file is removed. */
    expires_at: z.string().nullable(),
    requested_by_actor_id: z.string(),
    created_at: z.string(),
    /** The file's name once built: a list export's is its project, its list, and the day. */
    filename: z.string().nullable(),
  })
  .meta({ id: "ExportRow" });

/**
 * The whole organization as one ZIP (wave 7, SET-X6; DECISIONS.md, the organization export): every
 * project's cases as audit packages, its members, roles, definitions, records, legal holds, and
 * audit log, built in the background and linked by email, as GitHub, Slack, and Linear export a
 * workspace. Recorded before anything is read, and never undone; there is no delete beside it.
 */
export const exportOrganization = contract({
  name: "export-organization",
  group: "audit",
  kind: "write",
  tier: 2,
  since: "2026-10-21",
  method: "POST",
  status: 202,
  // Everything the organization holds leaves OfRecord in it.
  sensitive: ["outside"],
  path: "/exports/organization",
  input: z.strictObject({
    /** Whether the files cited as evidence go in each audit package (default true), within its limit. */
    include_file_content: z.boolean().optional(),
  }),
  output: ExportRow,
  permissions: ["org.manage", "org.audit.read"],
  errors: ["export-in-progress"],
  archived: "allowed",
  confirmation:
    "Export everything the organization holds. It is built in the background, you are emailed a link, and the export is recorded.",
  description:
    "Asks for the whole organization as a ZIP: every project's cases as audit packages, the members, roles, definitions, records, legal holds, and audit log, each only where the requester reads it. Built in the background; the requester is emailed when it is ready, and it can be downloaded for 7 days. One at a time.",
});

export const listExports = contract({
  name: "list-exports",
  group: "audit",
  kind: "read",
  tier: 1,
  since: "2026-10-21",
  method: "GET",
  path: "/exports",
  input: z.strictObject(pageInput),
  output: page(ExportRow),
  permissions: ["org.audit.read"],
  description:
    "The organization's exports, newest first: who asked for each and when, how it stands, and its file's size and SHA-256.",
});

export const getExport = contract({
  name: "get-export",
  group: "audit",
  kind: "read",
  tier: 1,
  since: "2026-10-21",
  method: "GET",
  path: "/exports/{export_id}",
  input: z.strictObject({ export_id: rowId }),
  output: ExportRow,
  // An auditor reads any; a list export's requester reads their own while they read where it was
  // made (wave 7, RL-1), which the handler checks.
  permissions: [],
  forbidden:
    "The export is in the organization but is neither a list export the caller asked for nor read with org.audit.read.",
  description:
    "One export: who asked for it and when, how it stands, and its file's size and SHA-256. Read by whoever holds org.audit.read, and a case list's or a records list's export also by the person who asked for it while they still read where it was made; anyone else is told they cannot open it.",
});

/**
 * A download of an export by the person who asked for it, while it is ready: recorded in the audit
 * log before the link is answered, as DocuSign records each download of its record.
 */
export const downloadExport = contract({
  name: "download-export",
  group: "audit",
  kind: "write",
  tier: 1,
  since: "2026-10-21",
  ownPagesOnly: true,
  method: "POST",
  path: "/exports/{export_id}/download",
  input: z.strictObject({ export_id: rowId }),
  output: z
    .object({
      /** A signed link to the file, valid five minutes. */
      download_url: z.string(),
      download_url_expires_at: z.string(),
    })
    .meta({ id: "ExportDownload" }),
  // The requester alone, an auditor for the organization's and the audit log's, and anyone for
  // their own list export while they still read where it was made (wave 7, RL-1).
  permissions: [],
  errors: ["export-not-ready"],
  archived: "allowed",
  description:
    "A link to an export's file, valid five minutes, for the person who asked for it while it is ready: for an organization or audit log export while they hold org.audit.read, for a list export while they still read every project whose rows its file holds, and for a case list read whole, every case of it. Each download is recorded in the audit log.",
});

export {
  LIST_EXPORT_MAX_PICKED,
  LIST_EXPORT_MAX_ROWS,
  LIST_EXPORT_SYNC_ROWS,
  LIST_EXPORTS_PER_MINUTE,
} from "../limits.ts";

/** What a selection too large to send is told, in the noun of what it selects. */
const picked = (noun: string) =>
  z
    .array(rowId)
    .min(1)
    .max(LIST_EXPORT_MAX_PICKED, {
      error: `Pick at most ${LIST_EXPORT_MAX_PICKED.toLocaleString("en-US")} ${noun} to export, or export the whole list.`,
    })
    .optional();

/**
 * A list's export as answered: the file at once, when the list is short, or the export the
 * background builds, which its requester downloads once it is ready.
 */
const ListExport = z
  .discriminatedUnion("delivery", [
    z.object({
      delivery: z.literal("file"),
      /** The file's name: the project's slug, the View's or the list's name, and the UTC day. */
      filename: z.string(),
      /** The header row, then one row per case or record, in the list's order, UTF-8 with a BOM. */
      csv: z.string(),
      count: z.int(),
      /**
       * What the file leaves out, each with why: a records list's rows of a project the caller may
       * not export from (review S2), as an export's `left_out` names them.
       */
      left_out: z.array(z.object({ what: z.string(), why: z.string() })),
    }),
    z.object({ delivery: z.literal("background"), export: ExportRow, count: z.int() }),
  ])
  .meta({ id: "ListExport" });

/** The list's own input, less its paging: an export reads the whole list the reader sees. */
const unpaged = { cursor: true, limit: true } as const;

/** The View's name, which names the file; the list's own name when none. */
const listName = z.string().trim().min(1).max(200).optional();

/** What both list exports share: their answer, who may, and what refuses them. */
const listExport = {
  output: ListExport,
  // Exporting is a permission of its own, which every Role that reads holds until an administrator
  // takes it away (owner, 27 October); a records list's is checked in each project its rows are of.
  permissions: ["project.read", "project.export"],
  errors: ["export-too-large", "export-in-progress"],
  archived: "allowed",
} as const;

/** How the two list exports answer, said once in each description. */
const delivered = `Up to ${LIST_EXPORT_SYNC_ROWS.toLocaleString("en-US")} rows it answers the file at once (delivery file); a longer list or selection, up to ${LIST_EXPORT_MAX_ROWS.toLocaleString("en-US")}, becomes an export built in the background as the caller, as the list stands when it is built, whose export.ready audit event names that instant and the file's count (delivery background), which get-export and download-export serve them while they still read every project whose rows it holds, one at a time per person (export-in-progress); one not built within two hours is failed and they are told. Past ${LIST_EXPORT_MAX_ROWS.toLocaleString("en-US")} it is refused before anything is recorded (export-too-large), never cut short. Recorded in the audit log with the count, the filters, the columns, and how it was delivered. At most ${LIST_EXPORTS_PER_MINUTE} a minute per person; more answer 503.`;

/**
 * The case list as CSV (wave 7, RL-1), as Attio's "Export view as CSV" and Linear's Export CSV: the
 * cases `list-cases` answers for the same filters, search, instant, and order, read under the
 * caller's own access, one row each, or only the cases selected. Short lists are
 * answered at once, longer ones built in the background; recorded in the audit log, never undone.
 */
export const exportCases = contract({
  name: "export-cases",
  group: "cases",
  kind: "write",
  tier: 2,
  since: "2026-10-21",
  method: "POST",
  // The cases' titles, parties, and values leave OfRecord in the file.
  sensitive: ["outside"],
  path: "/projects/{project_id}/case-export",
  input: listCases.input.omit(unpaged).extend({
    list_name: listName,
    /** The cases selected, when the reader exports a selection, as Linear's export takes it. */
    case_ids: picked("cases"),
  }),
  ...listExport,
  confirmation: "Export the cases as CSV.",
  description: `The cases list-cases answers for the same filters, search, instant, and order, or only those of case_ids among them, as CSV: each case's number, title, process, state, active stages, the open steps with whom each waits on and when it is due, the soonest due day, whether it is overdue, when it started and last changed, and the Attribute columns asked for, a number as its numeral and a date as its day. Only cases and values the caller can read. ${delivered}`,
});

/**
 * An object's records list as CSV (wave 7, RL-1): the records `list-records` answers for the same
 * filter, search, instant, and order, or only those selected, read under the caller's own access,
 * each with its name and the Attribute columns asked for.
 */
export const exportRecords = contract({
  name: "export-records",
  group: "data",
  kind: "write",
  tier: 2,
  since: "2026-10-21",
  method: "POST",
  sensitive: ["outside"],
  path: "/record-export",
  input: listRecords.input.omit({ ...unpaged, cases: true }).extend({
    /** The Attributes shown as columns, by key, in the table's order. */
    columns: z.array(attributeKey).max(100).optional(),
    list_name: listName,
    /** The records selected, when the reader exports a selection. */
    record_ids: picked("records"),
  }),
  ...listExport,
  confirmation: "Export the records as CSV.",
  description: `The records list-records answers for the same filter, search, instant, and order, or only those of record_ids among them, as CSV: each record's name, then the Attribute columns asked for, a number as its numeral and a date as its day, then when it was made. Only records and values the caller can read; columns only of the object listed. ${delivered}`,
});

export const exportContracts = [
  exportCases,
  exportRecords,
  exportOrganization,
  listExports,
  getExport,
  downloadExport,
] as const;
