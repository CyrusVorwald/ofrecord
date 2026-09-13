import { z } from "zod";

/** Phase 1 Process definition schema. Fields marked Phase 2 or 3 in docs/process-definition.md are absent. */
export const ProcessDefinition = z.object({
  schemaVersion: z.literal(2),
  name: z.string().min(1),
  description: z.string().optional(),
  intake: z.string().min(1),
  requirements: z.array(z.unknown()),
  stages: z.array(z.unknown()).optional(),
  milestones: z.array(z.unknown()),
});

export type ProcessDefinition = z.infer<typeof ProcessDefinition>;
