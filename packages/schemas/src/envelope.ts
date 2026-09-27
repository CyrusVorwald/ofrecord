import { z } from "zod";
import { actorKinds } from "./actors.ts";
import { CaseDetail } from "./contracts/cases.ts";
import { Refusal } from "./refusal.ts";
import { VerificationReport } from "./verification.ts";

/**
 * The response envelope (docs/api-surface.md, REST conventions): what every success carries beside
 * the operation's output, and the error body with the fields the service may add beside `error`.
 * Each carries its component name as its zod `id`, so OpenAPI lists it once and the web client types
 * a failure from the same definition.
 */
export const Meta = z
  .object({
    actor: z.object({ id: z.string(), kind: z.enum(actorKinds), display_name: z.string() }),
    organization_id: z.string(),
    channel: z.string(),
    request_id: z.string().nullable(),
  })
  .meta({ id: "Meta" });
export type Meta = z.infer<typeof Meta>;

export const ErrorBody = z
  .object({
    error: z.object({ code: z.string(), message: z.string(), request_id: z.string().nullable() }),
  })
  .meta({ id: "Error" });
export type ErrorBody = z.infer<typeof ErrorBody>;

/** One problem with a request's input: where, and what is wrong, in plain language. */
export const Issue = z
  .object({ path: z.array(z.union([z.string(), z.number()])), message: z.string() })
  .meta({ id: "Issue" });
export type Issue = z.infer<typeof Issue>;

/** What each field beside `error` holds: `issues` on 400, `current` on 409, `refusal` and `report` on 422. */
export const errorDetails = {
  issues: z.array(Issue).optional(),
  refusal: Refusal.optional(),
  current: CaseDetail.optional(),
  report: VerificationReport.optional(),
};
export type ErrorDetailKey = keyof typeof errorDetails;

/** 400: `issues` names each problem. */
export const InvalidError = ErrorBody.extend({ issues: errorDetails.issues }).meta({
  id: "InvalidError",
});
export type InvalidError = z.infer<typeof InvalidError>;

/** 409 on a command: `current` is the Case as it now stands, as `get-case` reads it. */
export const ConflictError = ErrorBody.extend({ current: errorDetails.current }).meta({
  id: "ConflictError",
});
export type ConflictError = z.infer<typeof ConflictError>;

/** 422 on an operation that declares refusals: `refusal` says why, `report` holds blocking findings. */
export const RefusedError = ErrorBody.extend({
  refusal: errorDetails.refusal,
  report: errorDetails.report,
}).meta({ id: "RefusedError" });
export type RefusedError = z.infer<typeof RefusedError>;

/** Any error body the API answers: `error`, and whichever details the status carries. */
export const ApiErrorBody = ErrorBody.extend(errorDetails);
export type ApiErrorBody = z.infer<typeof ApiErrorBody>;
