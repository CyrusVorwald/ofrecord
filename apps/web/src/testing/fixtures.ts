import type { CaseDetail } from "@ofrecord/schemas";
import type { Output } from "@/lib/api";

export const CASE_ID = "0190a000-0000-7000-8000-000000000001";
export const PROJECT_ID = "0190a000-0000-7000-8000-0000000000aa";

/** A command that changed nothing beyond itself. */
export const noDifference = {
  introduced: [],
  withdrawn: [],
  needsReconfirmation: [],
  remainsValid: [],
  reopened: [],
  milestonesReached: [],
  milestonesLost: [],
  sentences: [],
  unattended: [],
};

/** A case as `get-case` answers it, the smallest the contract accepts. */
export function caseDetail(overrides: { version?: number; title?: string } = {}) {
  return {
    case: {
      id: CASE_ID,
      project_id: PROJECT_ID,
      process_id: "0190a000-0000-7000-8000-0000000000bb",
      process_version_id: "0190a000-0000-7000-8000-0000000000cc",
      record_id: "0190a000-0000-7000-8000-0000000000dd",
      intake_form_response_id: null,
      number: 4,
      version: overrides.version ?? 3,
      final_state: null,
      started_at: "2026-09-27T10:00:00.000Z",
      ended_at: null,
      created_at: "2026-09-27T10:00:00.000Z",
      external_ref: null,
      updated_at: "2026-09-27T10:00:00.000Z",
      created_by_actor_id: "0190a000-0000-7000-8000-0000000000ee",
      started_by_actor_id: "0190a000-0000-7000-8000-0000000000ee",
    },
    title: overrides.title ?? "Northwind",
    process_name: "Purchase request",
    process_version_number: 1,
    facts: [],
    values: {},
    no_one_able: [],
    evaluation: {
      requirements: [],
      stages: [],
      milestones: [],
      blockers: [],
      headline: null,
      waitingOnYou: [],
      actions: [],
    },
    assignments: [],
    evidence: [],
    decision_evidence_ids: [],
    decisions: [],
    check_advice: null,
    requirement_checks: {},
    requirement_check_notes: {},
    return_asks_setting: null,
    returned_asks: {},
    checked_for: {},
    delivery_failures: {},
    following: false,
    access_codes: [],
  } satisfies CaseDetail;
}

/** What a command answers: the case, the entry it recorded, and what changed. */
export function commandResult(
  detail: CaseDetail,
  recorded: { history_id: string | null; xid: string | null } = {
    history_id: "0190a000-0000-7000-8000-0000000000ff",
    xid: "1234",
  },
): Output<"decide"> {
  return { ...detail, ...recorded, difference: noDifference };
}

/** A JSON answer as the API sends it, with the envelope's `meta` beside the output. */
export function json(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
  /** The change-feed position the answer reflects (ADR 0011). */
  syncId = "1",
) {
  const withMeta =
    status < 400
      ? {
          ...(body as object),
          meta: {
            actor: { id: "a", kind: "member", display_name: "Ada" },
            organization_id: "o",
            channel: "web",
            request_id: "req-1",
            sync_id: syncId,
          },
        }
      : body;
  return new Response(JSON.stringify(withMeta), {
    status,
    headers: { "content-type": "application/json", "x-request-id": "req-1", ...headers },
  });
}

/** An error body as the API sends it. */
export const failure = (code: string, message: string, details: object = {}) => ({
  error: { code, message, request_id: "req-1" },
  ...details,
});
