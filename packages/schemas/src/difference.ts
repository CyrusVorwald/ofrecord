import { z } from "zod";
import { finalStates } from "./evaluation.ts";

/** What a command changes, before it runs (docs/case-model.md, Commands). Ids and names in the lists; sentences for people. */
export const Difference = z
  .object({
    introduced: z.array(z.string()),
    withdrawn: z.array(z.string()),
    needsReconfirmation: z.array(z.string()),
    remainsValid: z.array(z.string()),
    reopened: z.array(z.string()),
    milestonesReached: z.array(z.string()),
    milestonesLost: z.array(z.string()),
    ended: z.enum(finalStates).optional(),
    sentences: z.array(z.string()),
  })
  .meta({ id: "Difference" });
export type Difference = z.infer<typeof Difference>;
