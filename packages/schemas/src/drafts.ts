import { z } from "zod";

/**
 * Why a write was held as a Draft (DECISIONS.md, Values the ADRs rely on): the sensitivity finding
 * or tier that drafted an assistant's or an outside client's write (ADR 0013, section 3), or the
 * step that drafted an Agent's act (ADR 0017, section 3).
 */
const draftReasons = [
  "outside",
  "access",
  "removes",
  "text",
  "irreversible",
  "command",
  "judgement",
  "outside_text_read",
  "envelope",
  "permission",
  "held_outcome",
  "agent_value",
  "pre_act_check",
  "judge_escalated",
  "judge_unavailable",
] as const;
export type DraftReason = (typeof draftReasons)[number];

/**
 * The answer to a write held for a person to confirm (ADR 0017, section 8; docs/api-surface.md,
 * Drafts): any write may answer with it instead of its result, from the first API version, so a
 * client written today handles both. Nothing answers it until Drafts are built.
 */
export const Drafted = z.object({
  draft: z.object({
    id: z.string().meta({ description: "The Draft's id." }),
    operation: z.string().meta({ description: "The registry operation the Draft would run." }),
    confirmation: z
      .string()
      .meta({ description: "The registry's confirmation text, the words the person confirms." }),
    changes: z
      .array(z.string())
      .meta({ description: "What sending it would change, in the engine's sentences." }),
    why: z
      .array(z.enum(draftReasons))
      .meta({ description: "Why it was held for a person rather than run." }),
    url: z.string().meta({ description: "Where the person reviews and sends it in OfRecord." }),
  }),
});
export type Drafted = z.infer<typeof Drafted>;
