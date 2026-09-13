import { z } from "zod";

/** A verification finding (docs/process-definition.md, Verification). Only `message` is shown. */
export const findingLevels = ["ok", "warning", "blocking"] as const;

export const Finding = z.object({
  code: z.string(),
  level: z.enum(findingLevels),
  message: z.string(),
  requirementIds: z.array(z.string()).optional(),
  milestoneIds: z.array(z.string()).optional(),
});
export type Finding = z.infer<typeof Finding>;

export const VerificationReport = z.object({
  findings: z.array(Finding),
  blocking: z.boolean(),
});
export type VerificationReport = z.infer<typeof VerificationReport>;
