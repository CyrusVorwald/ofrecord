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
    /** "No one is currently able to act on Insurance check.", apart from `sentences` so it stands out; absent from a migration recorded before it was kept. */
    unattended: z.array(z.string()).optional(),
  })
  .meta({ id: "Difference" });
export type Difference = z.infer<typeof Difference>;
