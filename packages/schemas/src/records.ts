import { z } from "zod";

/**
 * Retention classes and legal holds (ADR 0018, section 8; docs/process-definition.md, Retention).
 *
 * A retention class says what kind of material something is and how long it is kept, citing the
 * records schedule that allows it: the National Archives' General Records Schedules (GRS), the
 * federal records rules in 36 CFR 1222, or the agency's own schedule. A legal hold stops every way
 * material it covers could be deleted until it is released.
 */

/**
 * Every class, in the order the product lists them. `case_file` is the Case's own record: minutes,
 * an added transcript, a frozen page, attached context. `lead` is a search result, never stored.
 */
export const retentionClasses = [
  "case_file",
  "intermediary_transcript",
  "personal_notes",
  "brief",
  "page_revision",
  "context_item",
  "lead",
] as const;
export type RetentionClass = (typeof retentionClasses)[number];

/** How material of a class is kept, by default. `days` counts from the class's starting event. */
export interface RetentionDefault {
  /** What the class holds, in the product's words. */
  holds: string;
  /** How long it is kept, in the product's words. */
  keep: string;
  /** The schedule that allows it. */
  citation: string;
  /** The days a timed disposal waits, for the classes the disposal job removes; else null. */
  days: number | null;
}

/**
 * The defaults (DECISIONS.md, ADR 0018 group). An unadded transcript is intermediary: made to
 * produce the minutes, so it goes once they are sent, or 30 days after the meeting with none (GRS
 * 5.2, item 020). Your notes are not a record while they are kept for the writer's own
 * recollection and not circulated (36 CFR 1222.20(b)); they go 30 days after the writer deletes
 * them. Working files are records once circulated or relied on (36 CFR 1222.12(c)), so page
 * revisions and a sent brief follow the Case.
 */
export const retentionDefaults: Record<RetentionClass, RetentionDefault> = {
  case_file: {
    holds: "Minutes, added transcripts and notes, frozen pages, and attached context",
    keep: "As long as the case",
    citation: "The agency's own schedule for the case file",
    days: null,
  },
  intermediary_transcript: {
    holds: "A transcript not added to the case",
    keep: "Until the minutes are sent, or 30 days after the meeting with none",
    citation: "GRS 5.2, item 020 (intermediary records)",
    days: 30,
  },
  personal_notes: {
    holds: "Your notes, not added to the case",
    keep: "Until the writer deletes them, then 30 days",
    citation: "36 CFR 1222.20(b) (notes for one's own use are not records)",
    days: 30,
  },
  brief: {
    holds: "A case brief",
    keep: "Its writer's until sent; once sent, as long as the case",
    citation: "GRS 5.2, item 020 (intermediary records)",
    days: null,
  },
  page_revision: {
    holds: "A page's revisions before it is frozen",
    keep: "As long as the case, so the frozen version's history can be checked",
    citation: "36 CFR 1222.12(c) (working files)",
    days: null,
  },
  context_item: {
    holds: "Mail, messages, and files linked from other apps",
    keep: "As long as the case; the original stays in its app",
    citation: "The agency's own schedule for the case file",
    days: null,
  },
  lead: {
    holds: "A search result not attached",
    keep: "Never stored",
    citation: "Not stored, so nothing to keep",
    days: null,
  },
};

/**
 * A Process's own rule for a class: the citation its records schedule gives, and for a class the
 * disposal job removes, how many days it waits. One per class.
 */
export const RetentionRule = z
  .strictObject({
    class: z.enum(retentionClasses),
    citation: z
      .string()
      .trim()
      .min(1, "Enter the records schedule this follows.")
      .max(200, "A citation is at most 200 characters."),
    days: z
      .int("Enter a whole number of days.")
      .min(1, "Enter 1 or more days.")
      .max(3650, "Enter 3,650 days or fewer.")
      .optional(),
  })
  .meta({ id: "RetentionRule" });
export type RetentionRule = z.infer<typeof RetentionRule>;

/** A Process's rules: at most one per class, and `days` only where the class has a timed disposal. */
export const RetentionRules = z
  .array(RetentionRule)
  .max(retentionClasses.length)
  .superRefine((rules, ctx) => {
    const seen = new Set<string>();
    rules.forEach((r, i) => {
      if (seen.has(r.class))
        ctx.addIssue({ code: "custom", path: [i, "class"], message: "Name each class once." });
      seen.add(r.class);
      if (r.days !== undefined && retentionDefaults[r.class].days === null)
        ctx.addIssue({
          code: "custom",
          path: [i, "days"],
          message: "This class is kept with the case, so it takes no days.",
        });
    });
  });

/** The rule in force for a class: the Process's, else the default. */
export function retentionRuleFor(
  rules: readonly RetentionRule[] | undefined,
  cls: RetentionClass,
): { citation: string; days: number | null } {
  const own = rules?.find((r) => r.class === cls);
  const fallback = retentionDefaults[cls];
  return {
    citation: own?.citation ?? fallback.citation,
    days: fallback.days === null ? null : (own?.days ?? fallback.days),
  };
}

/** A hold for litigation, an audit, or an investigation, or for a pending records request. */
export const legalHoldKinds = ["litigation", "records_request"] as const;
export type LegalHoldKind = (typeof legalHoldKinds)[number];

/**
 * What a hold covers and an export reads, by kind. `held_copy` is earlier words a hold kept when
 * their writer or their app changed them.
 */
export const heldMaterialKinds = [
  "transcript_segment",
  "personal_notes",
  "unsent_text",
  "context_item",
  "page_revision",
  "held_copy",
] as const;
export type HeldMaterialKind = (typeof heldMaterialKinds)[number];

/** Days after release before deletion resumes, so a hold released by mistake can be placed again. */
export const HOLD_RELEASE_DELAY_DAYS = 30;

/** What the disposal job removes, by the kind its record names. */
export const disposalKinds = ["transcript_segments", "personal_notes"] as const;
export type DisposalKind = (typeof disposalKinds)[number];
