import { z } from "zod";
import { findingCodes } from "./lists.ts";

const findingLevels = ["ok", "warning", "blocking"] as const;

/**
 * A verification finding (docs/process-definition.md, Verification). Only `message` is shown to a
 * person; code, level and the ids route the finding to its part.
 */
export const Finding = z
  .object({
    code: z.enum(findingCodes),
    level: z.enum(findingLevels),
    message: z.string(),
    requirementIds: z.array(z.string()).optional(),
    milestoneIds: z.array(z.string()).optional(),
    checkIds: z.array(z.string()).optional(),
    /** A Freeze's finding: the references that do not resolve or whose quote changed, and their blocks. */
    referenceIds: z.array(z.string()).optional(),
    blockIds: z.array(z.string()).optional(),
  })
  .meta({ id: "Finding" });
export type Finding = z.infer<typeof Finding>;

export const VerificationReport = z
  .object({
    findings: z.array(Finding),
    blocking: z.boolean(),
  })
  .meta({ id: "VerificationReport" });
export type VerificationReport = z.infer<typeof VerificationReport>;

const sentenceById = z.record(z.string(), z.string());

/** One sentence for each part of a definition, by its id, as the engine renders it; rule tables where it has some. */
export const DefinitionSentences = z
  .object({
    requirements: sentenceById,
    stages: sentenceById,
    milestones: sentenceById,
    tables: sentenceById.optional(),
  })
  .meta({ id: "DefinitionSentences" });
export type DefinitionSentences = z.infer<typeof DefinitionSentences>;
