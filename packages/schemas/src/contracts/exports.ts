import { z } from "zod";
import { rowId } from "../inputs.ts";
import { page, pageInput } from "../pagination.ts";
import { contract } from "../registry.ts";

/** What an export holds: the whole organization, or the audit log as filtered (wave 7). */
export const exportKinds = ["organization", "audit_log"] as const;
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
  permissions: ["org.audit.read"],
  description:
    "One export: who asked for it and when, how it stands, and its file's size and SHA-256.",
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
  permissions: ["org.audit.read"],
  errors: ["export-not-ready"],
  archived: "allowed",
  description:
    "A link to an export's file, valid five minutes, for the person who asked for it while it is ready. Each download is recorded in the audit log.",
});

export const exportContracts = [
  exportOrganization,
  listExports,
  getExport,
  downloadExport,
] as const;
