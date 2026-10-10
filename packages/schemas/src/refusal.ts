import { z } from "zod";

/**
 * Every code a refusal carries: the engine's and the service's, each listed in the `errors` of an
 * operation that answers it (packages/service/src/registry/refusal-codes.test.ts).
 */
export const refusalCodes = [
  "already-assigned",
  "already-decided",
  "already-present",
  "attribute-in-use",
  "blocked",
  "blocking-findings",
  "case-ended",
  "check-held",
  "check-stale",
  "checks-ceiling-above-profile",
  "checks-limited",
  "checks-unavailable",
  "claim-shared",
  "close-blocked",
  "decision-superseded",
  "delegate-not-permitted",
  "document-archived",
  "evidence-already-added",
  "evidence-missing",
  "evidence-replaced",
  "evidence-target-closed",
  "evidence-unknown",
  "form-changed",
  "invalid-requirement",
  "last-administrator",
  "mandatory",
  "no-delegation",
  "no-policy-version",
  "not-a-person",
  "not-claimed",
  "not-discretionary",
  "not-eligible",
  "not-ended",
  "not-newer",
  "not-open",
  "not-permitted",
  "not-vetoed",
  "process-changed",
  "project-archived",
  "project-has-open-cases",
  "rationale-required",
  "reason-required",
  "reassign-all",
  "reassign-barred",
  "reassign-no-one",
  "reassign-not-allowed",
  "reassign-not-eligible",
  "reconfirm-not-needed",
  "record-attribute",
  "requirement-removed",
  "requirement-unnamed",
  "separation-of-duties",
  "source-changed",
  "source-missing",
  "type-not-needed",
  "unknown-attribute",
  "unknown-decision",
  "unknown-outcome",
  "unknown-requirement",
  "upload-confirmed",
  "upload-missing",
  "version-not-ready",
  "vetoed",
  "waive-blocked",
] as const;
export type RefusalCode = (typeof refusalCodes)[number];

/** Why a command was refused, in plain language (docs/api-surface.md: refusals return 422 with the reason). */
export const Refusal = z
  .object({ code: z.enum(refusalCodes), message: z.string() })
  .meta({ id: "Refusal" });
export type Refusal = z.infer<typeof Refusal>;
