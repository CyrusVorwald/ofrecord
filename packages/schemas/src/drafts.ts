import { z } from "zod";
import { draftReasons, draftStatuses, permissionEffects, recordedLayers } from "./lists.ts";

/** A rule as the record names it: its layer, id, and version. */
export const RuleRef = z
  .object({
    /** The tiers and their findings, a layer's mode for the channel, or a permission rule. */
    kind: z.enum(["builtin", "mode", "rule"]),
    layer: z.enum(recordedLayers),
    id: z.string(),
    version: z.int(),
    effect: z.enum(permissionEffects),
  })
  .meta({ id: "RuleRef" });
export type RuleRef = z.infer<typeof RuleRef>;

/** The rule that let an outside client act or read by itself, and every rule that matched. */
export const PermissionBasis = z.object({ rule: RuleRef, matched: z.array(RuleRef) });

/**
 * What decided one act of the assistant or an outside client (ADR 0013, section 9; ADR 0017,
 * section 7): the effect, why when it is not to act, the rule that decided it, and every rule that
 * matched, the winner among them, as Codex keeps `matched_rules` beside its decision.
 */
export const PermissionDecision = z
  .object({
    effect: z.enum(permissionEffects),
    why: z.array(z.enum(draftReasons)),
    rule: RuleRef,
    matched: z.array(RuleRef),
  })
  .meta({ id: "PermissionDecision" });
export type PermissionDecision = z.infer<typeof PermissionDecision>;

/**
 * The answer to a write held for a person to confirm (ADR 0017, section 8; docs/api-surface.md,
 * Drafts): any write may answer with it instead of its result, from the first API version, so a
 * client written today handles both.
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
    status: z.enum(draftStatuses).meta({
      description:
        "Where the Draft stands: a retry of the same call answers the same Draft, sent, still open, stale, or discarded.",
    }),
    reason: z.string().nullable().meta({
      description: "Why the person discarded it, when they said; null otherwise.",
    }),
    result: z.unknown().optional().meta({
      description: "What sending it answered, once the person sent it.",
    }),
  }),
});
export type Drafted = z.infer<typeof Drafted>;
