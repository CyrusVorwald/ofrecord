import { z } from "zod";
import { holdScopeProblems } from "../hold-scope.ts";
import { answeredDay, answeredInstant, isoDate, named, rowId, written } from "../inputs.ts";
import { COMMENT_MAX } from "../limits.ts";
import { page, pageInput } from "../pagination.ts";
import { heldMaterialKinds, legalHoldKinds } from "../records.ts";
import { contract } from "../registry.ts";

/**
 * Legal holds (ADR 0018, section 8; docs/api-surface.md, Records). A records officer, a Member with
 * `org.records.manage`, places a hold for litigation, an audit, or a pending records request; while
 * it is in force, and for 30 days after it is released, nothing it covers can be deleted, by the
 * disposal job, a person, a redaction, or an app's refresh. Its export is the one way a records
 * officer reads private material such as Your notes, and every export is recorded before it reads.
 */

const holdId = { legal_hold_id: rowId };

/** Where a hold stands: in force, or released with deletion resuming 30 days later. */
const holdStates = ["in_force", "released"] as const;

const Named = z.object({
  id: z.string(),
  /** How the caller sees it: a case's number and title, a meeting's title, a person's name. */
  label: z.string(),
  /** False when the caller cannot read it; its label then says so. */
  readable: z.boolean(),
});

const HoldExport = z.object({
  id: z.string(),
  exported_at: answeredInstant,
  exported_by_actor_id: z.string(),
  /** How many items of each kind it read. */
  counts: z.record(z.string(), z.int()),
  file_id: z.string().nullable(),
});

export const LegalHold = z
  .object({
    id: z.string(),
    name: z.string(),
    kind: z.enum(legalHoldKinds),
    reason: z.string(),
    /** Every Case, Meeting, and person of the Organization, private notes included. */
    whole_organization: z.boolean(),
    /** Words the material must hold, matched as it is when it would go: a standing query. */
    search_terms: z.string().nullable(),
    cases: z.array(Named),
    meetings: z.array(Named),
    custodians: z.array(Named),
    /** The first and last day of the material it covers, by when it was made; null is open. */
    starts_on: answeredDay.nullable(),
    ends_on: answeredDay.nullable(),
    state: z.enum(holdStates),
    placed_at: answeredInstant,
    placed_by_actor_id: z.string(),
    released_at: answeredInstant.nullable(),
    released_by_actor_id: z.string().nullable(),
    /** When a records officer ended the 30 days of protection after release early; else null. */
    protection_ended_at: answeredInstant.nullable(),
    /** For a released hold, when what it covered may be deleted again; null while in force. */
    deletion_resumes_at: answeredInstant.nullable(),
    exports: z.array(HoldExport),
  })
  .meta({ id: "LegalHold" });
export type LegalHold = z.infer<typeof LegalHold>;

const ids = (what: string) => z.array(rowId).max(100, `Name at most 100 ${what}.`).default([]);

export const listLegalHolds = contract({
  name: "list-legal-holds",
  group: "records",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/legal-holds",
  input: z.strictObject(pageInput),
  output: page(LegalHold),
  permissions: ["org.records.manage"],
  description:
    "The organization's legal holds, newest first: what each covers, who placed and released it, and its exports.",
});

/** A case a hold can name, as the Place hold dialog offers it. */
const HoldCaseChoice = z.object({
  id: z.string(),
  project_id: z.string(),
  number: z.int(),
  title: z.string(),
});

/** A meeting a hold can name, as the Place hold dialog offers it. */
const HoldMeetingChoice = z.object({
  id: z.string(),
  project_id: z.string(),
  title: z.string(),
  starts_at: answeredInstant,
});

/**
 * What a hold can name, in one read: a read of each project's cases and meetings queued the
 * dialog's own write behind two reads for every project.
 */
export const listHoldChoices = contract({
  name: "list-hold-choices",
  group: "records",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/legal-holds/choices",
  input: z.strictObject({}),
  output: z.object({ cases: z.array(HoldCaseChoice), meetings: z.array(HoldMeetingChoice) }),
  permissions: ["org.records.manage"],
  description:
    "What a legal hold can name, in every project the caller can read, archived ones included: each project's newest 200 cases the caller reads, by number, and its newest 200 meetings the caller reads, by start.",
});

export const placeLegalHold = contract({
  name: "place-legal-hold",
  group: "records",
  kind: "write",
  tier: 2,
  method: "POST",
  status: 201,
  path: "/legal-holds",
  input: z
    .strictObject({
      name: named("name", 200),
      kind: z.enum(legalHoldKinds),
      reason: written(COMMENT_MAX, "reason").min(1, "Enter a reason."),
      case_ids: ids("cases"),
      meeting_ids: ids("meetings"),
      custodian_actor_ids: ids("people"),
      /** Every Case, Meeting, and person of the Organization, private notes included; names nothing else. */
      whole_organization: z.boolean().default(false),
      /**
       * Words the material must hold, as a web search writes them ("zebra crossing", "-draft"):
       * a standing query, so what is written later is held too; within the cases, meetings, and
       * people named, or across the Organization with none named.
       */
      search_terms: z.string().trim().min(1).max(500).optional(),
      starts_on: isoDate.nullable().optional(),
      ends_on: isoDate.nullable().optional(),
    })
    .superRefine((v, ctx) => {
      for (const p of holdScopeProblems(v))
        ctx.addIssue({ code: "custom", path: [p.path], message: p.message });
    }),
  output: LegalHold,
  permissions: ["org.records.manage"],
  confirmation: "Place the hold {name}.",
  archived: "allowed",
  description:
    "Places a legal hold over cases, meetings, people, and dates. Until it is released, nothing it covers can be deleted, and a records officer can export it.",
});

export const releaseLegalHold = contract({
  name: "release-legal-hold",
  group: "records",
  kind: "write",
  tier: 2,
  idempotent: true,
  method: "POST",
  path: "/legal-holds/{legal_hold_id}/release",
  input: z.strictObject(holdId),
  output: LegalHold,
  permissions: ["org.records.manage"],
  confirmation: "Release this hold. What it covers may be deleted again in 30 days.",
  archived: "allowed",
  description:
    "Releases a legal hold. What it covered stays undeletable for 30 more days, in case it was released by mistake.",
});

export const reactivateLegalHold = contract({
  name: "reactivate-legal-hold",
  group: "records",
  kind: "write",
  tier: 2,
  idempotent: true,
  method: "POST",
  path: "/legal-holds/{legal_hold_id}/reactivate",
  input: z.strictObject(holdId),
  output: LegalHold,
  permissions: ["org.records.manage"],
  confirmation:
    "Reactivate this hold. Nothing it covers can be deleted again until it is released.",
  archived: "allowed",
  description:
    "Puts a released hold back in force, its scope as placed, as Slack lets a released hold be activated again. A hold in force is answered as it is.",
});

export const endHoldProtection = contract({
  name: "end-hold-protection",
  group: "records",
  kind: "write",
  tier: 2,
  idempotent: true,
  method: "POST",
  path: "/legal-holds/{legal_hold_id}/end-protection",
  input: z.strictObject(holdId),
  output: LegalHold,
  permissions: ["org.records.manage"],
  errors: ["hold-in-force"],
  confirmation:
    "End this hold's protection now. What it covered can be deleted at once, by schedule or by a person.",
  archived: "allowed",
  description:
    "Ends the 30 days a released hold still protects what it covered, as Microsoft Purview lets an administrator lift its delay hold. Refused while the hold is in force; a hold whose protection already ended is answered as it is.",
});

export const exportHeldMaterial = contract({
  name: "export-held-material",
  group: "records",
  kind: "write",
  tier: 2,
  ownPagesOnly: true,
  method: "POST",
  status: 201,
  path: "/legal-holds/{legal_hold_id}/export",
  input: z.strictObject(holdId),
  output: z.object({
    export: HoldExport,
    counts: z.record(z.enum(heldMaterialKinds), z.int()),
    download_url: z.string(),
    download_url_expires_at: answeredInstant,
  }),
  permissions: ["org.records.manage"],
  errors: ["hold-released"],
  confirmation:
    "Export what this hold covers, private notes included. The export and everything it reads are recorded.",
  archived: "allowed",
  description:
    "Exports everything a hold in force covers, private notes and text not yet sent included, as a ZIP with a manifest of each item's id and SHA-256. The export is recorded before anything is read.",
});

export const holdContracts = [
  listLegalHolds,
  listHoldChoices,
  placeLegalHold,
  releaseLegalHold,
  reactivateLegalHold,
  endHoldProtection,
  exportHeldMaterial,
] as const;
