import { z } from "zod";
import { authorityEnum, identificationMethodEnum } from "./actors.ts";
import { HistoryDetail } from "./history-detail.ts";
import { answeredInstant } from "./inputs.ts";
import { channels, checkOverrideReasonKinds, requirementStatuses } from "./lists.ts";
import { enforcements } from "./process-definition.ts";

/**
 * `case_history.command`: the registry's command names spelled with underscores (docs/data-model.md),
 * including the Phase 2 ones the table already accepts. The db package keeps its own copy for the
 * column's check, since it imports no workspace package.
 */
export const historyCommands = [
  "start_case",
  "decide",
  "reconfirm",
  "add_evidence",
  "set_fact",
  "reevaluate",
  "add_requirement",
  "remove_requirement",
  "waive_requirement",
  "override_veto",
  "reassign",
  "reopen_requirement",
  "close_case",
  "reopen_case",
  "migrate_case",
  "remind",
] as const;
export type HistoryCommand = (typeof historyCommands)[number];

/**
 * Where a change came from: one of `channels`, `mcp:<client>` for a call through MCP, or
 * `app:<slug>` for an App acting as itself through its Installation (ADR 0014, section 1).
 */
/** An MCP client's channel, `mcp:<client>`, as an allowed client and a connection name theirs. */
export const McpChannel = z.templateLiteral(["mcp:", z.string()]);
export const Channel = z
  .union([z.enum(channels), McpChannel, z.templateLiteral(["app:", z.string()])])
  .meta({ id: "Channel" });
export type Channel = z.infer<typeof Channel>;

/**
 * Which model wrote something (quality schemas A-14): the adapter that called it, as its
 * `describe()` names it, and the model's name and version, as OpenTelemetry's GenAI conventions name
 * the model on every span. Every answer a model wrote carries it whole, or null where no model was
 * called.
 */
export const ModelStamp = z
  .object({ adapter: z.string(), name: z.string(), version: z.string() })
  .meta({ id: "ModelStamp" });
export type ModelStamp = z.infer<typeof ModelStamp>;

/**
 * One item of `case_history.check_overrides` (A; docs/data-model.md): the run a submit went past,
 * its Check, and the reason kind and text a person gave.
 */
export const StoredCheckOverride = z.object({
  check_run_id: z.string(),
  check_id: z.string(),
  reason_kind: z.enum(checkOverrideReasonKinds),
  reason: z.string().nullable(),
});
export type StoredCheckOverride = z.infer<typeof StoredCheckOverride>;

/**
 * A case history entry as the API returns it and the Audit package reproduces it, less its sentence,
 * which the package prints in its timeline (docs/data-model.md, case_history). `requirement_id` is the Requirement's id in the Process definition. The three name
 * fields are read from the version in force at the entry (docs/audit-package.md, JSON), so an id
 * never appears without its name beside it.
 */
export const HistoryEntryPublic = z
  .object({
    id: z.string(),
    case_id: z.string(),
    sequence: z.int(),
    command: z.enum(historyCommands),
    process_version_id: z.string(),
    requirement_id: z.string().nullable(),
    /** The Requirement's name as the version in force at the entry named it. */
    requirement_name: z.string().nullable(),
    decision_id: z.string().nullable(),
    attribute_value_id: z.string().nullable(),
    actor_id: z.string(),
    authority: authorityEnum,
    /**
     * Whom the Actor acted for, read with `command`: on `decide` and `reconfirm`, the delegator a
     * delegate decided for (`authority` `delegation`, 2); on `start_case`, the Member an App filed
     * the Case for (`requested_for`, wave 7), its starter. Null when they acted for themselves.
     */
    on_behalf_of_actor_id: z.string().nullable(),
    channel: Channel,
    /**
     * The connected client's name for an entry recorded through one (`mcp:<client>` or
     * `api:<client>`), as the Organization's list names it now, revoked or not; null for any other
     * channel, and for a client the list does not hold.
     */
    client_name: z.string().nullable(),
    reason: z.string().nullable(),
    enforcement: z.enum(enforcements).nullable(),
    requirement_statuses_before: z.record(z.string(), z.enum(requirementStatuses)),
    requirement_statuses_after: z.record(z.string(), z.enum(requirementStatuses)),
    milestones_before: z.array(z.string()),
    milestones_after: z.array(z.string()),
    /** Names of the Requirements someone could act on after the entry, sorted by code unit. */
    open_requirements_after: z.array(z.string()),
    /** Names of `milestones_after`, in the same order. */
    milestone_names_after: z.array(z.string()),
    evidence_ids: z.array(z.string()),
    policy_version_ids: z.array(z.string()),
    xid: z.string(),
    occurred_at: answeredInstant,
    /**
     * How the person who recorded the entry's Decision was identified, and the sign-in issuer it
     * rests on (docs/security.md, Identification at decision); null for an entry with no Decision.
     */
    identification: z
      .object({ method: identificationMethodEnum, provider: z.string().nullable() })
      .nullable(),
    detail: HistoryDetail,
    /**
     * The runs the entry's submit rested on, and the reasons given to submit past them (A);
     * `get-case-history` always sends both, and an Audit package whose case has no runs leaves
     * them out, so it keeps its bytes.
     */
    check_run_ids: z.array(z.string()).optional(),
    check_overrides: z.array(StoredCheckOverride).optional(),
    /**
     * What happened, as a person reads it: "Rowan Reviewer chose Approve on Legal review." The
     * instant is `occurred_at`. A read made for a caller calls them "you"; the event payload and a
     * read as of an instant name everyone.
     */
    sentence: z.string(),
  })
  .meta({ id: "HistoryEntryPublic" });
export type HistoryEntryPublic = z.infer<typeof HistoryEntryPublic>;
