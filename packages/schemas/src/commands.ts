import { z } from "zod";
import { rowId } from "./inputs.ts";
import { ProcessDefinition, Requirement } from "./process-definition.ts";

/** Request bodies for the Phase 1 commands (docs/api-surface.md). Field names are the wire names. */
export const evidenceKinds = ["document", "form_response"] as const;
export type EvidenceKind = (typeof evidenceKinds)[number];

const reason = z.string().min(1);
const evidenceIds = z.array(rowId).optional();

/** A Record id or inline values; an intake response id or inline intake values (docs/api-surface.md). */
export const StartCase = z.object({
  process_id: rowId,
  record_id: rowId.optional(),
  values: z.record(z.string(), z.unknown()).optional(),
  intake_form_response_id: rowId.optional(),
  intake_values: z.record(z.string(), z.unknown()).optional(),
});

export const Decide = z.object({
  requirement_id: z.string(),
  outcome: z.string(),
  rationale: z.string().optional(),
  evidence_ids: evidenceIds,
  expected_version: z.number().int().optional(),
});

export const Reconfirm = z.object({
  decision_id: rowId,
  expected_version: z.number().int().optional(),
});

export const AddEvidence = z.object({
  kind: z.enum(evidenceKinds),
  document_version_id: rowId.optional(),
  form_response_id: rowId.optional(),
  requirement_id: z.string().optional(),
  role: z.string().optional(),
});

export const SetFact = z.object({
  attribute: z.string(),
  value: z.unknown(),
});

export const AddRequirement = z.object({
  requirement_id: z.string().optional(),
  requirement: Requirement.optional(),
  reason,
});

export const RemoveRequirement = z.object({ requirement_id: z.string(), reason });
export const WaiveRequirement = z.object({
  requirement_id: z.string(),
  reason,
  expected_version: z.number().int().optional(),
});
export const Reassign = z.object({
  requirement_id: z.string(),
  assignee_actor_ids: z.array(rowId).nullable(),
});
export const ReopenRequirement = z.object({ requirement_id: z.string(), reason });
export const CloseCase = z.object({ reason });
export const MigrateCase = z.object({ process_version_id: rowId });

export const commandBodies = {
  "start-case": StartCase,
  decide: Decide,
  reconfirm: Reconfirm,
  "add-evidence": AddEvidence,
  "set-fact": SetFact,
  "add-requirement": AddRequirement,
  "remove-requirement": RemoveRequirement,
  "waive-requirement": WaiveRequirement,
  reassign: Reassign,
  "reopen-requirement": ReopenRequirement,
  "close-case": CloseCase,
  "migrate-case": MigrateCase,
} as const;

export const CheckProcess = z.object({ definition: ProcessDefinition });
