import { z } from "zod";
import { CaseDetail } from "./contracts/cases.ts";
import { HeldCheck } from "./contracts/checks.ts";
import { Channel } from "./history.ts";
import { actorKinds } from "./lists.ts";
import { Refusal } from "./refusal.ts";
import { VerificationReport } from "./verification.ts";

// The response envelope (docs/api-surface.md, REST conventions): what every success carries beside
// the operation's output, and the error body with the fields the service may add beside `error`.
// Each carries its component name as its zod `id`, so OpenAPI lists it once and the web client types
// a failure from the same definition.

/** Who is acting, as the response envelope and `whoami` name them. */
export const ActorRef = z
  .object({ id: z.string(), kind: z.enum(actorKinds), display_name: z.string() })
  .meta({ id: "ActorRef" });

export const Meta = z
  .object({
    actor: ActorRef,
    organization_id: z.string(),
    channel: Channel,
    request_id: z.string().nullable(),
    /**
     * The Organization's newest change-feed position once the operation ran (ADR 0011): for a
     * write, its own last event's, or the newest when it wrote none. A client whose feed has
     * reached it holds every change the response reflects. A replay answers the first one.
     */
    sync_id: z.string(),
  })
  .meta({ id: "Meta" });
export type Meta = z.infer<typeof Meta>;

/**
 * Every code an error body carries, a closed list (docs/api-surface.md, Errors): the service's and
 * those the API answers before an operation runs. `in_flight` is a request still running, which a
 * client asks again. `too_many_requests` (429) is a limit per person, worth the same request after
 * `Retry-After`. Exported for clients, since docs/api-surface.md names it, though no package
 * here imports it.
 * @public
 */
export const errorCodes = [
  "invalid",
  "not_signed_in",
  "forbidden",
  "not_permitted",
  "not_found",
  "method_not_allowed",
  "conflict",
  "in_flight",
  "idempotency_mismatch",
  "refused",
  "too_large",
  "unsupported_media_type",
  "too_many_requests",
  "request_failed",
  "unavailable",
  "internal",
  "unsupported_api_version",
  "api_version_retired",
] as const;
export type ErrorCode = (typeof errorCodes)[number];

export const ErrorBody = z
  .object({
    error: z.object({
      code: z.enum(errorCodes),
      message: z.string(),
      request_id: z.string().nullable(),
    }),
  })
  .meta({ id: "Error" });
export type ErrorBody = z.infer<typeof ErrorBody>;

/**
 * What kind of problem an issue is, for a program to act on beside the sentence, as Stripe's
 * `parameter_unknown`, `parameter_missing`, and `parameter_invalid_*` do: a field the request may
 * not send, one it must send and did not, or a value that is not right.
 */
const issueCodes = ["unknown_field", "missing_field", "invalid_value"] as const;
/** One problem with a request's input: where, and what is wrong, in plain language. */
export const Issue = z
  .object({
    path: z.array(z.union([z.string(), z.number()])),
    message: z.string(),
    /** Set where the contract's parse found the problem; absent on a rule the service checks. */
    code: z.enum(issueCodes).optional(),
  })
  .meta({ id: "Issue" });
export type Issue = z.infer<typeof Issue>;

/** The most `changes` a conflict lists: the latest entries after the version the client saw. */
export const CONFLICT_CHANGES_LIMIT = 5;

/**
 * What each field beside `error` holds: `issues` on 400 and on a 409 for a taken slug; `current`
 * and `changes` on a command's 409, the case as it now stands and what changed since the version
 * the client sent, addressed to the reader; `refusal` and `report` on 422, and `checks` on a
 * `check-held` 422, each Check that holds the submit; `refused_records` on a refusal of `update-records`
 * none of whose records may change, each record with why (records-lists re-check R2-S2).
 */
export const errorDetails = {
  issues: z.array(Issue).optional(),
  refusal: Refusal.optional(),
  current: CaseDetail.optional(),
  changes: z.array(z.string()).max(CONFLICT_CHANGES_LIMIT).optional(),
  report: VerificationReport.optional(),
  checks: z.array(HeldCheck).optional(),
  refused_records: z
    .array(z.object({ record_id: z.string(), message: z.string(), issues: z.array(Issue) }))
    .optional(),
};
export type ErrorDetailKey = keyof typeof errorDetails;

/** 400, and 409 for a taken slug: `issues` names each problem. */
export const InvalidError = ErrorBody.extend({ issues: errorDetails.issues }).meta({
  id: "InvalidError",
});

/**
 * 409 on a command: `current` is the Case as it now stands, as `get-case` reads it, and `changes`
 * the sentences of the entries recorded since the version the client sent, oldest first, at most
 * the latest five: "Rowan Reviewer chose Approve on Legal review."
 */
export const ConflictError = ErrorBody.extend({
  current: errorDetails.current,
  changes: errorDetails.changes,
}).meta({ id: "ConflictError" });
export type ConflictError = z.infer<typeof ConflictError>;

/**
 * 422 on an operation that declares refusals: `refusal` says why, `report` holds blocking findings,
 * and `checks` the Checks that hold a submit.
 */
export const RefusedError = ErrorBody.extend({
  refusal: errorDetails.refusal,
  report: errorDetails.report,
  checks: errorDetails.checks,
}).meta({ id: "RefusedError" });

/** Any error body the API answers: `error`, and whichever details the status carries. */
export const ApiErrorBody = ErrorBody.extend(errorDetails);
export type ApiErrorBody = z.infer<typeof ApiErrorBody>;
