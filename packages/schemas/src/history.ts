import { z } from "zod";
import { HistoryDetail } from "./history-detail.ts";

/**
 * A case history entry as the API returns it and the Audit package reproduces it (docs/data-model.md,
 * case_history). `requirement_id` is the Requirement's id in the Process definition.
 */
export const HistoryEntryPublic = z.object({
  id: z.string(),
  case_id: z.string(),
  sequence: z.number().int(),
  command: z.string(),
  process_version_id: z.string(),
  requirement_id: z.string().nullable(),
  decision_id: z.string().nullable(),
  attribute_value_id: z.string().nullable(),
  actor_id: z.string(),
  authority: z.string(),
  on_behalf_of_actor_id: z.string().nullable(),
  channel: z.string(),
  reason: z.string().nullable(),
  enforcement: z.string().nullable(),
  requirement_statuses_before: z.record(z.string(), z.string()),
  requirement_statuses_after: z.record(z.string(), z.string()),
  milestones_before: z.array(z.string()),
  milestones_after: z.array(z.string()),
  evidence_ids: z.array(z.string()),
  policy_version_ids: z.array(z.string()),
  xid: z.string(),
  occurred_at: z.string(),
  detail: HistoryDetail,
});
export type HistoryEntryPublic = z.infer<typeof HistoryEntryPublic>;
